// Side chats (/btw with tools, lib/sidechats.mjs) end to end against a THROWAWAY instance (real claude, Haiku): a chat learns a word;
// mid-turn a side chat is started that needs a tool (it reads a file the main chat never saw) and the chat's context (the word); the
// main turn is not cut short; the side chat is in no list but in the chat's `sides`; its own part starts after the copied history;
// a follow-up sent while it works waits behind it; the parent's transcript has no trace of it; "open" makes it an ordinary chat.
// eval "$(app/test/instance.sh start)"; node app/test/e2e-sidechat.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const [BASE, D] = process.argv.slice(2);
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); return { status: r.status, ...j }; };
const state = async (id) => (await api('GET', `/api/sessions/${id}`)).status?.state;
const until = async (f, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 300)); } return false; };
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) process.exitCode = 1; };
// the events of a chat (a side chat's own part with side), read off its event stream up to "caughtup"
async function events(id, side = false) {
	const ac = new AbortController(); const res = await fetch(`${BASE}/api/sessions/${id}/events${side ? '?side=1' : ''}`, { signal: ac.signal });
	const out = []; let buf = ''; const dec = new TextDecoder();
	for await (const chunk of res.body) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2); const d = block.split('\n').find((l) => l.startsWith('data: ')); if (!d) continue; const ev = JSON.parse(d.slice(6)); if (ev.t === 'caughtup') { setTimeout(() => ac.abort(), 0); return out; } out.push(ev); } }
	return out;
}
const cwd = path.join(D, 'scratch');
writeFileSync(path.join(cwd, 'note.txt'), 'The colour of the day is TEAL.\n');
const s = await api('POST', '/api/sessions', { cwd });
ok(s.id, `chat ${s.id}`);
ok((await api('POST', `/api/sessions/${s.id}/side`, { question: 'anything?' })).status === 409, 'a chat with nothing said yet: 409');
await api('POST', `/api/sessions/${s.id}/messages`, { text: 'My favourite fruit is PAPAYA. Reply with just OK.' });
await until(async () => (await state(s.id)) === 'running', 10_000); ok(await until(async () => (await state(s.id)) === 'idle'), 'first turn done');
await api('POST', `/api/sessions/${s.id}/messages`, { text: 'Run the bash command `sleep 12; echo done` and then tell me its output in one line.' });
ok(await until(async () => (await state(s.id)) === 'running', 10_000), 'second turn running');
await new Promise((r) => setTimeout(r, 3000)); // the Bash step is under way: the transcript ends on an unanswered tool call
const side = await api('POST', `/api/sessions/${s.id}/side`, { question: 'Read the file note.txt in this folder with your Read tool. Reply with my favourite fruit and the colour of the day, two words.' });
ok(side.status === 201 && side.id && side.id !== s.id, `side chat ${side.id} (sideAt ${side.sideAt})`);
ok((await state(s.id)) === 'running', 'the main turn still running after the side chat started');
const follow = await api('POST', `/api/sessions/${side.id}/messages`, { text: 'Now just say FOLLOWUP.', when: 'after' });
ok(follow.queued === true, 'a follow-up while the side chat works waits behind it');
ok(await until(async () => (await state(side.id)) === 'idle' && !(await api('GET', `/api/sessions/${side.id}`)).status?.queued?.length, 180_000), 'side chat answered both');
ok(await until(async () => (await state(s.id)) === 'idle'), 'main turn finished by itself');
const info = await api('GET', `/api/sessions/${side.id}/side`);
ok(info.parentId === s.id && info.state === 'idle', 'side info: parent, idle');
const evs = await events(side.id, true);
const users = evs.filter((e) => e.t === 'user'), said = evs.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
const tools = evs.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks).filter((b) => b.type === 'tool_use').map((b) => b.name);
ok(users.length === 2 && /note\.txt/.test(users[0].text) && !/PAPAYA/.test(users.map((u) => u.text).join(' ')), `its own part starts at the side question (${users.length} messages, none copied)`);
ok(tools.includes('Read'), `it used a tool: ${tools.join(', ')}`);
ok(/papaya/i.test(said) && /teal/i.test(said), `answer sees the chat and the file: ${JSON.stringify(said.slice(0, 160))}`);
ok(/followup/i.test(said), 'follow-up answered');
const list = await api('GET', '/api/sessions');
ok(list.sessions.some((r) => r.id === s.id) && !list.sessions.some((r) => r.id === side.id), 'the side chat is in no list');
const sides = await api('GET', `/api/sessions/${s.id}/sides`);
ok(sides.sides?.length === 1 && sides.sides[0].id === side.id && /note\.txt/.test(sides.sides[0].question), 'listed under its chat');
const proj = path.join(os.homedir(), '.claude/projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
const tr = readFileSync(path.join(proj, `${s.id}.jsonl`), 'utf8');
ok(/done/.test(tr) && !/note\.txt/.test(tr) && !/FOLLOWUP/.test(tr), 'parent transcript has its turn and nothing of the side chat');
ok((await api('GET', `/api/sessions/${s.id}/branches`)).points?.length === 0, 'no branch strip for a side chat');
const opened = await api('POST', `/api/sessions/${side.id}/side-open`);
ok(opened.id && opened.id !== side.id, `open: a new chat ${opened.id}`);
const list2 = await api('GET', '/api/sessions');
ok(list2.sessions.some((r) => r.id === opened.id) && !list2.sessions.some((r) => r.id === side.id), 'the new chat is in the sidebar, the side chat still is not');
ok((await api('GET', `/api/sessions/${s.id}/sides`)).sides.length === 1, 'the side chat stays under its chat');
const first = (await events(opened.id)).find((e) => e.t === 'user');
ok(/Side question: Read the file note\.txt/.test(first?.text || '') && /Side answer:/.test(first?.text || '') && /teal/i.test(first?.text || ''), 'its first message is the side Q&A');
ok(await until(async () => (await state(opened.id)) === 'idle'), 'the new chat answered its first message');
