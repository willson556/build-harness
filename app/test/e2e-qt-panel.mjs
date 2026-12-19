// The Mac app's Quick thought panel, page side (js/qt-panel.js, app.css html.qt-panel; apps/macos QuickThought.swift), on a THROWAWAY
// instance this script starts itself: /?pop=1&panel=thought shows only the Quick thought sheet, window.buildQtPanel.show opens or refocuses
// it, a route that would leave the sheet is handed to the app (webkit.messageHandlers.build, here a recorder) and the page stays at #/,
// the app is told when the sheet is closed ('idle') and when it opens ('open-sheet'); an ordinary page has none of it. Nothing is sent.
//   node app/test/e2e-qt-panel.mjs   (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';

const HERE = import.meta.dirname;
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-qptest-'));
const P = path.join(F, 'p'); await fs.mkdir(P, { recursive: true });
const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', `ACCOUNTS=personal:${P}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const errs = [];
const browser = await launch();
try {
	const page = await (await ctx(browser, 'desktop')).newPage();
	page.on('pageerror', (e) => errs.push(e.message));
	await page.addInitScript(() => { window.__posts = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__posts.push(m) } } }; });
	await page.goto(BASE + '/?pop=1&panel=thought#/');
	await waitFor(() => page.evaluate(() => Boolean(window.buildQtPanel)), { timeout: 15000 });
	const posts = () => page.evaluate(() => window.__posts.filter((m) => m.t === 'panel'));
	const sheetOpen = () => page.evaluate(() => !document.getElementById('sheet').hidden && Boolean(document.querySelector('#sheet .thoughtsheet.qf')));
	check('panel: html.qt-panel is set, the app behind is not drawn, the page is transparent', await page.evaluate(() => {
		const c = (e) => getComputedStyle(e);
		return document.documentElement.classList.contains('qt-panel') && c(document.getElementById('app')).visibility === 'hidden' && c(document.body).backgroundColor === 'rgba(0, 0, 0, 0)';
	}));
	await page.evaluate(() => window.buildQtPanel.show('hello there'));
	check('show(): opens the sheet with the old draft in the box, box focused', await waitFor(sheetOpen, { timeout: 5000 }) && await page.evaluate(() => document.activeElement?.matches('.thoughtsheet textarea') && document.activeElement.value === 'hello there'));
	check('show(): the sheet is the desktop one (600 px wide) and visible', await page.evaluate(() => { const r = document.getElementById('sheet').getBoundingClientRect(); return Math.round(r.width) === 600 && r.height > 300; }));
	check('the app is told the sheet opened', (await waitFor(async () => (await posts()).some((m) => m.a === 'open-sheet'), { timeout: 3000 })));
	await page.evaluate(() => window.buildQtPanel.show('ignored'));
	check('show() again keeps the sheet and its text', await sheetOpen() && await page.evaluate(() => document.querySelector('.thoughtsheet textarea').value === 'hello there'));
	// a route that leaves the sheet is handed over, not shown
	await page.evaluate(() => { window.__posts.length = 0; location.hash = '#/s/11111111-2222-4333-8444-777777777777'; });
	check('a chat route is handed to the app with its hash', await waitFor(async () => (await posts()).some((m) => m.a === 'open' && m.hash === '#/s/11111111-2222-4333-8444-777777777777'), { timeout: 3000 }));
	check('…the panel page stays at #/ and its sheet closes, then "idle"', await waitFor(async () => (await page.evaluate(() => location.hash)) === '#/' && !(await sheetOpen()) && (await posts()).some((m) => m.a === 'idle'), { timeout: 4000 }));
	await page.evaluate(() => { window.__posts.length = 0; window.buildQtPanel.show(''); });
	await waitFor(sheetOpen, { timeout: 5000 });
	await page.evaluate(() => { window.__posts.length = 0; location.hash = '#/board'; });
	check('a page route (#/board) is handed over too', await waitFor(async () => (await posts()).some((m) => m.a === 'open' && m.hash === '#/board'), { timeout: 3000 }));
	await page.evaluate(() => { window.buildQtPanel.show(''); window.__posts.length = 0; });
	await waitFor(sheetOpen, { timeout: 5000 });
	await page.keyboard.press('Escape'); await sleep(100); if (await sheetOpen()) await page.keyboard.press('Escape');
	check('Esc closes the sheet and the app is told "idle"', await waitFor(async () => !(await sheetOpen()) && (await posts()).some((m) => m.a === 'idle'), { timeout: 4000 }));
	// a toast alone: the app is told to shrink, not hide
	await page.evaluate(() => { window.__posts.length = 0; window.buildQtPanel.show(''); });
	await waitFor(sheetOpen, { timeout: 5000 });
	await page.evaluate(async () => { const { toast } = await import('/js/core.js'); document.getElementById('sheet').hidden = true; toast('Sending to a chat…', { label: 'Undo', ms: 3000, run() {} }); });
	check('sheet closed with a toast showing: "toast", not "idle"', await waitFor(async () => (await posts()).some((m) => m.a === 'toast') && !(await posts()).some((m) => m.a === 'idle'), { timeout: 3000 }));
	// an ordinary page has none of it
	const plain = await (await ctx(browser, 'desktop')).newPage();
	await plain.goto(BASE + '/?pop=1#/'); await sleep(1200);
	check('an ordinary page: no panel class, no buildQtPanel', await plain.evaluate(() => !document.documentElement.classList.contains('qt-panel') && !window.buildQtPanel));
	check('no page errors', errs.length === 0, errs.join(' | '));
} finally {
	await browser.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { stdio: 'ignore' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
