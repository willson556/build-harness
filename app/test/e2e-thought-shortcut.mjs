// node test/e2e-thought-shortcut.mjs [base]: ⌃K (⌘K on a Mac) opens the quick-thought sheet from anywhere, over another sheet too;
// ⌃⇧N and ⌥⇧N open a new window on the home screen instead (Ben, 2026-12-17; they were Quick thought before);
// the sheet is minimal (title + one box with the send arrow inside it); the board's capture box has its arrow inside too.
// base: a THROWAWAY instance. POST /api/board and /api/concierge/thought are intercepted.
import { chromium } from 'playwright';
const BASE = process.argv[2] || 'http://127.0.0.1:3996';
import { SHELL_EXE as EXE } from './lib/chrome-path.mjs'; // the cache moved (2026-12-07): the shared helper finds the browser
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage(); const errors = [], posts = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.route(/\/api\/(board|concierge\/thought)$/, (route) => { if (route.request().method() === 'POST') { posts.push({ ...route.request().postDataJSON(), _to: new URL(route.request().url()).pathname }); return route.fulfill({ status: 201, json: {} }); } return route.continue(); });
await page.goto(BASE + '/#/'); await sleep(1200);
const state = () => page.evaluate(() => {
	const sh = document.querySelector('#sheet'), ts = sh.querySelector('.thoughtsheet'), btn = ts?.querySelector('.send'), box = ts?.querySelector('.tbox');
	return { open: !sh.hidden && !!ts, focus: document.activeElement?.getAttribute('aria-label'), btnIn: !!(box && btn && box.contains(btn)), disabled: btn?.disabled,
		text: ts?.innerText.trim(), paras: ts ? ts.querySelectorAll('p, .sub, .khint').length : -1 };
});
await page.keyboard.press('Control+KeyK'); await sleep(300);
let s = await state();
check('⌃K opens the quick thought sheet with focus in the box', s.open && s.focus === 'Quick thought', JSON.stringify(s));
check('the send arrow is inside the box, disabled while empty', s.btnIn && s.disabled === true, JSON.stringify(s));
check('no explanation or hint text', s.paras === 0 && s.text.length < 30, JSON.stringify(s.text));
const shot = await page.locator('#sheet').screenshot({ path: '/tmp/thought-sheet.png' });
await page.keyboard.type('half'); await page.keyboard.press('Control+KeyK'); await sleep(200);
check('⌃K again keeps what was typed', await page.evaluate(() => document.querySelector('.thoughtsheet textarea')?.value === 'half'));
await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace');
await page.keyboard.type('remember the milk'); s = await state();
check('typing enables the arrow', s.disabled === false);
await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await sleep(400);
check('Enter posts it (once, even pressed twice)', posts.length === 1 && posts[0].text === 'remember the milk', JSON.stringify(posts));
check('sheet closes after adding', !(await state()).open);
// ⌃⇧N and ⌥⇧N: a new tabless window on the home screen, a fresh one each press; no Quick thought
for (const k of ['Control+Shift+N', 'Alt+Shift+N']) {
	const n0 = ctx.pages().length, pending = ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null);
	await page.keyboard.press(k); const w = await pending; await w?.waitForURL(/pop=1/, { timeout: 5000 }).catch(() => {});
	const ws = w && await w.waitForSelector('.welcome', { timeout: 8000 }).then(() => w.evaluate(() => ({ popout: document.documentElement.classList.contains('popout'), drawer: getComputedStyle(document.getElementById('drawer')).display, hash: location.hash, text: document.querySelector('.welcome')?.innerText || '', name: window.name }))).catch((e) => ({ err: e.message }));
	check(`${k}: a new window opens at /?pop=1#/ (home screen, no sidebar)`, !!w && ctx.pages().length === n0 + 1 && /\?pop=1#\/$/.test(w.url()) && ws?.popout && ws.drawer === 'none' && /Build/.test(ws.text), JSON.stringify({ url: w?.url(), ws }));
	check(`${k}: named build-new-…, and no Quick thought in the main window`, /^build-new-/.test(ws?.name || '') && !(await state()).open, ws?.name);
	if (k === 'Alt+Shift+N') { const n1 = ctx.pages().length, p2 = ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null); await page.keyboard.press(k); const w2 = await p2; check('a second press opens another window, not the same one', !!w2 && w2 !== w && ctx.pages().length === n1 + 1); await w2?.close(); }
	await w?.close();
}
await page.keyboard.press('Control+n'); await sleep(400);
check('⌃N opens New', await page.evaluate(() => !document.querySelector('#sheet').hidden && !document.querySelector('.thoughtsheet')));
await page.keyboard.press('Control+KeyK'); await sleep(300);
s = await state(); check('⌃K over the New sheet switches to the thought box', s.open && s.focus === 'Quick thought', JSON.stringify(s));
await page.locator('.thoughtsheet textarea').fill('second one'); await page.locator('.thoughtsheet .send').click(); await sleep(400);
check('clicking the arrow posts it', posts.length === 2 && posts[1].text === 'second one');
check('the sheet sends to the concierge, not the board', posts.every((x) => x._to === '/api/concierge/thought'), JSON.stringify(posts.map((x) => x._to)));
await page.keyboard.press('Control+n'); await sleep(200); await page.keyboard.press('Escape'); await sleep(200);
// typing in the message box: ⌃K still works
await page.evaluate(() => document.querySelector('#input')?.focus()); await page.keyboard.press('Control+KeyK'); await sleep(300);
check('⌃K from a text box', (await state()).open);
await page.keyboard.press('Escape'); await sleep(200);
// board capture box
await page.goto(BASE + '/#/board'); await sleep(900);
const b = await page.evaluate(() => { const f = document.querySelector('#bd-capture'), btn = f.querySelector('.send'); return { has: !!btn, dis: btn?.disabled, h: f.getBoundingClientRect().height }; });
check('board box: arrow inside, disabled while empty', b.has && b.dis === true, JSON.stringify(b));
await page.locator('#bd-input').fill('board thought'); 
check('board box: arrow enabled with text', await page.evaluate(() => !document.querySelector('#bd-capture .send').disabled));
await page.locator('#bd-capture .send').click(); await sleep(400);
check('board box: arrow posts, to the board (its own box keeps the dispatcher)', posts.length === 3 && posts[2].text === 'board thought' && posts[2]._to === '/api/board', JSON.stringify(posts.at(-1)));
check('board box: emptied and arrow disabled again', await page.evaluate(() => document.querySelector('#bd-input').value === '' && document.querySelector('#bd-capture .send').disabled));
await page.locator('#bd-capture').screenshot({ path: '/tmp/thought-board.png' });
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} failed` : 'all ok'); process.exit(failed ? 1 : 0);
