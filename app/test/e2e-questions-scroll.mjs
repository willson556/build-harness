// node test/e2e-questions-scroll.mjs [port] — the question carousel always comes to rest ON a card (Ben, 2026-12-18: "question
// carousel can often get stuck between cards on scrolling"), against a SCRIPTED backend (the harness of e2e-render.mjs: the real
// public/ files, a fake API and an event stream this script writes). Touch drags that pause, flicks and turn-backs on a phone, trackpad
// wheels with gaps on a desktop; then the same with the browser's own snap switched off (a style override standing in for a Safari that
// gives up half way). After each, the track must rest exactly on a card, with the counter and the inert cards agreeing.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, ctx, end } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3996;
const SID = '11111111-2222-4333-8444-555555555555';
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const status = (over = {}) => ({ id: SID, cwd: '/tmp/render-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Render test', since: null, activity: null, ...over });
let onConnect = { status: status(), partial: null }; // what `hello` says to a page that (re)connects
const responses = [];
let seq = 0; const subs = new Set();
const push = (ev, { store = true } = {}) => { const line = store ? `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n` : `data: ${JSON.stringify(ev)}\n\n`; for (const res of subs) res.write(line); };
const pushStatus = (over) => push({ t: 'status', status: status(over) }, { store: false });

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: onConnect.older || 0, status: onConnect.status, partial: onConnect.partial, project: 'Render', models: [] })}\n\n`);
		for (const ev of onConnect.history || []) res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`); // the newest stretch of the history
		res.write('data: {"t":"caughtup"}\n\n');
		const beat = setInterval(() => res.write(`data: ${JSON.stringify({ t: 'beat', version: 'test' })}\n\n`), 10000); // as lib/http.mjs: a silent stream is taken for dead after 40 s and reopened, and this server replays nothing
		subs.add(res); req.on('close', () => { clearInterval(beat); subs.delete(res); }); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); const beat = setInterval(() => res.write('data: {"t":"beat","version":"test"}\n\n'), 10000); req.on('close', () => clearInterval(beat)); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status: onConnect.status });
	if (p === `/api/sessions/${SID}/older`) return json(200, { events: onConnect.olderEvents || [], older: 0 }); // the stretch before it
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === `/api/sessions/${SID}/respond`) { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { responses.push(JSON.parse(b)); json(200, {}); }); return; }
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p === '/api/prefs') return json(200, {});
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' }; // as server.mjs serves them
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); } // a folder (/viz/, prefetched by the page) is not a file
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await launch();
const page = await (await ctx(browser, 'phone')).newPage();
const desk = await (await ctx(browser, 'desktop')).newPage();
const errors = [];
for (const pg of [page, desk]) pg.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
const wl = () => page.locator('.working .wl').innerText().catch(() => '');
const MEM = '/home/x/.claude/projects/-home-x-projects-p/memory';


const Q = (question, header, labels, multiSelect = false) => ({ question, header, multiSelect, options: labels.map((label) => ({ label, description: `A longer line about why you might pick ${label}, as Claude writes them.` })) });
const card = (pg) => pg.locator('.card.qcard').last();
const counter = (pg) => card(pg).locator('.qcount').innerText().catch(() => '');
const inertMap = (pg) => card(pg).locator('.qblock').evaluateAll((bs) => bs.map((b) => (b.inert ? 1 : 0)).join(''));

