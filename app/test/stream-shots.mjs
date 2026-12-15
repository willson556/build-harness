// node test/stream-shots.mjs <base> <outDir> [model] — watch one real turn stream in a phone-sized Chromium and save a
// screenshot every 1.5 s, to look at (Read the PNGs). Assertions prove the mechanism; these show the experience: how
// the thinking block, the step list and the working line move while a model works. Throwaway instance only.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const OUT = process.argv[3] || '/tmp/build-stream-shots';
const MODEL = process.argv[4] || 'claude-sonnet-5-5';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE + '/');
await page.waitForSelector('.welcome');
await page.click((await page.locator('#app.drawer-open').count()) ? '#new' : '.welcome .primary'); await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n');
await page.waitForSelector('#sheet:not([hidden]) .opt');
await page.locator('#sheet .opt', { hasText: 'Scratch' }).click();
await page.waitForFunction(() => location.hash.startsWith('#/s/'));
const sid = await page.evaluate(() => location.hash.split('/').pop());
const r = await fetch(`${BASE}/api/sessions/${sid}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: MODEL }) });
console.log('model set:', r.status, MODEL);
await page.fill('#input', process.argv[5] || 'Three friends, Ann, Ben and Cal, each have a different pet (cat, dog, fish) and a different favorite color (red, blue, green). Ann does not have the dog. The fish owner likes blue. Ben likes red. Cal does not like green or own the cat. Work out who has which pet and color, thinking it through carefully step by step, then give the answer as three lines.');
await page.click('#send');
const t0 = Date.now();
for (let i = 0; i < 24; i++) {
	await page.waitForTimeout(1500);
	// read through evaluate: a locator's innerText auto-waits up to 30 s for an element that is not there yet
	const st = await page.evaluate(() => ({ wl: document.querySelector('.working .wl')?.textContent || '(no working line)', think: (() => { const el = document.querySelector('.think.live'); return el ? `${Math.round(el.getBoundingClientRect().height)}px, ${el.innerText.length} chars` : 'none'; })(), subState: document.getElementById('sub').dataset.state, working: Boolean(document.querySelector('.working')) }));
	console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s  ${st.wl}  · live thought: ${st.think}`);
	await page.screenshot({ path: path.join(OUT, `s${String(i).padStart(2, '0')}.png`) });
	if (i > 2 && /^(idle|asleep)$/.test(st.subState) && !st.working) { console.log('turn ended'); break; }
}
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
