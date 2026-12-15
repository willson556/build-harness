// Cursor return (js/focus.js, Ben 2026-12-02): on desktop the cursor comes back to #input after a sheet, confirm, toast button, a
// click on blank space or the window returning; the safety net catches focus that fell to <body>. Phone: never forced.
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', title: 'Focus chat' };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Focus chat', firstPrompt: 'Focus chat', last: Date.now(), createdAt: Date.now(), state: 'asleep', bg: 0, asks: [], queued: 0, unread: 0 };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const active = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
const isInput = async (page) => Boolean(await waitFor(async () => (await active(page)) === 'input', { timeout: 1500 }).catch(() => false));
const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, { api: { 'GET /api/sessions': { sessions: [row] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 } },
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }] } });
		await page.goto(stub.url()); await waitFor(() => page.locator('#sessions .srow').count().then((n) => n >= 1 && n), { timeout: 8000 });
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#title').innerText().then((t) => /Focus chat/.test(t)), { timeout: 8000 });
		await page.waitForTimeout(500);
		const blur = () => page.evaluate(() => { document.activeElement?.blur?.(); });
		if (kind === 'desktop') {
			 check('desktop: the box has the cursor after opening', await isInput(page));
			await blur(); check('desktop: focus fallen to body returns (safety net)', await isInput(page));
			// a sheet opened from a button, closed three ways
			for (const how of ['Escape', 'x', 'scrim']) {
				await page.evaluate(() => document.getElementById('new').click()); await page.waitForSelector('#sheet:not([hidden])');
				if (how === 'Escape') await page.keyboard.press('Escape'); else if (how === 'x') await page.click('#sheet .sheet-close'); else await page.evaluate(() => document.getElementById('sheet-scrim').click());
				await waitFor(() => page.evaluate(() => document.getElementById('sheet').hidden), { timeout: 3000 });
				check(`desktop: sheet closed by ${how} returns the cursor`, await isInput(page));
			}
			// askConfirm, both answers
			for (const btn of ['confirm-ok', 'confirm-cancel']) {
				await page.evaluate(() => import('/js/confirm.js').then((m) => { window.__p = m.askConfirm({ title: 'Sure?' }); }));
				await page.waitForSelector('#confirm');
				await page.click('#' + btn); await page.evaluate(() => window.__p);
				check(`desktop: confirm ${btn} returns the cursor`, await isInput(page));
			}
			// toast with a button
			await page.evaluate(() => import('/js/core.js').then((m) => m.toast('Done', { label: 'Undo', run() {} })));
			await page.click('#toast button'); check('desktop: toast Undo returns the cursor', await isInput(page));
			// click on blank transcript space
			await blur(); await page.evaluate(() => document.getElementById('input').blur());
			await page.mouse.click(700, 400); check('desktop: click on empty transcript keeps the cursor in the box', await isInput(page));
			// not over another text field
			await page.evaluate(() => { const i = document.createElement('input'); i.id = 'other'; document.body.append(i); i.focus(); });
			await page.waitForTimeout(400); check('desktop: another text field keeps its focus', (await active(page)) === 'other');
			await page.evaluate(() => document.getElementById('other').remove());
			// window regaining focus
			await blur(); await page.evaluate(() => window.dispatchEvent(new Event('focus'))); check('desktop: window focus returns the cursor', await isInput(page));
			// not while a sheet is open
			await page.evaluate(() => document.getElementById('new').click()); await page.waitForSelector('#sheet:not([hidden])');
			await page.waitForTimeout(400); check('desktop: nothing is stolen while a sheet is open', (await active(page)) !== 'input');
			await page.keyboard.press('Escape');
		} else {
			await blur(); await page.waitForTimeout(1800);
			check('phone: focus is NOT forced into the box', (await active(page)) !== 'input');
			await page.evaluate(() => document.getElementById('new').click()); await page.waitForSelector('#sheet:not([hidden])');
			await page.click('#sheet .sheet-close'); await page.waitForTimeout(300);
			check('phone: closing a sheet does not raise the keyboard', (await active(page)) !== 'input');
		}
		// the New sheet's lists come back empty from the stub: its own undefined reads are not ours
		check(`${kind}: no console or page errors`, !stub.errors.filter((m) => !/reading '(find|map|filter)'/.test(m)).length, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
await browser.close();
summary();
