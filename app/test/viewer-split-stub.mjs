// Stubbed-page check of the file viewer's split screen on a phone (2026-11-30), no server: node test/viewer-split-stub.mjs
// Phone: a file opens full screen; the header's split button turns it into a shade from the top with the chat below (and the
// slide-in animation), another file link tapped in the chat shows in the shade, the grip (real CDP touches) sets its height,
// the choice and height survive a close and a reload, the shade has no header (the file starts at the top; ‹ full-screen ✕ on the grip strip), a swipe right closes it, the grip dragged to the top closes it,
// the strip's full screen button goes back to full screen, the files pane opens in the shade (back on the strip). Desktop: no split button, the viewer stays a side pane
// even with split saved. Shots in /tmp/vsplit-*.png.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-bbbbbbbbbbbb';
const CWD = '/tmp/vsplit';
const now = Date.now();
const status = { id: A, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Split chat', account: 'personal', pins: [], hides: [] };
const row = { id: A, cwd: CWD, account: 'personal', project: 'vsplit', title: 'Split chat', firstPrompt: 'x', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'vsplit', models: [] };
const REPLY = 'The code is in [thing.mjs](app/thing.mjs) and the plan in [plan.md](notes/plan.md).';
const SRC = Array.from({ length: 80 }, (_, i) => `const v${i + 1} = ${i + 1};`).join('\n') + '\n';
const FILES = { [`${CWD}/app/thing.mjs`]: { kind: 'text', lang: 'javascript', text: SRC }, [`${CWD}/notes/plan.md`]: { kind: 'markdown', lang: 'markdown', text: '# The plan\n\nstep one\n' } };
const opts = {
	api: {
		'GET /api/sessions': { sessions: [row] },
		[`/api/sessions/${A}`]: { status },
		[`/api/sessions/${A}/older`]: { events: [], older: 0 },
		[`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
		'/api/file': (r) => {
			const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
			if (p === CWD) return { path: CWD, name: 'vsplit', kind: 'dir', entries: [{ name: 'app', dir: true }, { name: 'readme.txt', dir: false, size: 4 }] };
			const abs = p.startsWith('/') ? p : `${CWD}/${p}`, f = FILES[abs];
			if (!f) return { status: 404, body: { error: 'not found' } };
			return { path: abs, name: abs.split('/').pop(), size: f.text.length, kind: f.kind, lang: f.lang, text: f.text, line: 0, end: 0, mtime: 1 };
		},
		'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
		'GET /api/prefs': {}, 'GET /api/usage': { rows: [] },
		'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
		'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	},
	streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', text: 'where is it' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] },
};

const browser = await launch();
try {
	// ---------- phone ----------
	{
		const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
		const page = await c.newPage();
		const stub = await installStub(page, opts);
		const cdp = await c.newCDPSession(page);
		const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
		const stroke = async (x0, y0, x1, y1, n = 14) => { await touch('touchStart', x0, y0); for (let k = 1; k <= n; k++) { await touch('touchMove', x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n); await sleep(16); } await sleep(60); await touch('touchEnd'); await sleep(400); };
		const open = () => page.locator('#viewer:not([hidden])').count().then((n) => n > 0);
		const box = (sel) => page.locator(sel).boundingBox();
		const H = 844;
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 2));
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click();
		await waitFor(() => page.locator('#viewer .vsrc').count().then((n) => n > 0));
		let v = await box('#viewer');
		check('phone: a file opens full screen by default', v && v.y === 0 && v.height > H - 10, JSON.stringify(v));
		check('phone: the header has the split button', await page.locator('#viewer .vsplitbtn').isVisible() && (await page.locator('#viewer .vsplitbtn').getAttribute('aria-pressed')) === 'false');

		// full screen: the header's buttons fit (the middle scrolls, ‹ split ✕ stay), a Markdown file's too
		const lastIn = async () => { const b = await box('#viewer .vclose'), sb = await box('#viewer .vsplitbtn'), pb = await box('#viewer .vpath'); return b.x + b.width <= 391 && sb.x + sb.width <= b.x + 1 && pb.width >= 100; };
		check('phone: full screen: ✕ and the split button stay on screen, the path keeps room', await lastIn());
		await page.locator('.view-head').evaluate((el) => { el.scrollLeft = 999; }); await sleep(80);
		await page.screenshot({ path: '/tmp/vsplit-head-scrolled.png', clip: { x: 0, y: 0, width: 390, height: 120 } });
		check('phone: the header scrolled to its end still shows back, split and ✕', (await box('#viewer .view-head > .vbtn:first-child')).x >= -1 && (await box('#viewer .vclose')).x + 38 <= 391);
		await page.locator('#viewer .vclose').click(); await waitFor(() => open().then((o) => !o));
		await page.locator('#log .prose a[data-fp="notes/plan.md"]').click();
		await waitFor(() => page.locator('#viewer h1').count().then((n) => n > 0));
		check('phone: full screen: a Markdown file (one more button) keeps ✕ on screen', await lastIn());

		// split on: the shade has no header, its strip has the controls
		await page.locator('#viewer .vsplitbtn').click();
		check('phone: split shows the slide-from-top animation', (await page.$eval('#viewer', (el) => getComputedStyle(el).animationName)) === 'vshade-in');
		await sleep(350);
		v = await box('#viewer');
		const chat = await box('#chat'), comp = await box('#composer');
		check('phone: split puts the viewer at the top at about 45%', v.y === 0 && Math.abs(v.height - H * 0.45) < 6, JSON.stringify(v));
		check('phone: the chat sits below the shade with its message box on screen', chat.y >= v.height - 1 && comp.y + comp.height <= H + 1 && comp.y > v.height, JSON.stringify({ chat, comp }));
		check('phone: split hides the file header bar', !(await page.locator('#viewer .view-head').isVisible()));
		const hb = await box('#viewer h1');
		check('phone: the file starts at the top of the shade', hb && hb.y < 40, JSON.stringify(hb));
		check('phone: the grip strip shows at the shade foot with full screen and close', await page.locator('#viewer .vshade-grip').isVisible() && await page.locator('#viewer .vsfull').isVisible() && await page.locator('#viewer .vsclose').isVisible());
		check('phone: no back button with nothing to go back to', !(await page.locator('#viewer .vsback').isVisible()));
		check('phone: split hides the chat header', !(await page.locator('#top').isVisible()));
		await page.evaluate(() => { const t = document.createElement('span'); t.className = 'vlive vgone'; t.textContent = 'Deleted'; document.querySelector('#viewer .view-head').append(t); });
		check('phone: the hidden header\'s Deleted mark shows on the strip', Boolean(await waitFor(() => page.locator('#viewer .vshade-grip .vslive').innerText().then((t) => t === 'Deleted'), { timeout: 1500 })));
		check('phone: the strip is a group, its middle the separator', (await page.getAttribute('#viewer .vshade-grip', 'role')) === 'group' && (await page.locator('#viewer .vshade-grip [role=separator]').count()) === 1);
		check('phone: the choice is saved', (await page.evaluate(() => localStorage.getItem('viewer-split'))) === '1');

		// another link in the chat while split: the shade shows it
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click();
		check('phone: a link tapped in the chat opens in the shade', Boolean(await waitFor(() => page.locator('#viewer .vsrc').count().then((n) => n > 0))) && (await box('#viewer')).height < H * 0.5);
		await page.screenshot({ path: '/tmp/vsplit-phone-split.png' });

		// the grip sets the height (touch drag)
		let g = await box('#viewer .vshade-grip');
		await stroke(195, g.y + g.height / 2, 195, H * 0.7);
		v = await box('#viewer');
		check('phone: dragging the grip sets the shade height', Math.abs(v.height - H * 0.7) < 20, JSON.stringify(v));
		check('phone: the viewer stays open after a resize', await open());
		check('phone: the height is saved', Math.abs(Number(await page.evaluate(() => localStorage.getItem('viewer-splitf'))) - 0.7) < 0.03);
		await page.screenshot({ path: '/tmp/vsplit-phone-tall.png' });

		// close (the strip's ✕) and reopen: still split, same height; reload too
		await page.locator('#viewer .vsclose').click(); await waitFor(() => open().then((o) => !o));
		check('phone: the chat header is back when the shade closes', (await box('#chat')).y === 0 && await page.locator('#top').isVisible());
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click(); await waitFor(open);
		await sleep(300);
		v = await box('#viewer');
		check('phone: reopening keeps split and the height', Math.abs(v.height - H * 0.7) < 20, JSON.stringify(v));
		await page.reload();
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 2));
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click(); await waitFor(open); await sleep(300);
		v = await box('#viewer');
		check('phone: after a reload a file opens split at the saved height', v.y === 0 && Math.abs(v.height - H * 0.7) < 20, JSON.stringify(v));

		// a swipe right on the file closes the shade
		await stroke(60, 200, 330, 210);
		check('phone: a swipe right closes the shade', Boolean(await waitFor(() => open().then((o) => !o), { timeout: 1500 })));

		// the grip dragged to the top closes it, and the height is not lost
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click(); await waitFor(open); await sleep(300);
		g = await box('#viewer .vshade-grip');
		await stroke(195, g.y + g.height / 2, 195, 20, 24);
		check('phone: the grip dragged to the top closes the shade', Boolean(await waitFor(() => open().then((o) => !o), { timeout: 1500 })));
		check('phone: closing that way keeps the saved height', Math.abs(Number(await page.evaluate(() => localStorage.getItem('viewer-splitf'))) - 0.7) < 0.03);

		// the files pane opens in the shade, the chat still below
		await page.evaluate(() => document.getElementById('files').click());
		await waitFor(() => page.locator('#viewer .vfiles').count().then((n) => n > 0)); await sleep(350); // past the slide-in
		v = await box('#viewer');
		check('phone: the files pane opens in the shade too', v.y === 0 && v.height < H * 0.75, JSON.stringify(v));
		await page.locator('#viewer .vfiles [data-fp]').first().click();
		await waitFor(() => page.locator('#viewer .vfiles').count().then((n) => n === 0));
		check('phone: a file opened from the pane shows the strip\'s back button', await waitFor(() => page.locator('#viewer .vsback').isVisible()));
		await page.locator('#viewer .vsback').click();
		check('phone: back on the strip returns to the files pane', Boolean(await waitFor(() => page.locator('#viewer .vfiles').count().then((n) => n > 0))));
		await page.locator('#viewer .vsclose').click(); await waitFor(() => open().then((o) => !o));

		// a very short screen (landscape, keyboard up): the message box still fits below the shade
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click(); await waitFor(open);
		await page.setViewportSize({ width: 390, height: 320 }); await sleep(400);
		const sv = await box('#viewer'), sc = await box('#composer');
		check('phone: on a 320 px tall screen the shade shrinks and the message box stays on screen', sv.height <= 320 * 0.36 && sc.y + sc.height <= 321 && sc.y >= sv.height, JSON.stringify({ sv, sc }));
		await page.setViewportSize({ width: 390, height: H }); await sleep(300);
		await page.locator('#viewer .vsclose').click(); await waitFor(() => open().then((o) => !o));

		// back to full screen
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click(); await waitFor(open); await sleep(300);
		await page.locator('#viewer .vsfull').click(); await sleep(100);
		v = await box('#viewer');
		check('phone: the header bar is back in full screen', await page.locator('#viewer .view-head').isVisible() && (await page.locator('#viewer .vsplitbtn').getAttribute('aria-pressed')) === 'false');
		check('phone: the strip\'s full screen button goes back to full screen', v.y === 0 && v.height > H - 10, JSON.stringify(v));
		check('phone: full screen is saved', (await page.evaluate(() => localStorage.getItem('viewer-split'))) === '0');
		await page.screenshot({ path: '/tmp/vsplit-phone-full.png' });
		check('phone: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	// ---------- phone, reduced motion: no slide ----------
	{
		const c = await ctx(browser, 'phone', { serviceWorkers: 'block', reducedMotion: 'reduce' });
		const page = await c.newPage();
		await page.addInitScript(() => localStorage.setItem('viewer-split', '1'));
		const stub = await installStub(page, opts);
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 2));
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click();
		await waitFor(() => page.locator('#viewer:not([hidden])').count().then((n) => n > 0));
		check('reduced motion: the shade opens split without the slide', (await page.$eval('#viewer', (el) => getComputedStyle(el).animationName)) === 'none' && (await page.locator('#viewer').boundingBox()).height < 844 * 0.6);
		await c.close();
	}
	// ---------- desktop: nothing changes ----------
	{
		const c = await ctx(browser, 'desktop', { serviceWorkers: 'block' });
		const page = await c.newPage();
		await page.addInitScript(() => localStorage.setItem('viewer-split', '1'));
		const stub = await installStub(page, opts);
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 2));
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click();
		await waitFor(() => page.locator('#viewer .vsrc').count().then((n) => n > 0));
		const v = await page.locator('#viewer').boundingBox();
		check('desktop: the viewer is still a side pane with split saved', v.x > 300 && v.height > 800 && v.y === 0, JSON.stringify(v));
		check('desktop: no split button or grip shows', !(await page.locator('#viewer .vsplitbtn').isVisible()) && !(await page.locator('#viewer .vshade-grip').isVisible()));
		check('desktop: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
} finally { await browser.close(); }
summary();
