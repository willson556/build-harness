// node test/e2e-thought-focus.mjs [base]: New → Quick thought puts the caret in its box INSIDE the tap (iOS raises the keyboard
// only for a focus() made during the gesture, so "a frame later" is not good enough). base: a THROWAWAY instance; nothing is posted.
import { chromium } from 'playwright';
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
import { SHELL_EXE as EXE } from './lib/chrome-path.mjs';
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
// click the row and look at the focus in the same task: no frame, timer or microtask checkpoint of ours in between
const pick = (page, name) => page.evaluate((name) => {
	const row = [...document.querySelectorAll('#sheet .optc')].find((r) => r.querySelector('b')?.textContent === name);
	if (!row) return { missing: true, rows: [...document.querySelectorAll('#sheet .optc b')].map((b) => b.textContent).slice(0, 6) };
	row.click(); const a = document.activeElement;
	return { tag: a?.tagName, cls: a?.className, label: a?.getAttribute?.('aria-label') };
}, name);
for (const phone of [true, false]) {
	const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
	let posted = 0; await page.route(/\/api\/(board|concierge\/thought)$/, (route) => { if (route.request().method() === 'POST') { posted++; return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); } return route.continue(); });
	await page.goto(BASE + '/#/'); await page.waitForSelector('#new', { state: 'attached' }); await page.waitForTimeout(800);
	const tag = phone ? 'phone' : 'desktop'; let r;
	// 0. New itself opens the box (2026-12-06): focused inside the tap
	r = await page.evaluate(() => { document.getElementById('new').click(); const a = document.activeElement; return { tag: a?.tagName, label: a?.getAttribute?.('aria-label') }; });
	check(`${tag}: New opens Quick thought with focus inside the tap`, r.tag === 'TEXTAREA' && r.label === 'Quick thought', JSON.stringify(r));
	await page.keyboard.type('hi'); check(`${tag}: typing lands in New's box`, await page.evaluate(() => document.querySelector('#sheet textarea.thought').value === 'hi'));
	await page.keyboard.press('Escape'); await page.waitForTimeout(100);
	// 1. from the chip's first list
	await page.evaluate(() => { document.getElementById('new').click(); }); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await page.waitForSelector('#sheet .optc');
	const first = await page.evaluate(() => document.querySelector('#sheet h2').textContent);
	r = await pick(page, 'Quick thought');
	check(`${tag}: Quick thought from "${first}" has focus inside the tap`, r.tag === 'TEXTAREA' && r.label === 'Quick thought', JSON.stringify(r));
	await page.waitForTimeout(150);
	check(`${tag}: still focused after a few frames`, await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Quick thought'));
	await page.keyboard.type('hello'); check(`${tag}: typing lands in the box`, await page.evaluate(() => document.querySelector('#sheet textarea.thought').value === 'hello'));
	await page.keyboard.press('Escape'); await page.waitForTimeout(100);
	// 2. from the folder list (after an account), when there is an account list first
	if (/ as…$/.test(first)) {
		await page.evaluate(() => { document.getElementById('new').click(); }); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await page.waitForSelector('#sheet .optc');
		await page.evaluate(() => document.querySelector('#sheet .optc').click());
		await page.waitForFunction(() => / in…$/.test(document.querySelector('#sheet h2')?.textContent || ''));
		await page.waitForSelector('#sheet .optc'); await page.waitForTimeout(100);
		r = await pick(page, 'Quick thought');
		check(`${tag}: Quick thought from the folder list has focus inside the tap`, r.tag === 'TEXTAREA' && r.label === 'Quick thought', JSON.stringify(r));
		await page.keyboard.press('Escape');
	}
	check(`${tag}: nothing posted, no page errors`, posted === 0 && !errors.length, errors.join(' | '));
	await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
