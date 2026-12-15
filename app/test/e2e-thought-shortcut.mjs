// node test/e2e-thought-shortcut.mjs [base]: ⌃⇧N (and ⌥⇧N) opens the quick-thought sheet from anywhere, over another sheet too;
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
await page.keyboard.press('Control+Shift+N'); await sleep(300);
let s = await state();
check('⌃⇧N opens the quick thought sheet with focus in the box', s.open && s.focus === 'Quick thought', JSON.stringify(s));
check('the send arrow is inside the box, disabled while empty', s.btnIn && s.disabled === true, JSON.stringify(s));
check('no explanation or hint text', s.paras === 0 && s.text.length < 30, JSON.stringify(s.text));
const shot = await page.locator('#sheet').screenshot({ path: '/tmp/thought-sheet.png' });
await page.keyboard.type('half'); await page.keyboard.press('Control+Shift+N'); await sleep(200);
check('⌃⇧N again keeps what was typed', await page.evaluate(() => document.querySelector('.thoughtsheet textarea')?.value === 'half'));
await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace');
await page.keyboard.type('remember the milk'); s = await state();
check('typing enables the arrow', s.disabled === false);
await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await sleep(400);
check('Enter posts it (once, even pressed twice)', posts.length === 1 && posts[0].text === 'remember the milk', JSON.stringify(posts));
check('sheet closes after adding', !(await state()).open);
await page.keyboard.press('Alt+Shift+N'); await sleep(300);
check('⌥⇧N opens it too', (await state()).open);
await page.keyboard.press('Escape'); await sleep(200);
await page.keyboard.press('Control+n'); await sleep(400);
check('⌃N opens New', await page.evaluate(() => !document.querySelector('#sheet').hidden && !document.querySelector('.thoughtsheet')));
await page.keyboard.press('Control+Shift+N'); await sleep(300);
s = await state(); check('⌃⇧N over the New sheet switches to the thought box', s.open && s.focus === 'Quick thought', JSON.stringify(s));
await page.locator('.thoughtsheet textarea').fill('second one'); await page.locator('.thoughtsheet .send').click(); await sleep(400);
check('clicking the arrow posts it', posts.length === 2 && posts[1].text === 'second one');
check('the sheet sends to the concierge, not the board', posts.every((x) => x._to === '/api/concierge/thought'), JSON.stringify(posts.map((x) => x._to)));
await page.keyboard.press('Control+n'); await sleep(200); await page.keyboard.press('Escape'); await sleep(200);
// typing in the message box: ⌃⇧N still works
await page.evaluate(() => document.querySelector('#input')?.focus()); await page.keyboard.press('Control+Shift+N'); await sleep(300);
check('⌃⇧N from a text box', (await state()).open);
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
