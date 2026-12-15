// node test/async-questions.mjs BASE D — question cards that do not hold the chat (Ben, 2026-11-19), against a REAL test
// instance (test/instance.sh start) with Haiku: Claude asks, the turn ends without an answer, a plain message goes through
// while the card is open, the card survives a sleep (transcript rebuild), and the answer reaches Claude as a new turn.
// Costs a few Haiku calls. Usage:
//   eval "$(app/test/instance.sh start)"; node app/test/async-questions.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const BASE = process.argv[2], D = process.argv[3];
if (!BASE || !D) { console.error('usage: async-questions.mjs BASE D'); process.exit(2); }
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; } if (!r.ok) throw new Error(`${method} ${p} ${r.status}: ${t.slice(0, 300)}`); return j; };

// the events of a chat, read once from its stream until `caughtup`
async function events(id) {
	const ctl = new AbortController(); const out = [];
	const r = await fetch(`${BASE}/api/sessions/${id}/events`, { signal: ctl.signal });
	const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
	const end = Date.now() + 15000;
	try {
		while (Date.now() < end) {
			const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true });
			let i; let stop = false;
			while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const line = chunk.split('\n').find((l) => l.startsWith('data: ')); if (!line) continue; const ev = JSON.parse(line.slice(6)); if (ev.t === 'caughtup') stop = true; else out.push(ev); }
			if (stop) break;
		}
	} finally { ctl.abort(); }
	return out;
}
const status = async (id) => (await api('GET', `/api/sessions/${id}`)).status;
async function idle(id, ms = 120000) { const end = Date.now() + ms; await sleep(1500); while (Date.now() < end) { const s = await status(id); if (s.state === 'idle' && !s.queued.length) return s; await sleep(1000); } throw new Error('never went idle'); }

const { id } = await api('POST', '/api/sessions', { cwd: `${D}/scratch` });
await api('POST', `/api/sessions/${id}/messages`, { text: 'Use the AskUserQuestion tool right now to ask me one question: "Which colour?" with options "Red" and "Blue". After the tool returns, do not wait for my answer: end your turn with exactly one short line.' });
let s = await idle(id);
check('the turn ended with the card unanswered', s.state === 'idle' && s.asks === 1, `state ${s.state}, asks ${s.asks}`);
let ev = await events(id);
const q = ev.find((e) => e.t === 'question');
check('a question card was shown', Boolean(q), q ? `reqId ${q.reqId}` : '');
check('it is marked async', q?.async === true);
check('it is not resolved', q && !ev.some((e) => e.t === 'resolved' && e.reqId === q.reqId));
const row = (await api('GET', '/api/sessions')).sessions.find((r) => r.id === id);
check('the list row counts the open card', row?.asks === 1, JSON.stringify({ state: row?.state, asks: row?.asks }));

// a plain message is not held up by the card
await api('POST', `/api/sessions/${id}/messages`, { text: 'Unrelated: reply with just the word PING-OK.' });
s = await idle(id);
ev = await events(id);
const said = ev.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
check('a message while the card was open got its answer', /PING-OK/.test(said), said.slice(-120));
check('the card is still open', s.asks === 1);

// sleep it: the card must come back open from the transcript
await api('POST', `/api/sessions/${id}/sleep`, {});
await sleep(2500); // the view notes the transcript's size after the process has gone; a changed size makes it read it again
const enc = `${D}/scratch`.replace(/[^a-zA-Z0-9]/g, '-');
appendFileSync(path.join(os.homedir(), '.claude/projects', enc, `${id}.jsonl`), '\n');
const ev2 = await events(id);
const q2 = ev2.find((e) => e.t === 'question' && e.reqId === q?.reqId);
check('after a rebuild the card is still there', Boolean(q2));
check('…and still open', q2 && !ev2.some((e) => e.t === 'resolved' && e.reqId === q.reqId));

// answer it
await api('POST', `/api/sessions/${id}/respond`, { reqId: q.reqId, answers: { 'Which colour?': 'Blue' }, notes: {}, note: '' });
s = await idle(id);
check('no open cards after answering', s.asks === 0, `asks ${s.asks}`);
ev = await events(id);
const res = ev.find((e) => e.t === 'resolved' && e.reqId === q.reqId);
check('the card is resolved with the answer', res?.answers?.['Which colour?'] === 'Blue', JSON.stringify(res));
check('the answer message is not shown as a user bubble', !ev.some((e) => e.t === 'user' && /question card/.test(e.text || '')));
const after = ev.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
check('Claude heard the answer', /blue/i.test(after), after.slice(-160));
let gone = false; try { await api('POST', `/api/sessions/${id}/respond`, { reqId: q.reqId, answers: { 'Which colour?': 'Red' } }); } catch (e) { gone = /410/.test(e.message); }
check('a second answer is refused', gone);

console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