// where the track is, where its cards are, and what the card thinks is current
const where = (pg) => card(pg).evaluate((c) => {
	const t = c.querySelector('.qtrack'), b = [...t.querySelectorAll('.qblock')], xs = b.map((x) => x.offsetLeft - b[0].offsetLeft);
	const x = t.scrollLeft, near = xs.reduce((a, v, i) => (Math.abs(v - x) < Math.abs(xs[a] - x) ? i : a), 0);
	return { x: Math.round(x * 10) / 10, xs, near, off: Math.round(Math.abs(xs[near] - x) * 10) / 10, count: c.querySelector('.qcount')?.textContent, inert: b.map((q) => (q.inert ? 1 : 0)).join('') };
});
const rested = async (pg, name) => {
	await sleep(1100);
	const w = await where(pg);
	const ok = w.off <= 1 && w.count === `${w.near + 1} / ${w.xs.length}` && w.inert === w.xs.map((_, i) => (i === w.near ? 0 : 1)).join('');
	check(`${name}: comes to rest on a card`, ok, JSON.stringify(w));
	return w;
};
let cdp, box, Y;
const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(x), y: Y }] });
const drag = async (from, steps, pauseAt = -1, pause = 0, stepMs = 16) => { // steps: list of x offsets from `from`
	const b = await card(page).locator('.qtrack').boundingBox(); Y = Math.round(b.y + Math.min(60, b.height / 2)); // where the track is now: the card moves as the chat lays out
	if (!(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.qtrack')), { x: from, y: Y }))) throw new Error('the touch does not start on the track');
	await touch('touchStart', from);
	for (let k = 0; k < steps.length; k++) { await touch('touchMove', from + steps[k]); await sleep(stepMs); if (k === pauseAt) await sleep(pause); }
	await touch('touchEnd');
};
const ramp = (to, n) => Array.from({ length: n }, (_, k) => Math.round(((k + 1) / n) * to));
try {
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	await desk.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && subs.size < 2; i++) await sleep(100); await sleep(900);
	push({ t: 'question', reqId: 'q1', questions: [Q('Which database?', 'Database', ['Postgres', 'SQLite', 'MySQL']), Q('Which features?', 'Features', ['Auth', 'Search', 'Export', 'Billing', 'Admin'], true), Q('Deploy where?', 'Hosting', ['Server', 'Pi']), Q('When?', 'When', ['Now', 'Later', 'Never'])] });
	await sleep(700);
	cdp = await page.context().newCDPSession(page);
	box = await card(page).locator('.qtrack').boundingBox();
	const W = box.width, R = box.x + W * 0.85, L = box.x + W * 0.15;
	await rested(page, 'at the start');
	await drag(R, ramp(-W * 0.4, 12), 11, 400); await rested(page, 'a slow drag that rests 0.4 s before letting go');
	await drag(R, ramp(-W * 0.6, 12), 5, 300); await rested(page, 'a drag that pauses half way, then goes on');
	await drag(L, ramp(W * 0.3, 10), 9, 500, 30); await rested(page, 'a short drag back, held, let go');
	await drag(R, ramp(-W * 0.9, 6), -1, 0, 8); await rested(page, 'a quick flick');
	await drag(R, ramp(-W * 0.9, 6), -1, 0, 8); await sleep(120); await drag(R, ramp(-W * 0.5, 6), -1, 0, 8); await rested(page, 'a second flick while the first still settles');
	await drag(L, [...ramp(W * 0.5, 8), ...ramp(W * 0.5, 8).reverse().map((v) => v - 10)], 7, 200, 24); await rested(page, 'a drag that turns back');
	for (let r = 0; r < 6; r++) { const back = r % 2 === 0; await drag(back ? L : R, ramp((back ? 1 : -1) * W * (0.2 + 0.1 * r), 8), 7, 100 + 60 * r, 20); await rested(page, `a hesitant drag ${r + 1}`); }

	/* desktop: a trackpad's sideways scroll comes as many small wheel events, sometimes with gaps */
	await rested(desk, 'desktop at the start');
	const wheels = async (dx, n, gap) => { // over the middle of the track as it is now (the card can move as the chat lays out)
		const b = await card(desk).locator('.qtrack').boundingBox(); await desk.mouse.move(b.x + b.width / 2, b.y + Math.min(60, b.height / 2));
		if (!(await desk.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.qtrack')), { x: b.x + b.width / 2, y: b.y + Math.min(60, b.height / 2) }))) throw new Error('the pointer is not over the track');
		for (let k = 0; k < n; k++) { await desk.mouse.wheel(dx, 0); await sleep(gap); }
	};
	await wheels(60, 16, 20); await rested(desk, 'a steady trackpad swipe');
	await wheels(50, 18, 150); await rested(desk, 'a slow trackpad swipe with gaps');
	await wheels(-20, 6, 200); await rested(desk, 'a short, hesitant trackpad nudge back');
	await wheels(90, 8, 16); await wheels(-60, 4, 16); await rested(desk, 'a trackpad swipe that turns back');
	await wheels(-24, 40, 60); await rested(desk, 'a long, slow trackpad drift');
	await card(desk).locator('.qarrow').last().click(); await sleep(80); await wheels(-20, 4, 30); await rested(desk, 'a scroll during the arrow\'s slide');

	/* the same with the browser's own snapping switched off (style override): stands in for a Safari that gives up on a snap half way.
	   The carousel must still come to rest on a card by itself. */
	for (const pg of [page, desk]) await pg.addStyleTag({ content: '.qtrack.multi { scroll-snap-type: none !important; }' });
	await sleep(300);
	await drag(L, ramp(W * 0.9, 10)); await rested(page, 'no browser snap: a drag back');
	await drag(R, ramp(-W * 0.3, 10), 9, 300); await rested(page, 'no browser snap: a third of a card, held, let go');
	await drag(R, ramp(-W * 0.7, 10), 9, 300); await rested(page, 'no browser snap: most of a card, held, let go');
	await drag(L, ramp(W * 0.9, 6), -1, 0, 8); await rested(page, 'no browser snap: a flick back');
	await drag(R, ramp(-W * 0.9, 6), -1, 0, 8); await rested(page, 'no browser snap: a flick on');
	await drag(L, ramp(W * 0.45, 10), 4, 400, 30); await rested(page, 'no browser snap: a drag that pauses mid-way');
	await wheels(-74, 5, 20); await rested(desk, 'no browser snap: a short trackpad swipe');
	await wheels(-40, 25, 40); await rested(desk, 'no browser snap: a slow trackpad drift');
	await wheels(46, 12, 160); await rested(desk, 'no browser snap: a trackpad swipe with gaps');
	await card(desk).locator('.qarrow').first().click(); await sleep(400); await rested(desk, 'no browser snap: the ‹ arrow still lands');
} catch (e) { failed++; console.log(`${ms()} FAIL threw: ${e.stack || e}`); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
end(failed ? 1 : 0); /* not process.exit(): see lib/end.mjs */
