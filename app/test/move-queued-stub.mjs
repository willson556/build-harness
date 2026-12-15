// Stubbed-page check of a queued move (Ben, 2026-12-02: "Move when idle should also queue for all other move chat ops"), no server:
// node test/move-queued-stub.mjs. A row with a planned move says "→ project after this turn" on its tag line (and "(work)" for an account
// change), its menu offers Cancel move, the settings sheet shows the plan with Cancel move, and picking a folder for a busy chat toasts
// "Moves to … after this turn" with Undo (a cancel) instead of an error; an idle chat's move toasts "Moved to …" with Undo (move back).
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', C = '33333333-4444-4555-8666-cccccccccccc', D = '44444444-5555-4666-8777-dddddddddddd';
const now = Date.now();
const MODELS = [{ value: 'default', name: 'Default', efforts: ['low', 'medium', 'high'] }];
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'running', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', context: null, title: 'Busy chat', since: null, activity: null, account: 'personal', pendingMove: { project: 'other', cwd: '/tmp/other', account: 'personal' } };
const row = (id, title, last, o = {}) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '', ...o });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: MODELS };
const PROJECTS = [{ name: 'smoke', path: '/tmp/smoke', hint: '' }, { name: 'other', path: '/tmp/other', hint: '' }];
const browser = await launch();
try {
	const context = await ctx(browser, 'desktop', { serviceWorkers: 'block' });
	const page = await context.newPage();
	let reply = { cwd: '/tmp/other', account: 'personal', project: 'other', moved: false, pending: true };
	const stub = await installStub(page, {
		api: {
			'GET /api/sessions': { sessions: [row(A, 'Busy chat', now, { state: 'running', pendingMove: status.pendingMove }), row(C, 'Account chat', now - 1e3, { pendingMove: { project: 'other', cwd: '/tmp/other', account: 'work' } }), row(D, 'Plain chat', now - 2e3)] },
			[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
			'GET /api/share': { enabled: true, links: [] }, 'GET /api/prompts': { segments: [{ id: 's1', name: 'Seg one', text: 'text' }], kinds: [{ id: 'chat', name: 'Normal chats', segments: ['s1'] }] }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
			'GET /api/projects': { projects: PROJECTS, root: '/ws' },
			[`POST /api/sessions/${A}/move`]: () => reply,
		},
		streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO] },
	});
	const calls = (from) => stub.calls.slice(from).filter((c) => c.method === 'POST' && /\/move$/.test(c.path)).map((c) => c.body);
	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#sessions .srow').count().then((c) => c >= 3));
	const rowOf = (t) => page.locator('#sessions .srow', { hasText: t });
	check('the row with a planned move says where, on its tag line', /→ other after this turn/.test(await rowOf('Busy chat').locator('.l3').innerText()), await rowOf('Busy chat').locator('.l3').innerText());
	check('an account change says which account', /→ other \(work\) after this turn/.test(await rowOf('Account chat').locator('.l3').innerText()));
	check('a plain row says nothing', !/after this turn/.test(await rowOf('Plain chat').locator('.l3').innerText()));
	await rowOf('Plain chat').dispatchEvent('contextmenu'); await sleep(250);
	check('no Cancel move without a plan', !/Cancel move/.test(await page.locator('#sheet').innerText()));
	await page.keyboard.press('Escape'); await sleep(250);
	await rowOf('Busy chat').dispatchEvent('contextmenu'); await sleep(250);
	check('the row menu offers Cancel move', /Cancel move/.test(await page.locator('#sheet').innerText()));
	let m = stub.calls.length;
	await page.locator('#sheet .optc', { hasText: 'Cancel move' }).click(); await sleep(300);
	check('Cancel move posts a cancel', JSON.stringify(calls(m)) === JSON.stringify(['{"cancel":true}']), JSON.stringify(calls(m)));
	// the settings sheet: the plan and its button, then a new pick on a busy chat
	await waitFor(() => page.locator('#log .user, #log .assistant, #title').count().then((c) => c >= 1)); await sleep(300);
	await page.keyboard.press('Control+m'); await sleep(400);
	check('the settings sheet shows the plan with a Cancel move button', /→ other after this turn/.test(await page.locator('#sheet').innerText()) && (await page.locator('#sheet .btn', { hasText: 'Cancel move' }).count()) === 1);
	await page.locator('#sheet .btn', { hasText: 'Move' }).first().click(); await sleep(400);
	await page.locator('#sheet .optc', { hasText: 'other' }).first().click(); await sleep(400);
	const t = await page.locator('#toast').innerText();
	check('a busy chat toasts the plan with Undo, no error', /Moves to other after this turn/.test(t) && /Undo/.test(t), t);
	m = stub.calls.length; await page.locator('#toast button').click(); await sleep(300);
	check('Undo cancels the plan', JSON.stringify(calls(m)) === JSON.stringify(['{"cancel":true}']), JSON.stringify(calls(m)));
	// an idle chat moves at once: "Moved to", Undo moves back
	reply = { cwd: '/tmp/other', account: 'personal', project: 'other', moved: true };
	await page.keyboard.press('Control+m'); await sleep(400);
	await page.locator('#sheet .btn', { hasText: 'Move' }).first().click(); await sleep(400);
	await page.locator('#sheet .optc', { hasText: 'other' }).first().click(); await sleep(400);
	const t2 = await page.locator('#toast').innerText();
	check('an idle chat toasts "Moved to" with Undo', /Moved to other/.test(t2) && /Undo/.test(t2), t2);
	m = stub.calls.length; await page.locator('#toast button').click(); await sleep(300);
	check('Undo moves it back to where it was', JSON.stringify(calls(m)) === JSON.stringify(['{"cwd":"/tmp/smoke","account":"personal"}']), JSON.stringify(calls(m)));
	check('no console or page errors', stub.errors.length === 0, stub.errors.join(' | '));
	await context.close();
} finally { await browser.close(); }
summary();
