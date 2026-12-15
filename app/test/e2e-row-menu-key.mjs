// A sidebar row's menu from the keyboard (Ben's task board, 2026-12-11; js/row-menu-key.js), on a THROWAWAY instance: with a chat row
// focused in the list (← from the message box, ↑↓), ⌥Enter opens the same menu as a right-click (titled with the chat, Pin / Rename /
// Archive …) and does not open the chat; Esc closes it and the focus is back on the row; Shift+F10 and the menu key open it too, once;
// picking an item runs it (Rename opens the rename sheet); Enter and Space still open the chat; right-click still opens the menu;
// ⌥⇧Enter and ⌃⌥Enter do not; the browser's own menu does not open over ours (Firefox fires
// the key's contextmenu at the menu that just took the focus). No claude turn runs (chats are made, never sent a message).
// Usage: node app/test/e2e-row-menu-key.mjs (starts and stops its own instance; a smoke check), or against one you started:
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-row-menu-key.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, ctx, check, summary, sleep, waitFor } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-row-menu-key.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
const req = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: b && JSON.stringify(b) })).json().catch(() => ({}));
let browser;
try {
	const A = `${D}/rmk-alpha`; mkdirSync(A, { recursive: true });
	const ids = []; for (let i = 0; i < 3; i++) ids.push((await req('POST', '/api/sessions', { cwd: A, account: 'personal' })).status.id);
	browser = await launch();
	const page = await (await ctx(browser, 'desktop')).newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	await page.route('**/api/sessions/*', (r) => r.request().method() === 'PATCH' ? r.fulfill({ json: {} }) : r.continue());
	await page.goto(base + `/#/s/${ids[0]}`); await page.waitForSelector(`.srow[data-id="${ids[1]}"]`); await sleep(600);
	const st = () => page.evaluate(() => { const a = document.activeElement, sh = document.getElementById('sheet'); return { focus: a?.closest?.('.srow')?.dataset.id || a?.id || a?.tagName, open: !sh.hidden, menu: Boolean(sh.querySelector('.rowmenu')) || sh.classList.contains('rowmenu') || Boolean(sh.closest('.rowmenu')), text: sh.hidden ? '' : sh.innerText, hash: location.hash }; });
	const opens = () => page.evaluate(() => window.__opens || 0);
	await page.evaluate(() => { const sh = document.getElementById('sheet'); new MutationObserver(() => { if (!sh.hidden && !sh.__was) window.__opens = (window.__opens || 0) + 1; sh.__was = !sh.hidden; }).observe(sh, { attributes: true, attributeFilter: ['hidden'] }); });
	await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await sleep(200);
	let s = await st(); check('← from the message box: the open chat\'s row has focus', s.focus === ids[0], JSON.stringify(s.focus));
	// step to another chat's row, then ⌥Enter
	const rows = await page.$$eval('#sessions .srow', (r) => r.map((x) => x.dataset.id));
	const target = rows[rows.indexOf(ids[0]) + 1] || rows[rows.indexOf(ids[0]) - 1];
	await page.keyboard.press(rows.indexOf(ids[0]) + 1 < rows.length ? 'ArrowDown' : 'ArrowUp'); await sleep(150);
	check('↓ moves to the next row', (await st()).focus === target);
	const title = await page.$eval(`.srow[data-id="${target}"] .name`, (n) => n.textContent.trim()).catch(() => '');
	await page.keyboard.press('Alt+Enter'); await sleep(400);
	s = await st();
	check('⌥Enter: the row menu opens', s.open && /Pin|Unpin/.test(s.text) && /Rename/.test(s.text) && /Archive/.test(s.text), s.text.slice(0, 60).replace(/\s+/g, ' '));
	check('⌥Enter: the menu is that chat\'s (its title)', !title || s.text.includes(title.slice(0, 20)), title);
	check('⌥Enter: the chat did not open under it', s.hash === `#/s/${ids[0]}`, s.hash);
	await sleep(300); check('⌥Enter: still the same chat after the key is up', (await st()).hash === `#/s/${ids[0]}`);
	await page.keyboard.press('Escape'); await sleep(300);
	s = await st(); check('Esc closes it, focus back on the row', !s.open && s.focus === target, JSON.stringify({ open: s.open, focus: s.focus }));
	let n = await opens(); await page.keyboard.press('Shift+F10'); await sleep(500);
	s = await st(); check('Shift+F10 opens the menu, once', s.open && /Rename/.test(s.text) && (await opens()) === n + 1, String((await opens()) - n));
	check('the contextmenu that follows the key is cancelled where the focus went (no browser menu over ours; Firefox)', await page.evaluate(() => { const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(ev); return ev.defaultPrevented; }));
	await page.keyboard.press('Escape'); await sleep(300);
	n = await opens(); await page.keyboard.press('ContextMenu'); await sleep(500);
	s = await st(); check('the menu key opens it, once', s.open && /Rename/.test(s.text) && (await opens()) === n + 1, String((await opens()) - n));
	await page.keyboard.press('Escape'); await sleep(300);
	{ await page.keyboard.press('ArrowDown'); await sleep(150); const f = (await st()).focus; check('after it, ↓ goes on through the list', f && f !== target && f !== 'input', f);
		await page.keyboard.press('Escape'); await sleep(250); check('and Esc from the list is the message box again', (await st()).focus === 'input', (await st()).focus);
		await page.locator(`.srow[data-id="${target}"]`).focus(); await sleep(100); }
	for (const k of ['Alt+Shift+Enter', 'Control+Alt+Enter']) { await page.keyboard.press(k); await sleep(300); check(`${k} does not open the menu`, !(await st()).open); if ((await st()).open) { await page.keyboard.press('Escape'); await sleep(200); } }
	// pick an item by keyboard: Rename
	await page.locator(`.srow[data-id="${target}"]`).focus(); await page.keyboard.press('Alt+Enter'); await sleep(400);
	await page.locator('#sheet .optc').filter({ has: page.locator('b', { hasText: /^Rename$/ }) }).first().click(); await sleep(400);
	s = await st(); check('picking Rename in it opens the rename sheet', s.open && !/Archive/.test(s.text) && Boolean(await page.$('#sheet input')), s.text.slice(0, 60).replace(/\s+/g, ' '));
	await page.keyboard.press('Escape'); await sleep(300);
	{ const a = await st(); if (a.focus !== 'input') { await page.keyboard.press('Escape'); await sleep(250); }
		check('after a pick, nothing keeps the row mark once the focus is back in the message box', (await st()).focus === 'input' && !(await page.$('[data-keep-focus]')), (await st()).focus); }
	// right-click still opens it; Enter on a row still opens the chat
	await page.locator(`.srow[data-id="${target}"]`).click({ button: 'right' }); await sleep(400);
	check('right-click still opens the menu', (await st()).open && /Rename/.test((await st()).text));
	await page.keyboard.press('Escape'); await sleep(300);
	check('right-click, Esc: the message box as before (only a keyboard-opened menu keeps the row)', (await st()).focus === 'input', (await st()).focus);
	await page.locator(`.srow[data-id="${target}"]`).focus(); await page.keyboard.press('Enter'); await sleep(500);
	check('Enter on a focused row still opens the chat', (await st()).hash === `#/s/${target}`);
	// Space on a focused row still opens the chat, like Enter
	await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await sleep(200);
	{ const other = (await st()).focus === ids[0] ? ids[0] : null; await page.keyboard.press('ArrowDown'); await sleep(150); const f = (await st()).focus;
		await page.keyboard.press('Space'); await sleep(500); check('Space on a focused row still opens the chat, no menu', (await st()).hash === `#/s/${f}` && !(await st()).open, `${f} ${(await st()).hash} ${other}`); }
	check('no page errors', !errors.length, errors.join(' | '));
} catch (e) { check('ran to the end', false, e.message); }
finally { await browser?.close().catch(() => {}); if (own) try { execFileSync('bash', [INST, 'stop', D]); } catch {} }
summary();
