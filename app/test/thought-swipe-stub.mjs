// Stubbed-page check, no server: node test/thought-swipe-stub.mjs
// (Ben, 2026-11-30, "Swiping up for a quick thought should also send. Don't default the quick thought box to two lines.")
// The Quick thought sheet's box starts one line tall and grows; a swipe up on it (and on the board's capture box) sends like ↑.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const now = Date.now();
const browser = await launch();
let errors = [];
try {
	const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
	const page = await c.newPage();
	const stub = await installStub(page, {
		api: {
			'GET /api/sessions': { sessions: [] },
			'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
			'/api/accounts': { accounts: ['personal'], default: 'personal' },
			'GET /api/prefs': { drafts: {} }, 'PUT /api/prefs': { at: now + 1000 },
			'POST /api/concierge/thought': { to: 'concierge', queued: false }, 'POST /api/board': {},
			'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
		},
		streams: { '/api/feed': [{ t: 'version', version: 'test' }] },
	});
	const cdp = await c.newCDPSession(page);
	const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
	const stroke = async ([x, y], dy, { rest = 0 } = {}) => {
		await touch('touchStart', x, y); if (rest) await sleep(rest);
		const n = Math.max(1, Math.round(Math.abs(dy) / 6));
		for (let k = 1; k <= n; k++) { await touch('touchMove', x, y + dy * k / n); await sleep(16); }
		await touch('touchEnd'); await sleep(300);
	};
	const centre = async (sel) => { const r = await page.locator(sel).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
	const posts = (from, path) => stub.calls.slice(from).filter((x) => x.method === 'POST' && x.path === path);

	await page.goto(stub.url('#/')); await page.waitForSelector('#input'); await sleep(800);
	const openThought = async () => { await page.evaluate(() => { location.hash = '#/quick-thought'; }); await page.waitForSelector('#sheet textarea.thought', { timeout: 5000 }); };
	await openThought();
		// the sheet
	await page.waitForSelector('#sheet textarea.thought', { timeout: 5000 });
	const h1 = await page.evaluate(() => { const t = document.querySelector('#sheet textarea.thought'); return { h: t.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(t).lineHeight), rows: t.rows }; });
	check('the Quick thought box starts one line tall', h1.rows === 1 && h1.h < h1.lh * 2 + 16, JSON.stringify(h1));
	await page.fill('#sheet textarea.thought', 'a\nb\nc\nd');
	await page.evaluate(() => document.querySelector('#sheet textarea.thought').dispatchEvent(new Event('input')));
	const h4 = await page.evaluate(() => document.querySelector('#sheet textarea.thought').getBoundingClientRect().height);
	check('and grows with the text', h4 > h1.h + 20, `${h1.h} -> ${h4}`);
	await page.fill('#sheet textarea.thought', 'swiped thought');
	await page.evaluate(() => { const t = document.querySelector('#sheet textarea.thought'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.dispatchEvent(new Event('input')); });
	let m = stub.calls.length;
	await stroke(await centre('#sheet textarea.thought'), -20);
	check('a short swipe up sends nothing', posts(m, '/api/concierge/thought').length === 0);
	await stroke(await centre('#sheet textarea.thought'), -90, { rest: 400 });
	check('a swipe after a long rest sends nothing', posts(m, '/api/concierge/thought').length === 0);
	await stroke(await centre('#sheet textarea.thought'), -90);
	const p = posts(m, '/api/concierge/thought');
	check('a swipe up on the sheet box sends the thought', p.length === 1 && JSON.parse(p[0].body).text === 'swiped thought', JSON.stringify(p.map((x) => x.body)));
	check('and the sheet closes', await waitFor(() => page.evaluate(() => document.getElementById('sheet').hidden || !document.querySelector('#sheet .thoughtsheet')), { timeout: 2000 }));
	// empty box: nothing
	await openThought();
	m = stub.calls.length; await stroke(await centre('#sheet textarea.thought'), -90);
	check('an empty box: a swipe does nothing', posts(m, '/api/concierge/thought').length === 0);
	await page.keyboard.press('Escape'); await sleep(450);
	// the board's box
	await page.goto(stub.url('#/board')); await page.waitForSelector('#bd-input', { state: 'visible' });
	await page.evaluate(() => { const i = document.getElementById('bd-input'); i.focus(); i.value = 'board swipe'; i.dispatchEvent(new Event('input')); });
	m = stub.calls.length;
	await stroke(await centre('#bd-input'), -90);
	const b = posts(m, '/api/board');
	check('a swipe up on the board box sends it', b.length === 1 && JSON.parse(b[0].body).text === 'board swipe', JSON.stringify(b.map((x) => x.body)));
	errors = stub.errors;
} finally { await browser.close(); }
check('no page errors', errors.length === 0, errors.join(' | '));
summary();
