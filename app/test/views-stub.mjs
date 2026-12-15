// Stubbed-page check of the page's side views, no server: node test/views-stub.mjs
// #/board paints its cards and answers keys, a card opens its sheet; #/jobs paints a job; #/term and #/viz put their frame in
// the page and the sidebar's view buttons and Esc/back move between them; ⌃B and ⌃` toggle; no console or page errors anywhere.
// Written on the single-file app.js and kept as the characterisation test while its views move into public/js/.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Smoke chat', since: null, activity: null };
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const now = Date.now();
const card = (id, col, extra = {}) => ({ id, col, title: `card ${id}`, text: `card ${id}`, state: col === 'inbox' ? 'note' : 'x', source: 'thought', account: 'personal', updated: now - Number(id.slice(1)) * 1000, ...extra });
const BOARD = { now, mode: 'ask', accounts: ['personal'], cards: [card('i1', 'inbox'), card('i2', 'inbox'), card('n1', 'need', { ask: { type: 'ok', q: 'Go?', opts: ['Go ahead', 'Not now'] } }), card('r1', 'review', { session: A, result: 'Finished.' })] };
const JOB = { name: 'nightly', type: 'cmd', status: 'ok', enabled: true, paused: false, manual: false, schedule: ['daily 03:00'], next: now + 3600e3, history: [], fails: 0, description: 'a stub job', last: null, account: 'personal' };
const JOBS = { jobs: [JOB], week: {} };

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Smoke chat', now)] },
				[`/api/sessions/${A}`]: { status },
				[`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'GET /api/board': BOARD, 'GET /api/jobs': JOBS, 'GET /api/term': { terms: [] }, 'GET /api/viz': { agents: [], chats: [], now },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }] },
		});
		const shown = (id) => page.evaluate((i) => !document.getElementById(i).hidden, id);
		const hash = () => page.evaluate(() => location.hash);
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((n) => n >= 1));
		// board
		await page.goto(stub.url('#/board'));
		check(`${kind}: #/board shows the board`, Boolean(await waitFor(() => shown('board'))));
		const cards = await waitFor(() => page.locator('#bd-cols .bd-card').count().then((n) => n > 0 && n), { timeout: 6000 });
		check(`${kind}: the board paints cards`, Boolean(cards), `cards ${cards}`);
		check(`${kind}: the Needs you count shows on the sidebar button`, Boolean(await waitFor(() => page.locator('#board-n').textContent().then((t) => t.trim() === '1'))));
		if (kind === 'desktop') {
			check('desktop: all five columns are drawn', (await page.locator('#bd-cols .bd-col').count()) === 5);
			await sleep(300); await page.locator('#bd-input').focus(); await page.keyboard.press('ArrowDown'); await sleep(120);
			check('desktop: ArrowDown from the thought box focuses the first card', await page.evaluate(() => document.activeElement?.classList.contains('bd-card')));
			await page.keyboard.press('ArrowDown'); await sleep(60);
			check('desktop: ArrowDown walks down a column', await page.evaluate(() => document.activeElement?.dataset.id) === 'i2');
			await page.keyboard.press('ArrowRight'); await sleep(60);
			check('desktop: ArrowRight moves to the next column with cards', await page.evaluate(() => document.activeElement?.dataset.id) === 'n1');
			await page.keyboard.press('Enter'); await sleep(150);
			check('desktop: Enter opens the card sheet', Boolean(await page.locator('#sheet:not([hidden]) h2').innerText().catch(() => '')) && /card n1/.test(await page.locator('#sheet h2').innerText()));
			await page.keyboard.press('Escape'); await sleep(150);
		} else {
			check('phone: the columns are tabs', (await page.locator('#bd-tabs button').count()) === 5);
			await page.locator('#bd-tabs button').nth(2).click(); await sleep(100);
			check('phone: a tab shows its column', (await page.locator('#bd-cols .bd-col.cur .bd-card').count()) === 1);
		}
		await page.locator('#bd-input').fill('a quick thought'); await sleep(50);
		check(`${kind}: typing in the thought box enables send`, await page.locator('#bd-capture .send').isEnabled());
		await page.locator('#bd-input').fill('');
		// ⌃B leaves the board for the chat it came from
		await page.locator('#bd-input').focus(); await page.keyboard.press('Control+b'); await sleep(200);
		check(`${kind}: ⌃B on the board leaves it`, !(await shown('board')));
		await page.keyboard.press('Control+b'); await sleep(200);
		check(`${kind}: ⌃B opens the board again`, await shown('board') && (await hash()) === '#/board');
		// jobs
		await page.goto(stub.url('#/jobs'));
		check(`${kind}: #/jobs shows the jobs and hides the board`, Boolean(await waitFor(() => shown('jobs'))) && !(await shown('board')));
		check(`${kind}: the job card is painted`, Boolean(await waitFor(() => page.locator('#jobs .jb-card').count().then((n) => n === 1))));
		// terminal
		await page.goto(stub.url('#/term'));
		check(`${kind}: #/term shows the terminal view with its frame`, Boolean(await waitFor(() => shown('termview'))) && Boolean(await waitFor(() => page.locator('#termview iframe[src^="/terminal/"]').count())) && !(await shown('jobs')));
		await page.goto(stub.url('#/viz'));
		check(`${kind}: #/viz shows the visualizer view with its frame`, Boolean(await waitFor(() => shown('vizview'))) && Boolean(await waitFor(() => page.locator('#vizview iframe[src^="/viz/"]').count())) && !(await shown('termview')));
		// back to the chat
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#chat').isVisible());
		check(`${kind}: the chat comes back and the views are hidden`, !(await shown('vizview')) && !(await shown('termview')) && !(await shown('board')) && !(await shown('jobs')));
		if (kind === 'desktop') {
			await page.keyboard.press('Control+`'); await sleep(250);
			check('desktop: ⌃` opens the terminal', (await hash()) === '#/term' && await shown('termview'));
			await page.evaluate(() => document.activeElement?.blur()); // the terminal frame takes the keys itself once it has focus
			await page.keyboard.press('Control+`'); await sleep(250);
			check('desktop: ⌃` leaves it again', !(await shown('termview')));
			await page.evaluate(() => document.activeElement?.blur());
			await page.keyboard.press('Control+Shift+`'); await sleep(300);
			check('desktop: ⌃⇧` from a chat opens the terminal view (a new tab in that chat\'s folder)', (await hash()) === '#/term' && await shown('termview'));
			await page.goto(stub.url(`#/s/${A}`)); await sleep(300);
			await page.locator('#open-viz').click(); await sleep(250);
			check('desktop: the Agents button opens #/viz', (await hash()) === '#/viz');
			await page.locator('#open-viz').click(); await sleep(250);
			check('desktop: a second press goes back', (await hash()) !== '#/viz');
			// the Agents button's hover pop-up with the chat shade slider
			await page.mouse.move(5, 5); await sleep(100); await page.locator('#open-viz').hover(); await sleep(700);
			check('desktop: hovering the Agents button shows the chat-shade pop-up', (await page.locator('.vizpop input[type=range]').count()) === 1);
			await page.keyboard.press('Escape'); await sleep(100);
			check('desktop: Esc closes the pop-up', (await page.locator('.vizpop').count()) === 0);
		}
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
await browser.close();
summary();
