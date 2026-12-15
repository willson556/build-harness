// node test/e2e-thought-keys.mjs [base]: the Quick thought box (Ben, 2026-12-14): Shift+Enter and ⌥Enter make a new line and never
// send; dropped or pasted files show as the message box's attachment tiles (picture / file with size), ✕ removes one, and the send
// carries only what is left (no preview url or size in the body). base: a THROWAWAY instance; the send is intercepted.
import { chromium } from 'playwright';
import { SHELL_EXE as EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3996';
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const phone of [false, true]) {
	const kind = phone ? 'phone' : 'desktop';
	const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage(); const errors = [], posts = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.route('**/api/concierge/thought', (route) => { posts.push(route.request().postDataJSON()); return route.fulfill({ status: 200, json: { ok: true } }); });
	await page.goto(BASE + '/#/'); await sleep(1200);
	await page.evaluate(() => document.getElementById('new').click()); await page.waitForSelector('textarea.thought:focus');
	await page.keyboard.type('one'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('two'); await page.keyboard.press('Alt+Enter'); await page.keyboard.type('three');
	await sleep(300);
	check(`${kind}: Shift+Enter and ⌥Enter make new lines`, (await page.inputValue('textarea.thought')) === 'one\ntwo\nthree', JSON.stringify(await page.inputValue('textarea.thought')));
	check(`${kind}: neither sent anything`, posts.length === 0 && !(await page.locator('#sheet').isHidden()));
	// with a search result highlighted (↓), ⌥Enter used to run that result: now it is a new line there too
	await page.waitForFunction(() => document.querySelectorAll('.thoughtsheet .qf-row, .thoughtsheet [class*="qf-"] [role="option"]').length > 1, null, { timeout: 8000 }).catch(() => {});
	const hash0 = await page.evaluate(() => location.hash);
	await page.keyboard.press('ArrowDown'); await sleep(150); const sel = await page.evaluate(() => Number(document.querySelector('.thoughtsheet .qf-row.on')?.dataset.i ?? -1)); await page.keyboard.press('Alt+Enter'); await sleep(300);
	check(`${kind}: ⌥Enter with a result highlighted is a new line, nothing opened`, sel > 0 && (await page.inputValue('textarea.thought')) === 'one\ntwo\nthree\n' && posts.length === 0 && (await page.evaluate(() => location.hash)) === hash0 && !(await page.locator('#sheet .thoughtsheet').count() === 0), JSON.stringify({ sel, v: await page.inputValue('textarea.thought') }));
	await page.keyboard.press('Backspace');
	// drop a picture and a text file on the sheet
	await page.evaluate(async () => {
		const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 40, 30);
		const png = await new Promise((r) => c.toBlob(r, 'image/png'));
		const dt = new DataTransfer(); dt.items.add(new File([png], 'pic.png', { type: 'image/png' })); dt.items.add(new File(['hello world'], 'notes.txt', { type: 'text/plain' }));
		document.querySelector('.thoughtsheet').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
	});
	await page.waitForSelector('.thoughtsheet .thumbs .thumb.file', { timeout: 4000 }).catch(() => {});
	const tiles = await page.$$eval('.thoughtsheet .thumbs .thumb', (els) => els.map((e) => ({ file: e.classList.contains('file'), img: Boolean(e.querySelector('img[src^="blob:"]')), text: e.textContent, x: Boolean(e.querySelector('button[aria-label="Remove"]')) })));
	check(`${kind}: two tiles, as the message box draws them`, tiles.length === 2 && tiles[0].img && tiles[1].file && /TXT/.test(tiles[1].text) && /notes\.txt/.test(tiles[1].text) && /KB/.test(tiles[1].text) && tiles.every((t) => t.x), JSON.stringify(tiles));
	const same = await page.evaluate(() => { const a = document.querySelector('.thoughtsheet .thumb.file'); const b = document.createElement('div'); b.className = 'thumb file'; document.getElementById('thumbs').append(b); const r = [getComputedStyle(a).height, getComputedStyle(b).height, getComputedStyle(a).borderRadius === getComputedStyle(b).borderRadius]; b.remove(); return r; });
	check(`${kind}: the tile has the composer's look`, same[0] === same[1] && same[2], JSON.stringify(same));
	await page.locator('.thoughtsheet .thumb:not(.file) button').click(); await sleep(200);
	check(`${kind}: ✕ removes the picture, focus back in the box`, (await page.locator('.thoughtsheet .thumb').count()) === 1 && await page.evaluate(() => document.activeElement?.classList.contains('thought')));
	await page.keyboard.press('Enter'); await sleep(600);
	const p = posts[0] || {};
	check(`${kind}: Enter sends text and the one file left, nothing extra`, posts.length === 1 && p.text === 'one\ntwo\nthree' && (p.images || []).length === 0 && p.files?.length === 1 && p.files[0].name === 'notes.txt' && Object.keys(p.files[0]).sort().join() === 'data,mediaType,name', JSON.stringify({ ...p, files: p.files?.map((f) => Object.keys(f)) }));
	check(`${kind}: no page errors`, !errors.length, errors.join(' | '));
	if (phone) await page.screenshot({ path: '/tmp/qt-keys-phone.png' });
	await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed'); process.exitCode = failed ? 1 : 0;
