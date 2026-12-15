// A chat's own mark (Ben, 2026-11-18: "allow for regenerating the identicon and selecting the color for a chat"): the settings
// sheet's Mark section redraws the pattern and picks the colour; the row, the header and the chat accent follow, and another page
// sees it. Usage: node app/test/e2e-chat-mark.mjs <throwaway base>   (shot /tmp/e2e-chat-mark.png)
import { SHELL_EXE } from './lib/chrome-path.mjs';
import { chromium } from 'playwright';
import os from 'node:os';
const [base] = process.argv.slice(2);
if (!base) { console.error('usage: e2e-chat-mark.mjs <base>'); process.exit(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const pj = (await req('GET', '/api/projects')).body;
const cwd = pj.projects.find((p) => p.name === 'Scratch')?.path;
const { id } = (await req('POST', '/api/sessions', { cwd })).body;
check('bad hue refused', (await req('PATCH', `/api/sessions/${id}`, { mark: { hue: 400 } })).status === 400);
check('bad seed refused', (await req('PATCH', `/api/sessions/${id}`, { mark: { seed: '../x' } })).status === 400);
const browser = await chromium.launch({ executablePath: SHELL_EXE });
const open = async (vp) => {
	const page = await browser.newPage({ viewport: vp });
	await page.addInitScript(() => localStorage.setItem('prefetch', '0'));
	await page.goto(`${base}/#/s/${id}`);
	await page.waitForSelector('.srow.current', { timeout: 15000 }); await page.waitForTimeout(600);
	return page;
};
const look = (page) => page.evaluate((id) => ({
	row: getComputedStyle(document.querySelector(`.srow[data-id="${id}"] .ident`)).backgroundImage,
	head: document.getElementById('tident').style.backgroundImage,
	accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase(),
	big: document.querySelector('.markbig')?.style.backgroundImage || null
}), id);
const page = await open({ width: 1300, height: 800 });
const a = await look(page);
await page.keyboard.press('Control+KeyM');
await page.waitForSelector('#mark-row', { timeout: 5000 }); await page.click('#mark-row'); await page.waitForSelector('.markbox', { timeout: 5000 });
check('sheet shows the mark', (await look(page)).big === a.head);
await page.click('.markbox button:has-text("New pattern")');
await page.waitForFunction((h) => document.getElementById('tident').style.backgroundImage !== h, a.head, { timeout: 5000 }).catch(() => {});
await page.waitForTimeout(800);
const b = await look(page);
check('new pattern: header changed', b.head !== a.head);
check('new pattern: row follows', b.row === b.head.replace(/^url\("/, 'url("') || b.row.includes(b.head.slice(5, 60)), b.row.slice(0, 60));
check('new pattern: sheet preview follows', b.big === b.head);
check('new pattern: colour kept', b.accent === a.accent, `${a.accent} -> ${b.accent}`);
check('Original pattern button shows', await page.locator('.markbox button:has-text("Original pattern")').count() === 1);
// pick a hue different from the current colour
const hues = page.locator('.mhue:not(.auto)');
const curRgb = await page.evaluate(() => { const d = document.createElement('i'); d.style.color = getComputedStyle(document.documentElement).getPropertyValue('--accent'); document.body.append(d); const r = getComputedStyle(d).color; d.remove(); return r; });
let pick = 0; for (let i = 0; i < 12; i++) if ((await hues.nth(i).evaluate((e) => getComputedStyle(e).backgroundColor)) !== curRgb) { pick = i; break; } // a colour the chat does not already have
const want = await hues.nth(pick).evaluate((e) => getComputedStyle(e).backgroundColor);
await hues.nth(pick).click(); await page.waitForTimeout(900);
const c = await look(page);
const rgbOf = (hex) => page.evaluate((x) => { const d = document.createElement('i'); d.style.color = x; document.body.append(d); const r = getComputedStyle(d).color; d.remove(); return r; }, hex);
check('hue: chat accent is the picked colour', (await rgbOf(c.accent)) === want, `${c.accent} vs ${want}`);
check('hue: header redrawn', c.head !== b.head);
check('hue: swatch marked on', await hues.nth(pick).evaluate((e) => e.classList.contains('on')));
check('hue: Auto not on', !(await page.locator('.mhue.auto').evaluate((e) => e.classList.contains('on'))));
// any colour from the picker
await page.locator('.markpick').evaluate((e) => { e.value = '#00ff00'; e.dispatchEvent(new Event('change')); }); await page.waitForTimeout(900);
const st = (await req('GET', `/api/sessions/${id}`)).body.status;
check('colour picker stores hue 120', st.mark?.hue === 120, JSON.stringify(st.mark));
await page.screenshot({ path: '/tmp/e2e-chat-mark.png' });
// another page (phone size) sees the same mark
const p2 = await open({ width: 390, height: 800 });
const d = await look(p2);
const e = await look(page);
check('other page: same header mark', d.head === e.head);
check('other page: same accent', d.accent === e.accent, `${d.accent} ${e.accent}`);
await p2.close();
// back to the original
await page.click('.mhue.auto'); await page.waitForTimeout(700);
await page.click('.markbox button:has-text("Original pattern")'); await page.waitForTimeout(900);
const f = await look(page);
check('Auto + Original: back to the first mark', f.head === a.head && f.accent === a.accent);
check('server mark cleared', (await req('GET', `/api/sessions/${id}`)).body.status.mark === null);
await browser.close();
await fetch(`${base}/api/sessions/${id}`, { method: 'DELETE' }).catch(() => {});
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
