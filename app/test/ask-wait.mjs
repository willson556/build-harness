// node test/ask-wait.mjs BASE D — question cards Claude waits on, withdraws, and that Ben declines (Ben, 2026-11-19), against
// a REAL test instance with Haiku, in the default permission mode (the two tools must not ask for approval):
//   1. wait_for_answer with a timer: the chat is requires_action with a deadline, the wait runs out, the card stays open
//   2. wait_for_answer with no timer: held with no deadline; the answer comes back as the tool's result, not as a message
//   3. cancel_question: the card folds to withdrawn
//   4. Decline: Claude hears that he declined, with his reason
//   1b. a message he sends during a wait ends it; the card stays open
// Costs a few Haiku calls. Usage:
//   eval "$(app/test/instance.sh start)"; node app/test/ask-wait.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
const BASE = process.argv[2], D = process.argv[3];
if (!BASE || !D) { console.error('usage: ask-wait.mjs BASE D'); process.exit(2); }
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; } if (!r.ok) throw new Error(`${method} ${p} ${r.status}: ${t.slice(0, 300)}`); return j; };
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
async function idle(id, ms = 150000) { const end = Date.now() + ms; await sleep(1500); while (Date.now() < end) { const s = await status(id); if (s.state === 'idle' && !s.queued.length) return s; await sleep(1000); } throw new Error('never went idle'); }
async function until(id, pred, ms = 120000) { const end = Date.now() + ms; while (Date.now() < end) { const s = await status(id); if (pred(s)) return s; await sleep(500); } return null; }
const textSince = (ev, n) => ev.filter((e) => e.t === 'assistant').slice(n).flatMap((e) => e.blocks).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const nAssist = async (id) => (await events(id)).filter((e) => e.t === 'assistant').length;
const lastQ = (ev) => ev.filter((e) => e.t === 'question').at(-1);

const { id } = await api('POST', '/api/sessions', { cwd: `${D}/scratch` });
await api('PATCH', `/api/sessions/${id}`, { mode: 'default' });

// 1. a timer
await api('POST', `/api/sessions/${id}/messages`, { text: 'Do exactly this. First use the AskUserQuestion tool to ask me one question: "Which colour?" with options "Red" and "Blue". Then call the mcp__build__wait_for_answer tool with timeout_s 10. Then reply with one short line saying what the wait returned.' });
let s = await until(id, (x) => x.asksHeld?.length);
check('1. while waiting the chat is requires_action', s?.state === 'requires_action', s ? `state ${s.state}` : 'never held');
check('1. …held with a deadline', s?.asksHeld?.[0]?.until > Date.now(), JSON.stringify(s?.asksHeld));
check('1. no permission card for the tool', s && !s.pending.length, JSON.stringify(s?.pending));
s = await idle(id);
check('1. after the timer the card is still open', s.asks === 1 && !s.asksHeld.length, `asks ${s.asks}`);
check('1. status names the open card (askIds: the page folds any other card)', Array.isArray(s.askIds) && s.askIds.length === 1, JSON.stringify(s.askIds));
let ev = await events(id);
const q1 = lastQ(ev);
check('1. Claude was told it is still open', /open|not answer|no answer|timed? ?out|did not/i.test(textSince(ev, 0)), textSince(ev, 0).slice(-200));

// 1b. a message from Ben while Claude waits ends the wait; the card stays open
let m0 = ev.filter((e) => e.t === 'assistant').length;
await api('POST', `/api/sessions/${id}/messages`, { text: 'Call mcp__build__wait_for_answer for that same card with no timeout_s.' });
s = await until(id, (x) => x.asksHeld?.length);
check('1b. held', Boolean(s));
await api('POST', `/api/sessions/${id}/messages`, { text: 'Never mind the card for now: reply with just the word PONG-OK.' });
s = await idle(id);
ev = await events(id);
check('1b. the message got through', /PONG-OK/.test(textSince(ev, m0)), textSince(ev, m0).slice(-120));
check('1b. the wait ended and the card is still open', ev.some((e) => e.t === 'tool_result' && /sent you a message instead/.test(e.text || '')) && s.asks === 1, `asks ${s.asks}`);

