// Follow updates start a concierge turn (lib/concierge-notes.mjs; Ben, 2026-12-10), end to end on a throwaway instance with real Haiku chats.
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-concierge-follow.mjs "$BASE" "$D"
// 1. The concierge sends a follow-up to an existing chat with send_message, follow: true; when that chat finishes, the concierge takes a
//    turn of its own with the "[Status update from build" note (the chat's title and final answer in it), not a passive note.
// 2. follow_chat by hand on a chat Ben messages himself: the same.
// 3. dispatch: told once; a followed follow-up to the dispatched chat: told once. 4. No loop: the concierge's own turn ends and nothing starts another one.
import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [BASE, D] = process.argv.slice(2);
if (!BASE || !D) throw new Error('usage: e2e-concierge-follow.mjs BASE D');
process.env.BUILD_CTL_SOCKET = path.join(D, 'ctl.sock');
let fails = 0;
const ok = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http(method, p, body) {
	const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
	const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${j.error || ''}`); return j;
}
const status = async (id) => (await http('GET', `/api/sessions/${id}`)).status;
async function until(what, fn, ms = 120_000) { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) { ok(false, `timed out: ${what}`); return null; } await sleep(700); } }
const metaOf = (id) => { try { const j = JSON.parse(readFileSync(path.join(D, 'data', 'meta.json'), 'utf8')); return (j.sessions || j)[id] || {}; } catch { return {}; } };
const transcript = (id, cwd) => { const f = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
const idle = (id, after = 0) => until(`${id.slice(0, 8)} finished`, async () => { const s = await status(id); return s.state === 'idle' && !(s.queued || []).length && (metaOf(id).lastResultAt || 0) > after && s; });
const notes = (id, cwd) => (transcript(id, cwd).match(/\[Status update from build, not from/g) || []).length;

const K = (await http('POST', '/api/concierge', {})).id;
const kcwd = metaOf(K).cwd || (await status(K)).cwd || path.join(D, 'scratch');
const cwd = path.join(D, 'scratch');
const B = (await http('POST', '/api/sessions', { cwd })).id, C = (await http('POST', '/api/sessions', { cwd })).id;
// the concierge needs a live process for its first turn to be written somewhere: one short turn
await http('POST', `/api/sessions/${K}/messages`, { text: 'Reply with one word: ready' });
await idle(K);
process.env.CLAUDE_CODE_SESSION_ID = K; process.env.BUILD_PROGRESS = path.join(D, 'progress-k.jsonl');
const { TOOLS } = await import('../tools/build-mcp.mjs');
const tool = (n) => TOOLS.find((t) => t.name === n).run;

// 1. send_message with follow: true, from the concierge, to an existing chat
let before = metaOf(K).lastResultAt || 0;
const s1 = await tool('send')({ to: B, text: 'Reply with exactly two lines and nothing else. Line 1: The magic number is 4217. Line 2: Done: said the number', follow: true });
ok(s1.follow?.on === true, `send_message follow: true is on (${JSON.stringify(s1.follow)})`);
await idle(B);
await idle(K, before);
let t = transcript(K, kcwd);
ok(notes(K, kcwd) === 1, `the finish started a concierge turn with one status note (${notes(K, kcwd)})`);
ok(/4217/.test(t.slice(t.indexOf('[Status update from build'))), 'the note carries the chat\'s answer (the number)');
ok(!t.includes('[Update from build on work this chat follows'), 'not the passive follow note');
ok(!(metaOf(K).followNotes || []).length, 'nothing left waiting for Ben\'s next message');

// 2. follow_chat by hand, then Ben messages that chat himself
before = metaOf(K).lastResultAt || 0;
const f = await tool('follow_chat')({ chat: C });
ok(f.following === true, 'follow_chat on');
await http('POST', `/api/sessions/${C}/messages`, { text: 'Reply with one line: Answered: blue' });
await idle(C);
await idle(K, before);
ok(notes(K, kcwd) === 2, `follow_chat: a second status note started a turn (${notes(K, kcwd)})`);

// 3. dispatch from the concierge: no follow (its status notes cover it), told once
before = metaOf(K).lastResultAt || 0;
const d = await tool('send')({ to: 'auto', text: 'What is 6 times 7? Just answer.', follow: true });
ok(!d.follow && d.card, `the concierge's dispatch needs no follow: its status notes cover it (${d.outcome})`);
const X = d.chat || await until('the card got a chat', async () => (await http('GET', '/api/board')).cards?.find((c) => c.id === d.card)?.session);
if (X) await idle(X);
await idle(K, before);
await sleep(15_000); // the follow row comes a few seconds after the board row
await until('the concierge idle', async () => (await status(K)).state !== 'running' && !((await status(K)).queued || []).length, 60_000);
ok(notes(K, kcwd) === 3, `the dispatch is told once (${notes(K, kcwd)} notes in all)`);
// a follow-up to that dispatched chat, followed: the card's board row and the follow row say the same finish once
before = metaOf(K).lastResultAt || 0;
if (X) { await tool('send')({ to: X, text: 'And 6 times 8? Just answer, then a last line: Answered: the number', follow: true }); await idle(X); }
await idle(K, before);
await sleep(15_000);
await until('the concierge idle', async () => (await status(K)).state !== 'running' && !((await status(K)).queued || []).length, 60_000);
ok(notes(K, kcwd) === 4, `a followed follow-up to a dispatched chat is told once (${notes(K, kcwd)} notes in all)`);

// 4. no loop: the concierge stays idle afterwards
const last = metaOf(K).lastResultAt;
await sleep(15_000);
const s = await status(K);
ok(metaOf(K).lastResultAt === last && s.state !== 'running', `no further concierge turn (${s.state})`);
ok(notes(K, kcwd) === 4, 'no repeated note');
console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
