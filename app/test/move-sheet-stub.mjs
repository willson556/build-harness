// Stubbed-page check of the Move sheet with two profiles (Ben, 2026-12-16: "move dialogue should show 2 different fields -- profile and
// project"), no server: node test/move-sheet-stub.mjs. The profile chips sit above the project box in ONE sheet: the chat's own profile is
// on, ←→ switch it, ⇧Tab from the box reaches them, a click switches and returns to the box; the move carries the chosen profile, and
// typing in the box is kept while the profile changes.
import { launch, ctx, check, summary, sleep, waitFor } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', context: null, title: 'Smoke chat', since: null, activity: null, account: 'personal' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Smoke chat', firstPrompt: 'x', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const PROJECTS = [{ name: 'smoke', path: '/tmp/smoke', hint: '' }, { name: 'other', path: '/tmp/other', hint: '' }];

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const context = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await context.newPage();
		const stub = await installStub(page, {
			api: {
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'GET /api/sessions': { sessions: [row] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'GET /api/projects': { projects: PROJECTS, root: '/ws', nested: [] }, // asked with ?nested=1
				[`POST /api/sessions/${A}/move`]: { moved: true, cwd: '/tmp/other', account: 'work', project: 'other' },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }] },
		});
		const moves = () => stub.calls.filter((c) => c.method === 'POST' && /\/move$/.test(c.path)).map((c) => c.body);
		const key = async (k) => { await page.keyboard.press(k); await sleep(120); };
		const on = () => page.locator('#sheet .mv-chips .btn-chip.on').innerText().catch(() => '');
		const open = async () => { await page.keyboard.press('Control+m'); await sleep(200); await page.locator('#sheet .btn', { hasText: 'Move' }).click(); await waitFor(() => page.locator('#sheet .mv-chips').count().then((n) => n === 1), { timeout: 3000 }); await sleep(250); };
		await page.goto(stub.url(`#/s/${A}`)); await sleep(1200);
		await open();
		const labels = await page.locator('#sheet .mv-label').allInnerTexts();
		check(`${kind}: one sheet with a Profile field and a Project field`, labels.map((t) => t.toLowerCase()).join(',') === 'profile,project' && (await page.locator('#sheet .mv-chips .btn-chip').count()) === 2, JSON.stringify(labels));
		check(`${kind}: the chat's own profile is on and marked now; the project box has focus`, /^personal · now$/.test(await on()) && await page.evaluate(() => document.activeElement?.matches('#sheet input.kfilter')), await on());
		await page.keyboard.type('oth'); await sleep(150);
		await key('Shift+Tab');
		check(`${kind}: ⇧Tab from the project box reaches the profile chips`, await page.evaluate(() => Boolean(document.activeElement?.closest('.mv-chips'))));
		await key('ArrowRight');
		check(`${kind}: → switches the profile`, /^work$/.test(await on()), await on());
		await key('Enter');
		check(`${kind}: Enter on a chip returns to the project box with the typing kept`, await page.evaluate(() => document.activeElement?.matches('#sheet input.kfilter')) && (await page.locator('#sheet input.kfilter').inputValue()) === 'oth');
		await key('Enter'); await sleep(300);
		check(`${kind}: the move carries the chosen profile and project`, moves().at(-1) === JSON.stringify({ cwd: '/tmp/other', account: 'work' }), JSON.stringify(moves()));
		await sleep(300); if (await page.locator('#sheet:not([hidden])').count()) await key('Escape');
		await open();
		await page.locator('#sheet .mv-chips .btn-chip', { hasText: 'personal' }).click(); await sleep(150); // it is in work now (the first move)
		check(`${kind}: reopened after the move, the profile it moved to is the one marked now`, /^personal$/.test(await on()) && (await page.locator('#sheet .mv-chips .btn-chip', { hasText: 'work · now' }).count()) === 1, await on());
		await page.locator('#sheet .mv-chips .btn-chip', { hasText: 'work' }).click(); await sleep(150);
		check(`${kind}: a tap on a chip switches the profile${kind === 'desktop' ? ' and goes back to the project box' : ' (the phone keyboard stays down)'}`, /^work/.test(await on()) && (await page.evaluate(() => Boolean(document.activeElement?.matches('#sheet input.kfilter')))) === (kind === 'desktop'), await on());
		await page.locator('#sheet .mv-chips .btn-chip', { hasText: 'personal' }).click(); await sleep(150);
		await page.locator('#sheet .optc', { hasText: 'smoke' }).click(); await sleep(300);
		check(`${kind}: the same folder in another profile is a move, not "already there"`, moves().at(-1) === JSON.stringify({ cwd: '/tmp/smoke', account: 'personal' }), JSON.stringify(moves()));
		await context.close();
	}
} finally { await browser.close(); }
summary();
