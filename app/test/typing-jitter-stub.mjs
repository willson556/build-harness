// Stubbed-page check, no server: node test/typing-jitter-stub.mjs
// Typing must not move the transcript (David, 2026-12-17, Firefox on Windows: "the page jitters while I type", a long
// multi-line draft in a busy chat; the transcript above the box went up and down by tens of pixels between keystrokes while the box
// stayed put). Cause: grow() collapsed the box to one row to measure it, so for that forced layout the transcript got taller, and Firefox
// clamped its scroll position at the end (78 px short on every keystroke; the follow glided it back at the busy clock's next tick).
// Chromium keeps the position, so the visible jump cannot be seen here: this checks the cause instead. While a text box in the message
// box's footer measures itself (its first scrollHeight read after an input event), the transcript must have the height it had before
// that event, for the message box (busy and idle, desktop and phone) and a suggestion being edited. It also checks, on every frame after
// it is drawn, that the transcript stays at its end while typing. The real-Firefox version is test/firefox-typing-jitter.mjs.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-dddddddddddd';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'running', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Typing chat', account: 'personal' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Typing chat', firstPrompt: 'x', last: now, createdAt: now, state: 'running', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const EVENTS = `/api/sessions/${A}/events`;
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const para = (i) => `Paragraph ${i}: ${'a few words that wrap over more than one line on a phone, '.repeat(3)}end.`;
const history = [];
for (let i = 0; i < 10; i++) { history.push({ t: 'user', uuid: `u${i}`, seq: 2 * i + 1, text: `Question ${i}` }); history.push({ t: 'assistant', uuid: `a${i}`, seq: 2 * i + 2, blocks: [{ type: 'text', text: [para(1), para(2), para(3)].join('\n\n') }] }); }
const DRAFT = 'while those work, lets put together a quick plan for a review dashboard.\nwhere the buttons are located in the top right, add a new one.\nwe want to display items that: Need My Review,\nRejected, and Waiting for Others.';
const SUGG = { id: 's1', name: 'Sam', at: now - 60000, text: 'Could you also\nlist the open\nreview items\nby owner\nplease' };

// In the page: `spy(ta)` records, for the first scrollHeight read of `ta` after each input event (grow()'s measurement), how much
// taller the transcript is than it was when the event began. `__far` gets the transcript's distance from its end once per frame,
// after the frame is drawn (a setTimeout from requestAnimationFrame: a follow scheduled for the same frame has run by then).
const SETUP = () => {
	const l = document.getElementById('log'); let before = null;
	window.__leak = []; window.__far = [];
	addEventListener('input', () => { before = l.clientHeight; }, true);
	const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
	window.spy = (ta) => Object.defineProperty(ta, 'scrollHeight', { configurable: true, get() { if (before != null) { window.__leak.push(l.clientHeight - before); before = null; } return d.get.call(this); } });
	window.spy(document.getElementById('input'));
	const tick = () => { requestAnimationFrame(() => { setTimeout(() => { window.__far.push(Math.round(l.scrollHeight - l.clientHeight - l.scrollTop)); tick(); }, 0); }); }; tick();
};
const reset = (page) => page.evaluate(() => { document.getElementById('log').scrollTop = 1e6; window.__leak = []; window.__far = []; });
const read = (page) => page.evaluate(() => ({ leak: window.__leak.slice(), far: window.__far.slice() }));
const typeSlowly = async (page, text) => { for (const ch of text) { await page.keyboard.type(ch); await sleep(60); } };
const judge = (tag, r) => {
	const leaks = r.leak.filter((x) => x !== 0), worst = Math.max(0, ...r.far);
	check(`${tag}: while the box measures itself the transcript keeps its height`, r.leak.length >= 5 && !leaks.length, `${r.leak.length} measurements; changed by ${leaks.slice(0, 8).join(',') || 'none'} px`);
	check(`${tag}: the transcript stays at its end on every drawn frame`, r.far.length > 10 && worst <= 1, `worst ${worst} px from the end over ${r.far.length} frames`);
};

const browser = await launch();
try {
	for (const [kind, size] of [['desktop', { width: 1000, height: 560 }], ['phone', null]]) {
		const c = await ctx(browser, kind, { serviceWorkers: 'block', ...(size ? { viewport: size } : {}) });
		const page = await c.newPage();
		page.on('pageerror', (e) => check(`${kind}: no page error`, false, (e.stack || '').split('\n').slice(0, 3).join(' <- ')));
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				[`GET /api/sessions/${A}/suggestions`]: { items: [] },
				'/api/accounts': { accounts: ['personal'], default: 'personal' }, 'GET /api/prefs': { drafts: {} }, 'PUT /api/prefs': { at: now + 1000 },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EVENTS]: [HELLO, ...history, { t: 'caughtup' }] },
		});
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#log .user').count().then((n) => n >= 10));
		await page.waitForSelector('#input:not([disabled])');
		await sleep(500);
		await page.evaluate(SETUP);

		for (const state of ['busy', 'idle']) {
			if (state === 'idle') { await stub.push(EVENTS, { t: 'status', status: { ...status, state: 'idle' } }); await sleep(300); }
			await page.fill('#input', DRAFT); await page.dispatchEvent('#input', 'input'); await sleep(250);
			const h4 = await page.evaluate(() => document.getElementById('input').offsetHeight);
			await reset(page); await sleep(60);
			await page.focus('#input'); await page.keyboard.press('Control+End');
			await typeSlowly(page, ' test test test');
			await sleep(300);
			judge(`${kind}/${state}/message box`, await read(page));
			// the box itself still sizes to the text: four lines tall, one line again when emptied (composer-scroll-stub checks the rest)
			await page.fill('#input', 'x'); await page.dispatchEvent('#input', 'input'); await sleep(150);
			const h1 = await page.evaluate(() => document.getElementById('input').offsetHeight);
			check(`${kind}/${state}: the box is four lines tall for the draft and one line for one word`, h4 > h1 + 40 && h1 < 50, `${h4} px, then ${h1} px`);
			await page.fill('#input', ''); await page.dispatchEvent('#input', 'input'); await sleep(150);
		}

		// a suggestion being edited sits in the same footer (session.js paintSuggests): its editor grows the same way
		await stub.push(EVENTS, { t: 'suggest', items: [SUGG] });
		const card = page.locator('#suggests .sugg');
		await waitFor(() => card.count().then((n) => n > 0), { timeout: 4000 }).catch(() => {});
		if (!(await card.count())) check(`${kind}: the suggestion card shows`, false, 'no #suggests .sugg');
		else {
			await card.getByRole('button', { name: 'Edit', exact: true }).click(); await sleep(150);
			await page.evaluate(() => window.spy(document.querySelector('#suggests .sugg textarea')));
			await reset(page); await sleep(60);
			await page.focus('#suggests .sugg textarea'); await page.keyboard.press('Control+End');
			await typeSlowly(page, ' and by date');
			await sleep(300);
			judge(`${kind}/suggestion editor`, await read(page));
		}
		await c.close();
	}
} finally { await browser.close(); }
summary();
