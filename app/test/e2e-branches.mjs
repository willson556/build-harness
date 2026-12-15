// node test/e2e-branches.mjs [base] — rewind makes a branch (Ben, 2026-11-19). THROWAWAY instance only (two Haiku turns).
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || r.status), { status: r.status }); return j; };
const idle = async (id, label) => { const end = Date.now() + 150_000; await new Promise((r) => setTimeout(r, 1500)); for (;;) { const s = (await api('GET', `/api/sessions/${id}`)).status; if (s.state === 'idle' && s.context?.max > 0) return; if (Date.now() > end) throw new Error('timeout ' + label); await new Promise((r) => setTimeout(r, 800)); } };
const scratch = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path;
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
const say = async (i, text) => { await api('POST', `/api/sessions/${i}/messages`, { text }); await idle(i, text); };
const users = async (i) => { const r = await api('GET', `/api/sessions/${i}/messages`).catch(() => null); return r; };
try {
	await say(id, 'Reply with exactly: one');
	await say(id, 'Reply with exactly: two');
	await say(id, 'Reply with exactly: three');
	// find the second user message's uuid from the event log
	const ev = await fetch(`${BASE}/api/sessions/${id}/events?after=0`); const rd = ev.body.getReader(); const dec = new TextDecoder(); let buf = '', uuids = [];
	const t = Date.now(); while (Date.now() - t < 4000) { const { value, done } = await Promise.race([rd.read(), new Promise((r) => setTimeout(() => r({ done: true }), 1500))]); if (done) break; buf += dec.decode(value); }
	await rd.cancel().catch(() => {});
	for (const m of buf.matchAll(/data: (\{.*\})/g)) { try { const e = JSON.parse(m[1]); if (e.t === 'user' && e.uuid) uuids.push(e.uuid); } catch {} }
	check('three user messages in the log', uuids.length === 3, String(uuids.length));
	const r = await api('POST', `/api/sessions/${id}/rewind`, { userUuid: uuids[1] });
	check('rewind answered with a new chat id, branch:true', r.branch === true && r.id && r.id !== id, JSON.stringify(r).slice(0, 120));
	check('the text came back for the box', r.text === 'Reply with exactly: two', r.text);
	const parent = await api('GET', `/api/sessions/${id}/branches`);
	check('parent: one branch point at message 2 (index 1) with two members', parent.points.length === 1 && parent.points[0].k === 1 && parent.points[0].members.length === 2 && parent.points[0].members[0].id === id, JSON.stringify(parent.points));
	check('parent: the point sits on its second message', parent.points[0]?.uuid === uuids[1]);
	const child = await api('GET', `/api/sessions/${r.id}/branches`);
	check('child: same point, nothing sent yet so no message to hang on', child.points.length === 1 && child.points[0].k === 1 && child.points[0].uuid === null && child.points[0].members.map((m) => m.id).join() === [id, r.id].join());
	const list = (await api('GET', '/api/sessions?scope=main&limit=100')).sessions;
	check('list rows: child names its parent, parent does not', list.find((s) => s.id === r.id)?.parentId === id && !list.find((s) => s.id === id)?.parentId);
	// the old chat kept everything
	const kept = await fetch(`${BASE}/api/sessions/${id}/events?after=0`); const rd2 = kept.body.getReader(); let b2 = ''; const t2 = Date.now();
	while (Date.now() - t2 < 3000) { const { value, done } = await Promise.race([rd2.read(), new Promise((rr) => setTimeout(() => rr({ done: true }), 1500))]); if (done) break; b2 += dec.decode(value); }
	await rd2.cancel().catch(() => {});
	check('parent still holds all three messages', ['one', 'two', 'three'].every((w) => b2.includes(`exactly: ${w}`)));
	// the branch continues from message one and diverges
	await say(r.id, 'Reply with exactly: two-b');
	const child2 = await api('GET', `/api/sessions/${r.id}/branches`);
	check('child: once it sent a message the point sits on it', Boolean(child2.points[0]?.uuid));
	const c = await fetch(`${BASE}/api/sessions/${r.id}/events?after=0`); const rd3 = c.body.getReader(); let b3 = ''; const t3 = Date.now();
	while (Date.now() - t3 < 3000) { const { value, done } = await Promise.race([rd3.read(), new Promise((rr) => setTimeout(() => rr({ done: true }), 1500))]); if (done) break; b3 += dec.decode(value); }
	await rd3.cancel().catch(() => {});
	check('branch has message one and its own two-b, not the old two/three', b3.includes('exactly: one') && b3.includes('two-b') && !b3.includes('exactly: three'));
	// rewind in place still works and makes no branch
	const old = await api('POST', `/api/sessions/${r.id}/rewind`, { userUuid: child2.points[0].uuid, branch: false });
	check('rewind in place: same chat, no new id', !old.id && old.branch === undefined);
	// first message: branch starts empty
	const f = await api('POST', `/api/sessions/${id}/rewind`, { userUuid: uuids[0] });
	check('rewinding to the first message makes an empty branch', f.branch === true && f.fresh === true && f.text === 'Reply with exactly: one');
} catch (e) { failed++; console.log('FAIL', e.message); }
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
