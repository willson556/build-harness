// node test/restart-send.mjs <base> <data dir> : THROWAWAY instance only. While a deploy waits to restart
// (DATA_DIR/restart-pending.json), a message to an idle chat is held; "send anyway" starts it and /healthz shows it busy
// (which is what makes deploy.sh wait); not once the deploy is installing (`going`). The list row says a message waits
// and the chat moves to the top.
import { writeFileSync, rmSync } from 'node:fs';
const BASE = process.argv[2], DATA = process.argv[3];
if (!BASE || !DATA) { console.error('usage: restart-send.mjs <base> <data dir>'); process.exit(2); }
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || r.status), { status: r.status }); return j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, label, timeout = 120_000) => { const end = Date.now() + timeout; for (;;) { const x = await f(); if (x) return x; if (Date.now() > end) throw new Error('timed out: ' + label); await sleep(400); } };
const status = async (id) => (await api('GET', `/api/sessions/${id}`)).status;
const rows = async () => (await api('GET', '/api/sessions')).sessions;
const pend = (extra = {}) => writeFileSync(`${DATA}/restart-pending.json`, JSON.stringify({ until: Date.now() + 600_000, since: Date.now(), by: 'test', from: '', ...extra }));
const file = `${DATA}/restart-pending.json`;
try {
	const scratch = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path;
	const a = (await api('POST', '/api/sessions', { cwd: scratch })).id;
	await sleep(50);
	const b = (await api('POST', '/api/sessions', { cwd: scratch })).id; // newer: on top until a gets a waiting message
	pend(); await until(async () => (await (await fetch(BASE + '/healthz')).json()).restartPending, 'server sees the pending restart', 15_000);
	check('before: the newer chat is first', (await rows())[0].id === b);
	const r1 = await api('POST', `/api/sessions/${a}/messages`, { text: 'Reply with the single word: first' });
	const r2 = await api('POST', `/api/sessions/${a}/messages`, { text: 'Reply with the single word: second' });
	let st = await status(a);
	check('both messages wait for the restart', r1.queued && r2.queued && st.queued.length === 2 && st.queued.every((q) => q.reason === 'restart'), JSON.stringify(st.queued.map((q) => q.reason)));
	let list = await rows(); let row = list.find((s) => s.id === a);
	check('the row says 2 messages wait for the restart', row.queued === 2 && row.queuedWhy === 'restart', `${row.queued} ${row.queuedWhy}`);
	check('the chat with waiting messages is first in the list', list[0].id === a);
	check('a chat with nothing waiting has no mark', list.find((s) => s.id === b).queued === 0);

	// the deploy is already installing: no override
	pend({ going: true });
	const e = await api('POST', `/api/sessions/${a}/unqueue`, { id: st.queued[1].id, send: true, anyway: true }).then(() => null, (x) => x);
	check('refused while the restart is under way (409)', e?.status === 409, e?.message);
	check('nothing was sent', (await status(a)).queued.length === 2);
	pend();

	// a plain send (no "anyway", what the board's resume does) does not get through
	await api('POST', `/api/sessions/${a}/unqueue`, { id: st.queued[0].id, send: true });
	st = await status(a);
	check('send without "anyway" still waits', st.queued.length === 2 && st.queued.every((q) => q.reason === 'restart') && st.state !== 'running', JSON.stringify(st.queued.map((q) => q.reason)));

	// the override: the SECOND message, the first keeps waiting
	const second = st.queued.find((q) => /second/.test(q.text));
	await api('POST', `/api/sessions/${a}/unqueue`, { id: second.id, send: true, anyway: true });
	st = await until(async () => { const s = await status(a); return s.queued.length === 1 ? s : null; }, 'the message goes out', 30_000);
	check('the chosen message went out, the other still waits', /first/.test(st.queued[0].text) && st.queued[0].reason === 'restart', JSON.stringify(st.queued));
	const hz = await (await fetch(BASE + '/healthz')).json();
	check('/healthz shows the chat busy, so the deploy waits for it', hz.restartPending && (Array.isArray(hz.busy) ? hz.busy.some((x) => x.id === a) : hz.busy > 0), JSON.stringify(hz.busy));
	await until(async () => { const s = await status(a); return s.state !== 'running' && !(await (await fetch(BASE + '/healthz')).json()).working; }, 'the turn ends');
	st = await status(a);
	check('after the turn the other message still waits for the restart', st.queued.length === 1 && st.queued[0].reason === 'restart', JSON.stringify(st.queued));
	row = (await rows()).find((s) => s.id === a);
	check('the row says 1 message waits', row.queued === 1 && row.queuedWhy === 'restart');

	// the deploy ends: the waiting message goes out by itself
	rmSync(file);
	await until(async () => (await status(a)).queued.length === 0, 'released after the restart file is gone', 30_000);
	check('released by itself once the restart is over', true);
	await until(async () => (await status(a)).state !== 'running', 'the second turn ends');
	check('the row has no mark any more', (await rows()).find((s) => s.id === a).queued === 0);

	// the global bypass (App Settings, "Messages while an update waits" → Send at once; Ben, 2026-11-18)
	pend(); await until(async () => (await (await fetch(BASE + '/healthz')).json()).restartPending, 'pending again', 15_000);
	await api('POST', `/api/sessions/${b}/messages`, { text: 'Reply with the single word: third' });
	check('with the hold on, a new message waits', (await status(b)).queued.some((q) => q.reason === 'restart'));
	await api('PUT', '/api/prefs', { restartHold: false });
	check('prefs keep the choice', (await api('GET', '/api/prefs')).restartHold === false);
	await until(async () => { const s = await status(b); return s.queued.length === 0; }, 'turning the hold off releases the waiting message', 15_000);
	check('turning the hold off sends the waiting message', true);
	await until(async () => (await status(b)).state !== 'running', 'the third turn ends');
	const r4 = await api('POST', `/api/sessions/${a}/messages`, { text: 'Reply with the single word: fourth' });
	st = await status(a);
	check('with the hold off, a new message starts at once', !r4.queued && !st.queued.length, JSON.stringify(r4));
	const hz2 = await (await fetch(BASE + '/healthz')).json();
	check('and /healthz still reports the restart pending', hz2.restartPending === true);
	await until(async () => (await status(a)).state !== 'running', 'the fourth turn ends');
	pend({ from: a }); await sleep(1500);
	const r6 = await api('POST', `/api/sessions/${a}/messages`, { text: 'Reply with the single word: sixth' });
	check('with the hold off, the chat that asked for the deploy still waits', r6.queued && (await status(a)).queued[0]?.reason === 'restart', JSON.stringify(r6));
	await api('POST', `/api/sessions/${a}/unqueue`, { id: (await status(a)).queued[0].id, send: false });
	pend({ going: true });
	await sleep(1500);
	const r5 = await api('POST', `/api/sessions/${a}/messages`, { text: 'Reply with the single word: fifth' });
	check('while the deploy is installing it still waits', r5.queued && (await status(a)).queued[0]?.reason === 'restart', JSON.stringify(r5));
	await api('PUT', '/api/prefs', { restartHold: true });
	check('the hold can be turned back on', (await api('GET', '/api/prefs')).restartHold === true);
	let bad = 0; try { await api('PUT', '/api/prefs', { restartHold: 'no' }); } catch (e) { bad = e.status; }
	check('a non-boolean is refused', bad === 400, String(bad));
	rmSync(file);
	await until(async () => (await status(a)).queued.length === 0, 'fifth released', 30_000);
	await until(async () => (await status(a)).state !== 'running', 'the fifth turn ends');
} catch (e) { failed++; console.log('FAIL', e.message); }
try { rmSync(file); } catch {}
console.log(failed ? `${failed} failed` : 'all ok'); process.exit(failed ? 1 : 0);