// 2. no timer: the answer is the tool's result
let n0 = ev.filter((e) => e.t === 'assistant').length;
await api('POST', `/api/sessions/${id}/messages`, { text: 'Now call mcp__build__wait_for_answer again for that same card with no timeout_s, then reply with just the colour I picked.' });
s = await until(id, (x) => x.asksHeld?.length);
check('2. held with no deadline', s && s.asksHeld[0].until === null && s.state === 'requires_action', JSON.stringify(s?.asksHeld));
await sleep(1500);
await api('POST', `/api/sessions/${id}/respond`, { reqId: q1.reqId, answers: { 'Which colour?': 'Blue' }, notes: {}, note: '' });
s = await idle(id);
ev = await events(id);
check('2. Claude got the answer', /blue/i.test(textSince(ev, n0)), textSince(ev, n0).slice(-160));
check('2. the card is resolved', ev.some((e) => e.t === 'resolved' && e.reqId === q1.reqId && e.answers?.['Which colour?'] === 'Blue'));
check('2. it went as the tool result, not as a message', ev.some((e) => e.t === 'tool_result' && /Ben answered your question card/.test(e.text || '')) && s.asks === 0, `asks ${s.asks}`);

// 3. withdraw
n0 = ev.filter((e) => e.t === 'assistant').length;
await api('POST', `/api/sessions/${id}/messages`, { text: 'Use AskUserQuestion to ask "Which fruit?" with options "Apple" and "Pear". Then immediately withdraw that card with the mcp__build__cancel_question tool, reason "test". Then reply with the word WITHDRAWN.' });
s = await idle(id);
ev = await events(id);
const q3 = lastQ(ev);
check('3. a new card was asked', q3 && q3.reqId !== q1.reqId);
check('3. it was withdrawn', ev.some((e) => e.t === 'resolved' && e.reqId === q3?.reqId && e.withdrawn), JSON.stringify(ev.find((e) => e.t === 'resolved' && e.reqId === q3?.reqId)));
check('3. no open cards', s.asks === 0 && s.askIds.length === 0, `asks ${s.asks} ${JSON.stringify(s.askIds)}`);
let refused = false; try { await api('POST', `/api/sessions/${id}/respond`, { reqId: q3.reqId, answers: { 'Which fruit?': 'Apple' } }); } catch (e) { refused = /410/.test(e.message); }
check('3. a withdrawn card cannot be answered', refused);

// 4. decline
n0 = ev.filter((e) => e.t === 'assistant').length;
await api('POST', `/api/sessions/${id}/messages`, { text: 'Use AskUserQuestion to ask "Which day?" with options "Monday" and "Tuesday". After it returns, end your turn with one short line.' });
s = await idle(id);
ev = await events(id);
const q4 = lastQ(ev);
check('4. the card is open', s.asks === 1);
n0 = ev.filter((e) => e.t === 'assistant').length;
await api('POST', `/api/sessions/${id}/respond`, { reqId: q4.reqId, decline: true, note: 'ask me tomorrow' });
s = await idle(id);
ev = await events(id);
check('4. the card is declined', ev.some((e) => e.t === 'resolved' && e.reqId === q4.reqId && e.declined && e.note === 'ask me tomorrow'));
check('4. Claude heard it (a new turn replied to the decline)', /declin|tomorrow|not to answer|won.?t|without|monday|tuesday|proceed|go with/i.test(textSince(ev, n0)), textSince(ev, n0).slice(-200));
check('4. no user bubble for it', !ev.some((e) => e.t === 'user' && /question card/.test(e.text || '')));

// the rebuild from the transcript keeps every state
await api('POST', `/api/sessions/${id}/sleep`, {});
await sleep(2500);
const { appendFileSync } = await import('node:fs'); const path = await import('node:path'); const os = await import('node:os');
appendFileSync(path.join(os.homedir(), '.claude/projects', `${D}/scratch`.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`), '\n');
ev = await events(id);
const r = (q) => ev.find((e) => e.t === 'resolved' && e.reqId === q?.reqId);
check('rebuild: answered', r(q1)?.answers?.['Which colour?'] === 'Blue', JSON.stringify(r(q1)));
check('rebuild: withdrawn', r(q3)?.withdrawn === true, JSON.stringify(r(q3)));
check('rebuild: declined', r(q4)?.declined === true && r(q4)?.note === 'ask me tomorrow', JSON.stringify(r(q4)));

console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
