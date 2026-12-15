// Following work another chat does (lib/follows.mjs), end to end on a throwaway instance with real Haiku chats.
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-follows.mjs "$BASE" "$D" one
//   (restart the server on the same $D and port), node app/test/e2e-follows.mjs "$BASE" "$D" two
// Phase one: the buildctl tools offer a follow (off by default, on when asked or when the setting says so), Ben's toggle,
// updates land in the following chat (a row; idle + finished = with its next message; asking = a turn of its own).
// Phase two (after a restart): the rows come back from the transcript and from the notes not yet told.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [BASE, D, PHASE = 'one'] = process.argv.slice(2);
if (!BASE || !D) { console.error('usage: e2e-follows.mjs BASE D one|two'); process.exit(2); }
process.env.BUILD_CTL_SOCKET = path.join(D, 'ctl.sock');
const STATE = path.join(D, 'e2e-follows.json');
let fails = 0;
const ok = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http(method, p, body) {
	const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
	const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${j.error || ''}`); return j;
}
const status = async (id) => (await http('GET', `/api/sessions/${id}`)).status;
async function until(what, fn, ms = 120_000) { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) { ok(false, `timed out: ${what}`); return null; } await sleep(700); } }
// the stored events of a chat, from its stream (the replay is everything up to caughtup)
async function events(id) {
	const ac = new AbortController(); const r = await fetch(`${BASE}/api/sessions/${id}/events`, { signal: ac.signal });
	const rd = r.body.getReader(); let buf = ''; const out = []; const end = Date.now() + 8000;
	while (Date.now() < end) {
		const { value, done } = await Promise.race([rd.read(), sleep(3000).then(() => ({ done: true }))]); if (done) break;
		buf += new TextDecoder().decode(value);
		let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const d = chunk.split('\n').find((l) => l.startsWith('data: ')); if (d) { try { out.push(JSON.parse(d.slice(6))); } catch {} } }
		if (out.some((e) => e.t === 'caughtup')) break;
	}
	ac.abort(); return out;
}
const transcript = (id, cwd) => { const f = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
const metaOf = (id) => { try { const j = JSON.parse(readFileSync(path.join(D, 'data', 'meta.json'), 'utf8')); return (j.sessions || j)[id] || {}; } catch { return {}; } };
const idle = (id, after = 0) => until(`${id.slice(0, 8)} finished`, async () => { const s = await status(id); return s.state === 'idle' && !(s.queued || []).length && (metaOf(id).lastResultAt || 0) > after && s; });

if (PHASE === 'one') {
	const cwd = path.join(D, 'scratch');
	const A = (await http('POST', '/api/sessions', { cwd })).id, B = (await http('POST', '/api/sessions', { cwd })).id;
	process.env.CLAUDE_CODE_SESSION_ID = A; process.env.BUILD_PROGRESS = path.join(D, 'progress-a.jsonl');
	const { TOOLS } = await import('../tools/build-mcp.mjs');
	const tool = (n) => TOOLS.find((t) => t.name === n).run;

	// 1. send_message, follow left out: offered, off (the default); Ben switches it on
	const s1 = await tool('send')({ to: B, text: 'Reply with exactly one line and nothing else: Done: ok' });
	ok(s1.follow && s1.follow.on === false, `send_message offers a follow, off by default (${JSON.stringify(s1.follow)})`);
	const on = await http('PATCH', `/api/follows/${s1.follow.id}`, { on: true });
	ok(on.on === true && on.by === 'ben', 'Ben switches it on');
	ok((await status(A)).follows.some((f) => f.id === s1.follow.id && f.on), 'the following chat\'s status lists it');
	await idle(B);
	const row1 = await until('the update reached A', async () => { const ev = await events(A); return ev.find((e) => e.t === 'follow'); }, 30_000);
	ok(row1 && row1.items[0].chat === B && /finished/.test(row1.items[0].text), `A shows a follow row: ${row1 && row1.items[0].text}`);
	const sa = await status(A);
	ok(sa.state === 'asleep' || sa.state === 'idle', `A did not take a turn for a plain finish (${sa.state})`);
	ok(sa.follows.find((f) => f.id === s1.follow.id)?.ended === 'closed', 'a send_message follow ends with that turn');

	// 2. A's next message carries the note (hidden), Claude sees it
	await http('POST', `/api/sessions/${A}/messages`, { text: 'Reply with one word: hi' });
	await idle(A);
	const ta = transcript(A, cwd);
	ok(ta.includes('[Update from build on work this chat follows') && ta.includes(`[chat ${B}]`), 'the note rode with A\'s next message into its transcript');

	// 3. a follow asked for by the chat; the target asks a question: A gets a turn of its own
	const before = metaOf(A).lastResultAt || 0;
	const s2 = await tool('send')({ to: B, text: 'Use the AskUserQuestion tool now to ask me one question: "Red or blue?" with options Red and Blue. Do nothing else.', follow: true });
	ok(s2.follow?.on === true, 'follow: true from the chat is on');
	await until('B asks', async () => (await status(B)).asks > 0, 90_000);
	await idle(A, before);
	ok(/is asking Ben/.test(transcript(A, cwd)), 'the question update started a turn in A (hidden note in its transcript)');

	// 4. dispatch with follow: true; the card's chat finishes; A is idle, so the note waits for its next message
	const d = await tool('send')({ to: 'auto', text: 'What is 2+2? Just answer.', follow: true });
	ok(d.follow?.on === true && d.card, `dispatch offers the follow on its card (${d.outcome})`);
	const C = d.chat || await until('the card got a chat', async () => (await http('GET', '/api/board')).cards?.find((c) => c.id === d.card)?.session);
	if (C) await idle(C);
	await until('the dispatch update reached A', async () => (await events(A)).some((e) => e.t === 'follow' && e.items.some((i) => i.chat === C)), 30_000);
	await sleep(1500); const pend = metaOf(A).followNotes;
	ok(Array.isArray(pend) && pend.some((n) => n.items.some((i) => i.chat === C)), 'the dispatch update waits for A\'s next message (meta followNotes)');

	// 5. new_chat: off by default; the setting turns the default on; follow: false still wins
	const n1 = await tool('send')({ to: 'new', project: 'Scratch', text: 'Reply with one word: ok' });
	ok(n1.follow?.on === false, 'new_chat with a message: offered, off');
	let n0err = null; try { await tool('send')({ to: 'new', project: 'Scratch', text: '' }); } catch (e) { n0err = e; }
	ok(n0err && /text is empty/.test(n0err.message), 'send to "new" with no text is an error (no empty chats any more, 2026-12-11)');
	await http('PUT', '/api/prefs', { followDefault: true });
	const n2 = await tool('send')({ to: 'new', project: 'Scratch', text: 'Reply with one word: ok' });
	ok(n2.follow?.on === true, 'with the setting on, the default is on');
	const n3 = await tool('send')({ to: 'new', project: 'Scratch', text: 'Reply with one word: ok', follow: false });
	ok(n3.follow?.on === false, 'follow: false still wins');
	await http('PUT', '/api/prefs', { followDefault: false });
	// 6. follow_chat by hand, and stop
	const f = await tool('follow_chat')({ chat: n1.id });
	ok(f.following === true, 'follow_chat turns on the offered follow');
	const st = await tool('follow_chat')({ chat: n1.id, stop: true });
	ok(st.stopped >= 1, 'follow_chat stop');
	const ru = await tool('recent_updates')({});
	ok(Array.isArray(ru.following), 'recent_updates lists what this chat follows');
	for (const id of [n1.id, n2.id, n3.id]) await idle(id).catch(() => {});
	writeFileSync(STATE, JSON.stringify({ A, B, C }));
} else {
	const { A, B, C } = JSON.parse(readFileSync(STATE, 'utf8'));
	const ev = await events(A);
	const rows = ev.filter((e) => e.t === 'follow');
	ok(rows.some((r) => r.items.some((i) => i.chat === B && /finished/.test(i.text))), 'after a restart: the row that rode with a message is rebuilt from the transcript');
	ok(rows.some((r) => r.items.some((i) => i.chat === B && /asking/.test(i.text))), 'after a restart: the question row is rebuilt');
	ok(rows.some((r) => r.items.some((i) => i.chat === C)), 'after a restart: the row not yet told comes back from meta');
	ok(!ev.some((e) => e.t === 'user' && /Update from build on work/.test(e.text || '')), 'the note itself is never shown as a message');
	const s = await status(A);
	ok(s.follows.length >= 3, `follows survive the restart (${s.follows.length})`);
}
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
