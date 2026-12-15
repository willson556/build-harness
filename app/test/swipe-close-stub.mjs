// Stubbed-page check of swipeClose (js/swipe-away.js): the file viewer, the files pane and the sheet close with a swipe, on a phone and
// in a desktop browser (Ben, 2026-12-05, task board: "a swipe down when the sheet is fully expanded should close it ... make those phone
// sheet gestures work in the web browser (desktop Safari or Chrome with a touch screen or trackpad) ... Keep scroll inside the content from
// triggering the close unless the content is at the top"; on the card: "Desktop layout too"). Real touch input (CDP Input.dispatchTouchEvent,
// so the browser scrolls natively) and trackpad-like wheel events (Playwright mouse.wheel: pixel deltas, a gap between gestures).
//   phone:   the full-screen viewer closes on a pull down from the middle at the top; scrolled, a short down stroke only scrolls; one stroke
//            back to the top and on closes it; a swipe right closes it; the split shade does not close on a pull down; the files pane too.
//   desktop: the dialog closes on a two-finger pull down that starts at its top; a scroll up reaching the top (one gesture, no gap) does not;
//            a mouse-wheel notch, ⌃+wheel and a short pull do not (the short one springs back); the viewer pane closes on a two-finger swipe
//            right, never on a vertical one; with a touch screen a drag down closes the dialog and a drag right the viewer pane.
// node test/swipe-close-stub.mjs; WEBKIT_EXE=<pw_run.sh> runs the trackpad part in WebKit instead (no CDP there, so no touch parts).
import { launch, webkit, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaab';
const CWD = '/tmp/swstub';
const now = Date.now();
const status = { id: A, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Swipe chat', account: 'personal', pins: [] };
const row = { id: A, cwd: CWD, account: 'personal', project: 'swstub', title: 'Swipe chat', firstPrompt: 'Swipe chat', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'swstub', models: [] };
const SRC = Array.from({ length: 300 }, (_, i) => `const v${i + 1} = ${i + 1};`).join('\n') + '\n';

const WK = process.env.WEBKIT_EXE, browser = WK ? await webkit.launch({ executablePath: WK }) : await launch();
async function setup(kind, extra = {}) {
	const page = await (await ctx(browser, kind, { serviceWorkers: 'block', ...extra })).newPage();
	const errs = []; page.on('pageerror', (e) => { if (!/\/js\/(settings|settings-prompts|tools-sheet)\.js/.test(e.stack || '')) errs.push(process.env.STACK ? e.stack : e.message); }); // the settings sheet's own panels want more stubbed data than this test gives (spares, prompts, tools): not this test's concern
	const stub = await installStub(page, {
		api: {
			'GET /api/sessions': { sessions: [row] },
			[`/api/sessions/${A}`]: { status },
			[`/api/sessions/${A}/older`]: { events: [], older: 0 },
			[`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
			'/api/file': (r) => {
				const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
				if (p === CWD) return { path: CWD, name: 'swstub', kind: 'dir', entries: Array.from({ length: 4 }, (_, i) => ({ name: `f${i}.txt`, dir: false, size: 4 })) };
				return { path: `${CWD}/long.mjs`, name: 'long.mjs', size: SRC.length, kind: 'text', lang: 'javascript', text: SRC, line: 0, end: 0, mtime: 1 };
			},
			'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
			'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/me': { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 }, 'GET /api/auth/state': { hasPasskeys: false, unlocked: true, passkeys: [] }, 'GET /api/push/state': { devices: [] },
			'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
			'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
		},
		streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', text: 'where' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'It is in [long.mjs](long.mjs).\n\n```\n' + 'x'.repeat(600) + '\n```' }] }, { t: 'caughtup' }] },
	});
	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 1));
	await sleep(300);
	const cdp = WK ? null : await page.context().newCDPSession(page);
	const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
	// one finger through the given points, `ms` per 8 px step
	const stroke = async (pts, ms = 16) => {
		await touch('touchStart', ...pts[0]);
		for (let i = 1; i < pts.length; i++) {
			const [ax, ay] = pts[i - 1], [bx, by] = pts[i]; const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 8));
			for (let k = 1; k <= n; k++) { await touch('touchMove', ax + (bx - ax) * k / n, ay + (by - ay) * k / n); await sleep(ms); }
		}
		await sleep(60); await touch('touchEnd'); await sleep(450);
	};
	// a trackpad gesture: `n` wheel steps 16 ms apart at (x, y), then idle long enough for the next to count as a new gesture
	const swipe = async (x, y, dx, dy, n, mods = []) => {
		await page.mouse.move(x, y); for (const m of mods) await page.keyboard.down(m);
		for (let i = 0; i < n; i++) { await page.mouse.wheel(dx, dy); await sleep(16); }
		for (const m of mods) await page.keyboard.up(m);
		await sleep(500);
	};
	const viewerOpen = () => page.locator('#viewer:not([hidden])').count().then((n) => n > 0);
	const sheetOpen = () => page.locator('#sheet:not([hidden])').count().then((n) => n > 0);
	const openFile = async () => { await page.locator('#log .prose a[data-fp]').first().click(); await waitFor(() => page.locator('#viewer .view-body').innerText().then((t) => t.includes('v300'))); await sleep(250); };
	const body = () => page.locator('#viewer .view-body').boundingBox();
	const bodyTop = () => page.evaluate(() => document.querySelector('#viewer .view-body').scrollTop);
	const settings = async () => {
		if (kind === 'phone' && !(await page.locator('#app.drawer-open').count())) { await page.click('#menu'); await sleep(400); }
		await page.evaluate(() => document.getElementById('open-settings').click()); await page.waitForSelector('#sheet:not([hidden]) #app-settings', { state: 'attached' }); await sleep(400);
	};
	return { page, errs, touch, stroke, swipe, viewerOpen, sheetOpen, openFile, body, bodyTop, settings };
}

try {
	// ---------- phone ----------
	if (!WK) {
		const { page, errs, touch, stroke, viewerOpen, openFile, body, bodyTop } = await setup('phone');
		await page.evaluate(() => localStorage.setItem('viewer-split', '0'));
		await openFile();
		let b = await body(); const x = 200, mid = b.y + b.height * 0.4;
		check('phone: the viewer is open full screen and scrolls', (await viewerOpen()) && (await page.evaluate(() => { const v = document.querySelector('#viewer .view-body'); return v.scrollHeight > v.clientHeight + 300; })));
		await stroke([[x, mid], [x, mid + 220]]);
		check('phone: a pull down from the middle, content at the top, closes the viewer', !(await viewerOpen()));

		await openFile(); b = await body();
		await stroke([[x, b.y + b.height - 80], [x, b.y + 120]]);
		const s1 = await bodyTop();
		check('phone: a swipe up scrolls the file and keeps the viewer', (await viewerOpen()) && s1 > 100, `scrollTop ${s1}`);
		await stroke([[x, mid - 60], [x, mid]]);
		check('phone: scrolled, a short down stroke only scrolls', (await viewerOpen()) && (await bodyTop()) < s1 && (await bodyTop()) > 0, `${s1} -> ${await bodyTop()}`);
		const s2 = await bodyTop();
		await stroke([[x, b.y + 60], [x, Math.min(b.y + b.height - 10, b.y + 60 + s2 + 220)]], 12);
		check(`phone: one stroke scrolling ${s2}px back to the top and on down closes it`, !(await viewerOpen()));

		await openFile(); b = await body();
		await stroke([[60, mid], [330, mid + 10]]);
		check('phone: a swipe right still closes it', !(await viewerOpen()));
		// a file opened while the last one is still sliding out shows in place at once (swipeClose's reset)
		await openFile(); b = await body();
		await touch('touchStart', 200, mid); for (let i = 1; i <= 25; i++) { await touch('touchMove', 200, mid + i * 10); await sleep(12); } await touch('touchEnd');
		await sleep(40); await page.evaluate(() => document.querySelector('#log .prose a[data-fp]').click()); await sleep(350);
		check('phone: a file opened mid slide-out shows in place', (await viewerOpen()) && (await page.evaluate(() => { const v = document.getElementById('viewer'); return !v.style.translate && !v.style.opacity && getComputedStyle(v).opacity === '1'; })));
		await page.evaluate(() => document.querySelector('#viewer .vclose')?.click()); await sleep(300);

		await openFile();
		await stroke([[x, mid], [x, mid + 30]], 40);
		check('phone: a short slow pull springs back', (await viewerOpen()) && (await page.evaluate(() => document.getElementById('viewer').style.translate)) === '');

		// split shade: a pull down does not close it (its grip does)
		await page.locator('#viewer .vsplitbtn').click(); await sleep(400);
		const sh = await body();
		check('phone: split shade is on', await page.locator('#app.vsplit').count() === 1);
		await stroke([[x, sh.y + 40], [x, sh.y + 40 + Math.min(200, sh.height - 60)]]);
		check('phone: in the split shade a pull down does not close the viewer', await viewerOpen());
		await page.locator('#viewer .vsfull').click(); await sleep(300);
		await page.evaluate(() => document.querySelector('#viewer .vclose')?.click()); await sleep(300);

		// the files pane (file explorer)
		await page.locator('#menu').click().catch(() => {}); await page.evaluate(() => document.getElementById('files').click());
		check('phone: the files pane opens', Boolean(await waitFor(() => viewerOpen().then((o) => o && page.locator('#viewer .vfiles').count().then((n) => n > 0)))));
		await sleep(400); b = await body();
		await stroke([[x, b.y + b.height * 0.4], [x, b.y + b.height * 0.4 + 220]]);
		check('phone: a pull down from the middle closes the files pane', !(await viewerOpen()));
		check('phone: no page errors', errs.length === 0, errs.join('; '));
		await page.context().close();
	}

	// ---------- desktop, trackpad ----------
	{
		const { page, errs, swipe, viewerOpen, sheetOpen, openFile, body, settings } = await setup('desktop');
		await settings();
		let r = await page.locator('#sheet').boundingBox(); const cx = r.x + r.width / 2, cy = r.y + r.height * 0.5;
		check('desktop: the settings dialog scrolls', await page.evaluate(() => { const s = document.getElementById('sheet'); return s.scrollHeight > s.clientHeight + 300; }));
		await swipe(cx, cy, 0, -8, 24);
		check('desktop: a two-finger pull down from the top closes the dialog', !(await sheetOpen()));
		check('desktop: the dialog is back in place for next time', await page.evaluate(() => { const s = document.getElementById('sheet'); return !s.style.translate && !s.style.opacity; }));

		await settings();
		await page.evaluate(() => { document.getElementById('sheet').scrollTop = 160; });
		await swipe(cx, cy, 0, -8, 40); // 320 px up in one gesture: scrolls to the top and keeps going, no gap
		check('desktop: a scroll up that reaches the top (one gesture) keeps the dialog open', (await sheetOpen()) && (await page.evaluate(() => document.getElementById('sheet').scrollTop)) === 0);
		await swipe(cx, cy, 0, -100, 1);
		check('desktop: a mouse-wheel notch up at the top keeps it open', await sheetOpen());
		await swipe(cx, cy, 0, -8, 20, ['Control']);
		check('desktop: ⌃+wheel (a pinch) at the top keeps it open', await sheetOpen());
		await swipe(cx, cy, 0, -8, 4);
		check('desktop: a short pull springs back', (await sheetOpen()) && (await page.evaluate(() => document.getElementById('sheet').style.translate)) === '');
		// a mouse (design guide 2026-12-08, Ben: "gestures should also work in desktop"): a drag from the dialog's top strip closes it; lower
		// down a mouse drag is selecting text and leaves it open. The bottom toast goes on a mouse drag right, and the next toast can go too.
		const drag = async (x, y, dx, dy) => { await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 10; i++) { await page.mouse.move(x + dx * i / 10, y + dy * i / 10); await sleep(16); } await page.mouse.up(); await sleep(400); };
		r = await page.locator('#sheet').boundingBox();
		await drag(cx, r.y + r.height * 0.6, 0, 200);
		check('desktop: a mouse drag down in the dialog body keeps it open (selecting text)', (await sheetOpen()) && (await page.evaluate(() => document.getElementById('sheet').style.translate)) === '');
		// the top strip, but not on the title's text (a drag there selects it) nor on a button: the first empty spot from the right
		const spot = await page.evaluate(({ x, y, w }) => { for (let px = x + w - 70; px > x + 8; px -= 6) for (const py of [y + 8, y + 18, y + 30, y + 44]) { const t = document.elementFromPoint(px, py); if (t && !t.closest('button, a, input') && ![...t.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return { px, py }; } return null; }, { x: r.x, y: r.y, w: r.width });
		check('desktop: the dialog has an empty spot in its top strip', Boolean(spot));
		if (spot) await drag(spot.px, spot.py, 0, 220);
		check("desktop: a mouse drag down from the dialog's top closes it", !(await sheetOpen()));
		await page.keyboard.press('Escape'); await sleep(300); await settings(); r = await page.locator('#sheet').boundingBox();
		const title = await page.evaluate(() => { const h = document.querySelector('#sheet h2'); if (!h) return null; const b = h.getBoundingClientRect(); return { x: b.x + 6, y: b.y + b.height / 2 }; });
		if (title && title.y - r.y < 56) { await drag(title.x, title.y, 0, 220); check('desktop: a mouse drag starting on the title text keeps the dialog (selecting)', await sheetOpen()); }
		const toastShown = () => page.evaluate(() => !document.getElementById('toast').hidden);
		for (const n of [1, 2]) {
			await page.evaluate((n) => import('/js/core.js').then((m) => m.toast(`Toast ${n}`)), n); await sleep(100);
			const tb = await page.locator('#toast').boundingBox();
			await drag(tb.x + 10, tb.y + tb.height / 2, 260, 0);
			check(`desktop: toast ${n} goes on a mouse drag right`, !(await toastShown()));
		}
		{ // a new toast within a swipe's fly-off (its 320 ms end still pending) stays up
			await page.evaluate(() => import('/js/core.js').then((m) => m.toast('Toast quick')));
			const tb = await page.locator('#toast').boundingBox();
			await page.mouse.move(tb.x + 10, tb.y + tb.height / 2); await page.mouse.down();
			for (let i = 1; i <= 10; i++) { await page.mouse.move(tb.x + 10 + 26 * i, tb.y + tb.height / 2); await sleep(16); }
			await page.mouse.up(); await sleep(30);
			await page.evaluate(() => import('/js/core.js').then((m) => m.toast('Toast after'))); await sleep(500);
			check('desktop: a toast shown right after a swipe stays up', await toastShown());
		}
		await page.evaluate(() => import('/js/core.js').then((m) => m.toast('Toast 3'))); await sleep(100);
		check('desktop: a new toast shows in place after a swipe', (await toastShown()) && (await page.evaluate(() => { const t = document.getElementById('toast'); return !t.style.transform && !t.classList.contains('swiped'); })));
		await page.keyboard.press('Escape'); await sleep(300);

		// the files pane from the chat (audit #24, Ben 2026-12-08: "gestures should also work in desktop"): fingers moving left (deltaX > 0) over the chat
		const pane = () => page.locator('#viewer:not([hidden]) .vfiles').count().then((n) => n > 0);
		const lb = await page.locator('#log .prose').first().boundingBox(), px = lb.x + 40, py = lb.y + 6;
		await swipe(px, py, 0, 8, 20);
		check('desktop: a vertical two-finger scroll over the chat does not open the files pane', !(await pane()));
		await swipe(px, py, 10, 0, 20, ['Control']);
		check('desktop: a leftward swipe with ⌃ held (a pinch) does not open it', !(await pane()));
		await swipe(px, py, -10, 0, 20);
		check('desktop: a rightward swipe over the chat does not open it', !(await pane()));
		const cb = await page.locator('#log pre').first().boundingBox();
		check('desktop: the chat has a code block that scrolls sideways', await page.evaluate(() => { const p = document.querySelector('#log pre'); return p.scrollWidth > p.clientWidth + 50; }));
		await swipe(cb.x + 40, cb.y + cb.height / 2, 10, 0, 20);
		check('desktop: a leftward swipe over a wide code block (it scrolls itself) does not open it', !(await pane()));
		await page.evaluate(() => { const p = document.querySelector('#log pre'); p.scrollLeft = 0; }); await sleep(300);
		// reviewer's case: a block only ~80 px wider than its box reaches its end mid-gesture; the rest of the same gesture still must not open the pane
		await page.evaluate(() => { const p = document.querySelector('#log pre'); p.dataset.w = p.style.width; p.style.maxWidth = 'none'; p.style.width = (p.scrollWidth - 80) + 'px'; p.scrollLeft = 0; }); await sleep(200);
		await swipe(cb.x + 20, cb.y + cb.height / 2, 10, 0, 30);
		check('desktop: a swipe that scrolls a short wide block to its end and keeps going does not open it', !(await pane()), await page.evaluate(() => { const p = document.querySelector('#log pre'); return `overflow ${p.scrollWidth - p.clientWidth}, scrolled ${p.scrollLeft}`; }));
		await page.evaluate(() => { const p = document.querySelector('#log pre'); p.style.width = p.dataset.w; p.style.maxWidth = ''; p.scrollLeft = 0; }); await sleep(300);
		await swipe(px, py, 10, 0, 20);
		check('desktop: a two-finger swipe left over the chat opens the files pane', await pane());
		const pb = await body(); // closing is swipeClose's (js/swipe-away.js), on the pane itself
		await swipe(pb.x + pb.width / 2, pb.y + Math.min(pb.height / 2, 200), -10, 0, 20);
		check('desktop: with the pane open a two-finger swipe right on it closes it', !(await viewerOpen()));
		await swipe(px, py, 10, 0, 20);
		check('desktop: a swipe left again opens it, in one decision (one pane, not toggled shut)', await pane());
		await page.evaluate(() => document.querySelector('#viewer .vclose')?.click()); await sleep(300);

		await openFile(); let b = await body();
		await swipe(b.x + b.width / 2, b.y + b.height / 2, 0, -8, 24);
		check('desktop: a vertical pull at the top of the viewer pane keeps it open', await viewerOpen());
		await swipe(b.x + b.width / 2, b.y + b.height / 2, -10, 0, 20);
		check('desktop: a two-finger swipe right closes the viewer pane', !(await viewerOpen()));
		await openFile(); b = await body();
		await swipe(b.x + b.width / 2, b.y + b.height / 2, 10, 0, 20);
		check('desktop: a two-finger swipe left keeps the viewer pane', await viewerOpen());
		check('desktop: no page errors', errs.length === 0, errs.join('; '));
		await page.context().close();
	}

	// ---------- desktop with a touch screen ----------
	if (!WK) {
		const { page, errs, stroke, viewerOpen, sheetOpen, openFile, body, settings } = await setup('desktop', { hasTouch: true });
		await settings();
		const r = await page.locator('#sheet').boundingBox(); const cx = r.x + r.width / 2, cy = r.y + r.height * 0.4;
		await stroke([[cx, cy], [cx, cy + 220]]);
		check('touch screen: a drag down at the top closes the dialog', !(await sheetOpen()));
		await openFile(); const b = await body();
		await stroke([[b.x + 40, b.y + b.height / 2], [b.x + 340, b.y + b.height / 2 + 10]]);
		check('touch screen: a drag right closes the viewer pane', !(await viewerOpen()));
		check('touch screen: no page errors', errs.length === 0, errs.join('; '));
		await page.context().close();
	}
} finally { await browser.close(); }
summary();
