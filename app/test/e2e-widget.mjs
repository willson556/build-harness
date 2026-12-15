// The iPhone widgets' server side (lib/widget.mjs, routes/widget.mjs; Ben 2026-12-07), end to end on a throwaway instance with an APNs stub.
// No model calls: chats are created and pinned, never spoken to.
//   1. GET /api/widget answers with the snapshot (pinned first, counts);
//   2. with an app token on file, a change (a new chat, a pin, a rename) sends ONE quiet background push to the stub after it settles,
//      carrying the same rows; a poke with nothing changed sends none.
// Usage: eval "$(app/test/instance.sh start APNS_STUB_FILE=/tmp/x/apns.jsonl WIDGET_SETTLE_MS=200 WIDGET_PUSH_GAP_MS=1000)"
//        node app/test/e2e-widget.mjs "$BASE" /tmp/x/apns.jsonl
import { readFileSync } from 'node:fs';
const [base, stubFile] = process.argv.slice(2);
if (!base || !stubFile) { console.error('usage: e2e-widget.mjs <base> <APNS_STUB_FILE>'); process.exitCode = 2; } else {
	let failed = 0;
	const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
	const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const bg = () => { try { return readFileSync(stubFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.background); } catch { return []; } };
	const until = async (f, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(100); } return false; };

	const cwd = (await req('GET', '/api/projects')).body.projects.find((p) => p.name === 'Scratch')?.path;
	const mk = async () => (await req('POST', '/api/sessions', { cwd })).body.id;

	// no app token yet: the endpoint answers, nothing is pushed
	const A = await mk();
	let w = await req('GET', '/api/widget');
	check('GET /api/widget answers', w.status === 200 && w.body.v === 1 && Array.isArray(w.body.rows), JSON.stringify(w.body).slice(0, 200));
	check('the new chat is a row', w.body.rows.some((r) => r.id === A && r.state === 'idle' && r.project));
	for (let i = 0; i < 9; i++) await mk();
	check('?n= asks for more rows (the push sends 8)', (await req('GET', '/api/widget?n=10')).body.rows.length === 10 /* no pinned chats yet: 10 recent */ && (await req('GET', '/api/widget')).body.rows.length === 8 && (await req('GET', '/api/widget?n=999')).status === 200);
	await sleep(600);
	check('no app token: no background push', bg().length === 0);

	// the app signs up; then a pin is a change
	check('app token kept', (await req('POST', '/api/push/app', { token: 'cd'.repeat(32), env: 'development', device: 'iPhone test' })).status === 201);
	const B = await mk();
	check('pin B', (await req('PATCH', `/api/sessions/${B}`, { pinned: true })).status === 200);
	check('one background push arrives', await until(() => bg().length >= 1, 5000), String(bg().length));
	const first = bg()[0];
	check('it is for the app token, with the snapshot', first?.token === 'cd'.repeat(32) && first.background?.widget?.v === 1);
	check('pinned B is first', first?.background?.widget?.rows?.[0]?.id === B && first.background.widget.rows[0].pinned === true, JSON.stringify(first?.background?.widget?.rows?.map((r) => r.id)));
	w = await req('GET', '/api/widget');
	check('the endpoint agrees', w.body.rows[0]?.id === B);

	// nothing changed: a poke (another chat's read mark, here a no-op PATCH) sends nothing new
	const n = bg().length;
	await req('PATCH', `/api/sessions/${B}`, { pinned: true });
	await sleep(1800);
	check('no change: no new push', bg().length === n, `${bg().length} vs ${n}`);

	// a rename is a change, after the gap
	await req('PATCH', `/api/sessions/${B}`, { title: 'Widget e2e renamed' });
	check('a rename pushes again', await until(() => bg().length > n, 5000));
	check('with the new title', bg().at(-1)?.background?.widget?.rows?.some((r) => r.id === B && r.title === 'Widget e2e renamed'));

	await req('PATCH', `/api/sessions/${B}`, { pinned: false });
	console.log(failed ? `${failed} FAILED` : 'all ok');
	process.exitCode = failed ? 1 : 0;
}
