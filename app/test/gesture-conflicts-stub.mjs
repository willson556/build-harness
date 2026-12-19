// Stubbed-page check that the phone's sidebar swipe leaves other gestures alone (Ben, 2026-12-07, task board: "the edge swipe that opens
// the sidebar fires when I tap or swipe away a notification toast, or drag the floating or moved Desktop window ... The sidebar edge swipe
// should only respond to a swipe that starts at the screen edge and isn't on a notification, a desktop window, a sheet, or an interactive
// control"). Real touch input on a phone (CDP Input.dispatchTouchEvent): node test/gesture-conflicts-stub.mjs
//   - an edge swipe and a rightward swipe on the transcript still open the sidebar, and a leftward one on it closes it;
//   - swiping a toast right (from the middle and from inside the edge strip) removes it and leaves the sidebar shut; a leftward one on a
//     toast over the open sidebar leaves it open; the bottom toast swiped left over the open sidebar or right with it shut goes and leaves
//     the sidebar as it was (2026-12-18); a tap on the next toast right after a swipe still opens its chat (the swipe claims its
//     touch moves, so the browser has no scroll momentum to stop with that tap);
//   - dragging the floating desktop window's bar right moves the window and leaves the sidebar shut; dragging it left opens no files pane;
//     its resize grip and the docked desktop's grip, dragged sideways, open nothing either;
//   - a swipe right on the message box (keyboard up) leaves the sidebar shut;
//   - a pinch (first finger moving right) and a pinch on a table (whose handler stops its touches from bubbling) never pull the sidebar
//     out, not even with the finger left on the glass afterwards;
//   - an edge swipe over the open file viewer closes the viewer (its own swipe right) and leaves the sidebar shut.
// Desktop width with the sidebar hidden: a two-finger trackpad swipe right over a toast removes it and over the floating desktop's bar does
// nothing, the sidebar staying hidden both times; over the transcript it still brings the sidebar back.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaacc', B = '22222222-3333-4444-8555-bbbbbbbbbbcc';
const CWD = '/tmp/gcstub', now = Date.now();
const status = { id: A, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Gesture chat', account: 'personal', pins: [] };
const row = (id, title) => ({ id, cwd: CWD, account: 'personal', project: 'gcstub', title, firstPrompt: title, last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'gcstub', models: [] };
const NOTICE = { t: 'notice', items: [{ sid: B, kind: 'ask', title: 'Other chat', body: 'Needs you: Red or blue?', url: `/#/s/${B}` }] };
const TABLE = '| a | b | c |\n|---|---|---|\n' + Array.from({ length: 8 }, (_, i) => `| row ${i} | ${i * 2} | ${i * 3} |`).join('\n');
const SRC = Array.from({ length: 60 }, (_, i) => `const v${i + 1} = ${i + 1};`).join('\n') + '\n';

const browser = await launch();
const errs = [];
async function open(kind) {
	const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
	page.on('pageerror', (e) => errs.push(`${kind}: ${e.message}`));
	const stub = await installStub(page, {
		api: {
			'GET /api/sessions': (r) => (/scope=archive/.test(r.url) ? { sessions: [] } : { sessions: [row(A, 'Gesture chat'), row(B, 'Other chat')] }),
			[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
			[`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
			[`/api/sessions/${B}`]: { status: { ...status, id: B, title: 'Other chat' } }, [`/api/sessions/${B}/older`]: { events: [], older: 0 },
			'/api/file': () => ({ path: `${CWD}/long.mjs`, name: 'long.mjs', size: SRC.length, kind: 'text', lang: 'javascript', text: SRC, line: 0, end: 0, mtime: 1 }),
			'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
			'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
			'GET /api/push/state': { devices: [], settings: { level: 'asks' } }, 'GET /api/projects': { projects: [{ name: 'gcstub', path: CWD }] },
		},
		streams: {
			'/api/feed': [{ t: 'version', version: 'test' }],
			[`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', text: 'show me' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: `It is in [long.mjs](long.mjs).\n\n${TABLE}\n\nSome words after the table.` }] }, { t: 'caughtup' }],
			[`/api/sessions/${B}/events`]: [{ ...HELLO, status: { ...status, id: B } }, { t: 'caughtup' }],
		},
	});
	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 1));
	await sleep(400);
	return { page, stub };
}
const NOTE = (page) => page.locator(`#notices .notice[data-sid="${B}"]`);
const showNote = async (page, stub) => { const card = NOTE(page); await card.evaluateAll((els) => els.forEach((e) => e.remove())); stub.push('/api/feed', NOTICE); await waitFor(() => card.count().then((n) => n === 1), { timeout: 3000 }); await sleep(250); return card.boundingBox(); };
try {
	const { page, stub } = await open('phone');
	const cdp = await page.context().newCDPSession(page);
	// touch points by id: [[x, y], ...]; an empty list lifts every finger
	const pts = (p) => p.map(([x, y], id) => ({ x, y, id }));
	const send = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : pts(p) });
	const stroke = async (x0, y0, x1, y1, n = 14) => { await send('touchStart', [[x0, y0]]); for (let i = 1; i <= n; i++) { await send('touchMove', [[x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]]); await sleep(16); } await sleep(40); await send('touchEnd', []); await sleep(450); };
	const drawer = () => page.evaluate(() => document.getElementById('app').classList.contains('drawer-open'));
	const shut = async () => { await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await sleep(300); };
	const viewerOpen = () => page.locator('#viewer:not([hidden])').count().then((n) => n > 0);

	// the sidebar's own swipes still work
	await stroke(6, 500, 300, 500);
	check('an edge swipe opens the sidebar', await drawer());
	await stroke(330, 500, 30, 500);
	check('a swipe left on the open sidebar closes it', !(await drawer()));
	await stroke(120, 500, 360, 500);
	check('a rightward swipe on the transcript opens the sidebar', await drawer());
	await shut();

	// toasts
	const card = NOTE(page), show = () => showNote(page, stub);
	let b = await show();
	await stroke(b.x + 60, b.y + b.height / 2, b.x + 60 + 260, b.y + b.height / 2);
	check('a toast swiped right goes', (await card.count()) === 0);
	check('a toast swiped right leaves the sidebar shut', !(await drawer()));
	b = await show();
	check('the toast reaches into the edge strip (so that case is tested)', b.x < 28, `left ${Math.round(b.x)}`);
	await stroke(Math.max(b.x + 4, 14), b.y + b.height / 2, 330, b.y + b.height / 2);
	check('a toast swiped right from the edge strip goes', (await card.count()) === 0);
	check('a toast swiped right from the edge strip leaves the sidebar shut', !(await drawer()));
	b = await show();
	await send('touchStart', [[b.x + 60, b.y + b.height / 2]]); await send('touchEnd', []); await sleep(400);
	check('a tap on the next toast right after a swipe still opens its chat', page.url().endsWith(`#/s/${B}`), page.url());
	await page.goto(stub.url(`#/s/${A}`)); await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 1)); await sleep(300);
	await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(300);
	b = await show();
	await stroke(b.x + b.width - 30, b.y + b.height / 2, b.x + b.width - 200, b.y + b.height / 2);
	check('a leftward drag on a toast over the open sidebar leaves it open', await drawer());
	await card.evaluateAll((els) => els.forEach((e) => e.remove())); await shut();
	// the bottom toast (js/core.js toast(), #toast; 2026-12-18): swiped left over the open sidebar it goes and the sidebar stays open; swiped
	// right with the sidebar shut it goes and the sidebar stays shut (#toast is in OWN_SWIPE)
	const btoast = page.locator('#toast'), bshow = async () => { await page.evaluate(async () => (await import('/js/core.js')).toast('A bottom toast to swipe away')); await sleep(250); return btoast.boundingBox(); };
	await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(300);
	b = await bshow();
	await stroke(b.x + b.width - 20, b.y + b.height / 2, b.x + b.width - 220, b.y + b.height / 2);
	check('the bottom toast swiped left goes', await waitFor(() => btoast.evaluate((el) => el.hidden), { timeout: 1500 }));
	check('...and leaves the open sidebar open', await drawer());
	await shut(); b = await bshow();
	await stroke(b.x + 20, b.y + b.height / 2, b.x + 240, b.y + b.height / 2);
	check('the bottom toast swiped right goes', await waitFor(() => btoast.evaluate((el) => el.hidden), { timeout: 1500 }));
	check('...and leaves the sidebar shut', !(await drawer()));

	// the desktop window: floating (its bar drags it) and docked (its grip resizes)
	await page.evaluate(() => { const d = document.getElementById('deskdock'); d.hidden = false; d.classList.add('pip'); Object.assign(d.style, { left: '12px', top: '120px', width: '200px', height: '150px' }); });
	await sleep(200);
	const bar = await page.locator('#pipbar .pipdots').boundingBox(); // the handle itself (its inner end is the resize grip)
	const left0 = await page.evaluate(() => document.getElementById('deskdock').getBoundingClientRect().left);
	await stroke(bar.x + bar.width / 2, bar.y + bar.height / 2, bar.x + bar.width / 2 + 160, bar.y + bar.height / 2 + 20);
	const left1 = await page.evaluate(() => document.getElementById('deskdock').getBoundingClientRect().left);
	check('dragging the floating desktop right moves it', left1 > left0 + 40, `${Math.round(left0)} -> ${Math.round(left1)}`);
	check('dragging the floating desktop right leaves the sidebar shut', !(await drawer()));
	const bar2 = await page.locator('#pipbar .pipdots').boundingBox();
	await stroke(bar2.x + bar2.width / 2, bar2.y + bar2.height / 2, bar2.x + bar2.width / 2 - 200, bar2.y + bar2.height / 2);
	check('dragging the floating desktop left opens no files pane', !(await viewerOpen()));
	check('dragging the floating desktop left leaves the sidebar shut', !(await drawer()));
	await page.evaluate(() => Object.assign(document.getElementById('deskdock').style, { left: '12px', top: '120px', width: '200px' })); await sleep(300);
	const sz = await page.locator('#pipsize').boundingBox();
	await stroke(sz.x + sz.width / 2, sz.y + sz.height / 2, sz.x + 200, sz.y + sz.height / 2);
	check('dragging the floating desktop\'s resize grip right leaves the sidebar shut', !(await drawer()));
	await page.evaluate(() => { const d = document.getElementById('deskdock'); d.classList.remove('pip'); d.removeAttribute('style'); });
	await sleep(200);
	const grip = await page.locator('#dockgrip').boundingBox();
	if (grip?.width) {
		await stroke(grip.x + 20, grip.y + grip.height / 2, grip.x + 260, grip.y + grip.height / 2);
		check('a sideways drag on the docked desktop\'s grip leaves the sidebar shut', !(await drawer()));
		await stroke(grip.x + 300, grip.y + grip.height / 2, grip.x + 40, grip.y + grip.height / 2);
		check('a leftward drag on the docked desktop\'s grip opens no files pane', !(await viewerOpen()));
	} else check('the docked desktop shows its grip', false);
	await page.evaluate(() => { document.getElementById('deskdock').hidden = true; }); await sleep(200);

	// the message box, with the keyboard up
	await page.evaluate(() => document.getElementById('input').focus()); await sleep(200);
	const inp = await page.locator('#input').boundingBox();
	await stroke(inp.x + 10, inp.y + inp.height / 2, inp.x + 250, inp.y + inp.height / 2);
	check('a swipe right on the message box leaves the sidebar shut', !(await drawer()));
	await page.evaluate(() => document.activeElement?.blur()); await sleep(300);

	// a pinch: two fingers, the first moving right; then the second lifts and the first carries on
	const pinch = async (x, y) => {
		await send('touchStart', [[x, y]]); await sleep(30);
		await send('touchStart', [[x, y], [x + 40, y + 60]]);
		for (let i = 1; i <= 10; i++) { await send('touchMove', [[x + i * 12, y], [x + 40 + i * 4, y + 60 + i * 6]]); await sleep(16); }
		await send('touchMove', [[x + 120, y]]); // the second finger lifts
		for (let i = 1; i <= 10; i++) { await send('touchMove', [[x + 120 + i * 12, y]]); await sleep(16); }
		await send('touchEnd', []); await sleep(450);
	};
	await pinch(60, 520);
	check('a pinch on the transcript never pulls the sidebar out', !(await drawer()));
	const tbl = await page.locator('#log .prose table').first().boundingBox();
	if (tbl) { await pinch(tbl.x + 20, tbl.y + 20); check('a pinch on a table (its touches stop bubbling) never pulls the sidebar out', !(await drawer())); }
	else check('the reply shows its table', false);
	await shut();

	// the file viewer: an edge swipe over it is the viewer's (swipe right closes it), not the sidebar's
	await page.locator('#log .prose a[data-fp]').first().click();
	await waitFor(viewerOpen); await sleep(400);
	await stroke(6, 500, 300, 500);
	check('an edge swipe over the open viewer leaves the sidebar shut', !(await drawer()));
	check('an edge swipe over the open viewer closes the viewer', !(await viewerOpen()));

	await page.context().close();

	// desktop width, sidebar hidden: a two-finger trackpad swipe right (wheel deltaX < 0) over a toast or the desktop window is theirs
	{
		const { page, stub } = await open('desktop');
		const hidden = () => page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'));
		const swipe = async (x, y) => { await page.mouse.move(x, y); for (let i = 0; i < 12; i++) { await page.mouse.wheel(-30, 0); await sleep(16); } await sleep(700); };
		const hide = async () => { if (!(await hidden())) await page.keyboard.press('Control+BracketLeft'); await sleep(400); return hidden(); };
		check('desktop: the sidebar hides (⌃[)', await hide());
		const nb = await showNote(page, stub);
		await swipe(nb.x + nb.width / 2, nb.y + nb.height / 2);
		check('desktop: a trackpad swipe right over a toast removes it', (await NOTE(page).count()) === 0);
		check('desktop: ...and leaves the sidebar hidden', await hidden());
		await page.evaluate(() => { const d = document.getElementById('deskdock'); d.hidden = false; d.classList.add('pip'); Object.assign(d.style, { left: '200px', top: '120px', width: '360px', height: '250px' }); });
		await sleep(250);
		const pb = await page.locator('#pipbar .pipdots').boundingBox();
		await swipe(pb.x + pb.width / 2, pb.y + pb.height / 2);
		check('desktop: a trackpad swipe right over the floating desktop\'s bar leaves the sidebar hidden', await hidden());
		await page.evaluate(() => { document.getElementById('deskdock').hidden = true; }); await sleep(250);
		const lb = await page.locator('#log').boundingBox();
		await swipe(lb.x + lb.width / 2, lb.y + lb.height / 2);
		check('desktop: a trackpad swipe right over the transcript still brings the sidebar back', !(await hidden()));
		await page.context().close();
	}

	check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
} finally { await browser.close(); }
summary();
