// Stubbed-page check of swipe down on the message bar to put the phone keyboard away, no server: node test/swipe-down-stub.mjs
// (Ben, 2026-11-16; made reliable 2026-12-05, task board: "swipe down on chat text box doesnt reliably work", "sometimes it jitters and
// doesnt end up closing"). Real touch input over CDP on #composer. It blurs the box (keyboard away) for a mostly-down stroke from the text, ＋,
// ↑ or the padding, a slanted one and a thumb's arc that drifts sideways after the start, past 20 px or as a quick flick of 12 px or more;
// once the stroke is ours its moves are prevented (the page cannot scroll under it: that scroll was the jitter on the iPhone). It leaves
// alone a tap, a tap's wobble, a long-press, an upward or sideways stroke, a slow short stroke, a stroke on selected text, one in a long
// draft that is scrolled down (that scrolls the draft; from its top the next swipe closes), a cancelled touch, and the keyboard down.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-dddddddddddd';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Swipe down chat', account: 'personal' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Swipe down chat', firstPrompt: 'Swipe down chat', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const EVENTS = `/api/sessions/${A}/events`;
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };

const browser = await launch();
let errors = [];
try {
	const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
	const page = await c.newPage();
	const stub = await installStub(page, {
		api: {
			'GET /api/sessions': { sessions: [row] },
			[`/api/sessions/${A}`]: { status },
			[`/api/sessions/${A}/older`]: { events: [], older: 0 },
			'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
			'/api/accounts': { accounts: ['personal'], default: 'personal' },
			'GET /api/prefs': { drafts: {} }, 'PUT /api/prefs': { at: now + 1000 },
			[`POST /api/sessions/${A}/messages`]: {}, [`POST /api/sessions/${A}/interrupt`]: {},
			'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
		},
		streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EVENTS]: [HELLO, { t: 'init', commands: ['compact', 'cost'] }, { t: 'user', uuid: 'u1', seq: 1, text: 'hi' }, { t: 'caughtup' }] },
	});
	const cdp = await c.newCDPSession(page);
	const touch = (type, x, y, ts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }], ...(ts ? { timestamp: ts } : {}) });
	// a stroke from [x, y] by (dx, dy) in `step` px steps, `ms` ms of event time apart (the handler times strokes by e.timeStamp; CDP itself
	// takes 30-60 ms per event, too slow for a flick); rest = ms still before moving, hold = ms still before lifting; path(k, n) -> [x, y] overrides the straight line
	const stroke = async ([x, y], dx, dy, { rest = 0, step = 6, ms = 16, path, cancel = false, hold = 0 } = {}) => {
		let T = Date.now() / 1000; const at = (d) => (T += d / 1000);
		await touch('touchStart', x, y, at(0)); if (rest) await sleep(rest); at(rest);
		const n = Math.max(1, Math.round(Math.hypot(dx, dy) / step));
		for (let k = 1; k <= n; k++) { const [px, py] = path ? path(k, n) : [x + dx * k / n, y + dy * k / n]; await touch('touchMove', px, py, at(ms)); await sleep(Math.min(ms, 16)); }
		if (hold) await sleep(hold);
		await touch(cancel ? 'touchCancel' : 'touchEnd', 0, 0, at(hold + 4)); await sleep(200);
	};
	const centre = async (sel) => { const r = await page.locator(sel).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
	const focused = () => page.evaluate(() => document.activeElement?.id === 'input');
	const raise = async () => { await page.focus('#input'); await sleep(30); }; // "the keyboard is up"
	const prevented = () => page.evaluate(() => window.__pd.splice(0));
	const typeIn = async (t) => { await page.fill('#input', t); await page.focus('#input'); await page.evaluate(() => { const i = document.getElementById('input'); i.setSelectionRange(i.value.length, i.value.length); i.dispatchEvent(new Event('input')); }); await sleep(60); };

	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .user').count().then((n) => n >= 1));
	await page.waitForSelector('#input:not([disabled])');
	// which touchmoves on the bar were prevented (a bubbling listener on the document sees the final defaultPrevented)
	await page.evaluate(() => { window.__pd = []; document.addEventListener('touchmove', (e) => { if (e.target.closest?.('#composer')) window.__pd.push(e.defaultPrevented); }, { passive: true }); });
	await typeIn('a short draft');

	const closes = async (name, fn, { allPrevented = true } = {}) => {
		await raise(); await prevented(); await fn();
		const pd = await prevented();
		check(name, !(await focused()), 'the box kept the focus');
		if (allPrevented) check(`${name}: the page held still (its moves prevented)`, pd.length > 0 && pd.slice(1).every(Boolean), JSON.stringify(pd)); // the first move may be within the 6 px wobble
	};
	const stays = async (name, fn, { noPrevent = true } = {}) => {
		await raise(); await prevented(); await fn();
		const pd = await prevented();
		check(name, await focused(), 'the box lost the focus');
		if (noPrevent) check(`${name}: nothing prevented`, pd.every((v) => !v), JSON.stringify(pd));
	};

	// 1. from every part of the bar
	await closes('a swipe down from the text closes the keyboard', async () => stroke(await centre('#input'), 0, 60));
	await closes('a swipe down from ＋ closes it', async () => stroke(await centre('#attach'), 0, 60));
	await closes('a swipe down from ↑ closes it', async () => stroke(await centre('#send'), 0, 60));
	await closes('a swipe down from the padding under the box closes it', async () => { const r = await page.locator('#composer').boundingBox(), b = await page.locator('#composer .box').boundingBox(); await stroke([b.x + b.width / 2, (b.y + b.height + r.y + r.height) / 2], 0, 60); });
	await closes('a swipe down from the padding beside the box closes it', async () => { const r = await page.locator('#composer').boundingBox(), b = await page.locator('#composer .box').boundingBox(); await stroke([r.x + Math.max(2, (b.x - r.x) / 2), b.y + b.height / 2], 0, 60); });
	check('the draft is untouched', (await page.evaluate(() => document.getElementById('input').value)) === 'a short draft');
	check('no message was sent', stub.calls.filter((x) => x.method === 'POST' && x.path.endsWith('/messages')).length === 0);

	// 2. the strokes the old handler lost (on the iPhone: a thumb's arc, 2026-12-05)
	await closes('a slanted stroke (90 down, 70 sideways) closes it', async () => stroke(await centre('#input'), 70, 90));
	await closes('a thumb\'s arc (down first, then 60 px sideways) closes it', async () => { const [x, y] = await centre('#input'); await stroke([x, y], 60, 30, { path: (k, n) => [x + 60 * Math.max(0, (k / n - 0.3) / 0.7), y + 30 * k / n] }); });
	await closes('a slow stroke past 20 px closes it', async () => stroke(await centre('#input'), 0, 24, { step: 3, ms: 40 }));
	await closes('a quick 16 px flick closes it', async () => stroke(await centre('#attach'), 0, 16, { step: 8, ms: 8 }));
	await closes('a quick flick after the finger rested 150 ms (under a long-press) closes it', async () => stroke(await centre('#attach'), 0, 16, { step: 8, ms: 8, rest: 150 }));

	// 3. what it leaves alone
	await stays('a tap leaves the keyboard up', async () => { const [x, y] = await centre('#input'); let T = Date.now() / 1000; await touch('touchStart', x, y, T); await touch('touchEnd', 0, 0, T + 0.05); await sleep(200); });
	await stays('a tap with a 4 px wobble leaves it up, nothing prevented', async () => stroke(await centre('#input'), 1, 4, { step: 2 })); // (Chromium sends these moves not at all; on iOS they are under the 6 px slop)
	// Chromium (unlike iOS, which reports moves from 1-2 px) sends no touchmove inside its 15 px slop, and a touch held on a button focuses the
	// button: so this one is on the text and goes past 15 px, slowly, and stops before lifting (on the iPhone a slow 15 px stroke from ＋ was checked by hand)
	await stays('a slow 18 px stroke that stops before lifting (no flick) leaves it up', async () => stroke(await centre('#input'), 0, 18, { step: 3, ms: 40, hold: 120 }), { noPrevent: false });
	await stays('a long-press then a swipe down leaves it up', async () => stroke(await centre('#input'), 0, 60, { rest: 450 }));
	await typeIn('');
	await stays('an upward stroke leaves it up (empty box: no send)', async () => stroke(await centre('#input'), 0, -60), { noPrevent: false }); // swipe up's own
	await stays('a sideways stroke leaves it up', async () => stroke(await centre('#input'), -80, 20));
	check('no sidebar or files pane opened', await page.evaluate(() => !document.getElementById('app').classList.contains('drawer-open') && !document.querySelector('.viewer:not([hidden])')));
	await typeIn('select me please');
	await page.evaluate(() => document.getElementById('input').setSelectionRange(0, 6));
	await stays('with text selected, a stroke on the text leaves it up (the selection\'s own)', async () => stroke(await centre('#input'), 0, 60));
	await page.evaluate(() => document.getElementById('input').setSelectionRange(0, 6));
	await closes('with text selected, a stroke from ＋ still closes it', async () => stroke(await centre('#attach'), 0, 60));
	await stays('a quick 16 px flick that the system cancels (no lift) leaves it up', async () => stroke(await centre('#attach'), 0, 16, { step: 8, ms: 8, cancel: true }), { noPrevent: false }); // released, the same flick closes (above)
	await page.evaluate(() => document.getElementById('input').blur()); await prevented();
	await stroke(await centre('#input'), 0, 60);
	check('with the keyboard down, nothing is prevented (the page scrolls as ever)', (await prevented()).every((v) => !v));

	// 4. a long draft: scrolled down, the stroke scrolls it; from its top, the next one closes
	await typeIn(Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
	const sc = await page.evaluate(() => { const i = document.getElementById('input'); i.scrollTop = i.scrollHeight; return { top: i.scrollTop, sh: i.scrollHeight, ch: i.clientHeight }; });
	check('the long draft scrolls in its box, scrolled to its end', sc.sh > sc.ch + 20 && sc.top > 20, JSON.stringify(sc));
	await stays('a long draft scrolled down: a stroke on it leaves the keyboard up, nothing prevented (it scrolls the draft)', async () => stroke(await centre('#input'), 0, 60));
	await closes('a long draft scrolled down: a stroke from ＋ closes it', async () => stroke(await centre('#attach'), 0, 60));
	await page.evaluate(() => { document.getElementById('input').scrollTop = 0; });
	await closes('a long draft at its top: a stroke on it closes it', async () => { await page.evaluate(() => { document.getElementById('input').scrollTop = 0; }); await stroke(await centre('#input'), 0, 60); });
	errors = stub.errors;
} finally { await browser.close(); }
check('no page errors', errors.length === 0, errors.join(' | '));
summary();
