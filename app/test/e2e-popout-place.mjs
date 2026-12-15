// node test/e2e-popout-place.mjs: a file popped out of the viewer opens where it was (Ben, 2026-12-09, task board: "Pop out file
// view should keep scroll pos"; public/js/file-places.js handoff). Starts a THROWAWAY instance of this checkout's server
// (test/instance.sh) on a scratch folder, opens files in the main page's viewer, moves them, and clicks the header's New tab button
// (a real click: the first page stays visible, so nothing but the click saves the place), on desktop and phone: Markdown (the same
// paragraph at the top of a wider page), a code file (the same line), a PDF and a Word file (zoom, page, place in the page), a
// picture zoomed and panned (the same zoom from fit, the same point in the middle), a file opened at a line (the place wins, the line
// stays marked), and the handoff is taken once; the button opens a popup window (window.open with popup=yes, Ben 2026-12-15): a second New tab of a file never moved opens at the top. Needs soffice and magick.
import { writeFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep, waitFor } from './lib/browser.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const F = mkdtempSync(path.join(process.env.SMOKE_TMP || os.tmpdir(), 'popout-e2e-'));
const started = spawnSync('bash', [INSTANCE, 'start', `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }
const BASE = env.BASE;

const sec = (i) => `## Section ${i}\n\n` + Array.from({ length: 5 }, (_, j) => `Para ${i}.${j} lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.`).join('\n\n');
writeFileSync(path.join(F, 'doc.md'), '# Doc\n\n' + Array.from({ length: 30 }, (_, i) => sec(i + 1)).join('\n\n') + '\n');
writeFileSync(path.join(F, 'code.js'), Array.from({ length: 400 }, (_, i) => `const v${i + 1} = ${i + 1}; // line ${i + 1}`).join('\n') + '\n');
writeFileSync(path.join(F, 'long.txt'), Array.from({ length: 500 }, (_, i) => `Line ${i + 1} of the long text document, page filler.`).join('\n'));
const conv = spawnSync('soffice', [`-env:UserInstallation=file://${F}/lo-profile`, '--headless', '--convert-to', 'pdf', '--outdir', F, path.join(F, 'long.txt')], { encoding: 'utf8', timeout: 120_000 });
const conv2 = spawnSync('soffice', [`-env:UserInstallation=file://${F}/lo-profile`, '--headless', '--convert-to', 'docx', '--outdir', F, path.join(F, 'long.txt')], { encoding: 'utf8', timeout: 120_000 });
const pic = spawnSync('magick', ['-size', '1600x1200', 'plasma:fractal', '-seed', '3', path.join(F, 'pic.png')], { encoding: 'utf8', timeout: 60_000 });

const browser = await launch();
const errors = [];

async function run(label, viewport, extra = {}) {
	const c = await browser.newContext({ viewport, ...extra });
	await c.addInitScript(() => { const o = window.open; window.__opens = []; window.open = function (u, n, f) { window.__opens.push({ u: String(u), f: String(f || '') }); return o.apply(this, arguments); }; }); // what the pop-out button asks for
	c.on('page', (p) => p.on('pageerror', (e) => errors.push(`${label} (new tab): ${e.message}`)));
	const page = await c.newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	await page.goto(`${BASE}/#/`); await page.waitForSelector('#app', { timeout: 10000 }); await sleep(500);
	const cp = (f) => { const to = path.join(F, `${label}-${f}`); copyFileSync(path.join(F, f), to); return to; };
	const open = async (f, sel) => {
		await page.evaluate((f) => { const b = document.createElement('button'); b.dataset.fp = f; b.style.cssText = 'position:fixed;left:0;top:0;z-index:99999'; document.body.append(b); b.click(); b.remove(); }, f);
		await page.waitForSelector(sel, { timeout: 15000 }); await sleep(500);
	};
	const body = '#viewer .view-body';
	const scrollTo = (y) => page.evaluate((y) => { const b = document.querySelector('#viewer .view-body'); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); b.scrollTop = y; }, y);
	// the header's New tab button, clicked for real; the tab it opens
	const popOut = async (sel, modifiers) => {
		const n0 = await page.evaluate(() => window.__opens.length);
		const [tab] = await Promise.all([c.waitForEvent('page', { timeout: 10000 }), page.locator('#viewer .vtab').click(modifiers ? { modifiers } : {})]);
		await sleep(300); const n1 = await page.evaluate(() => window.__opens.length);
		check(`${label}: one window per ${modifiers ? '⌘-' : ''}click on the pop-out button`, n1 - n0 === 1, String(n1 - n0));
		await tab.waitForSelector(sel, { timeout: 15000 }); await sleep(900);
		return tab;
	};
	const atTop = (p) => p.evaluate(() => {
		const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top;
		const el = [...b.querySelectorAll('.vmd p, .vmd h2')].find((e) => e.getBoundingClientRect().bottom > t + 1);
		return { top: Math.round(b.scrollTop), w: b.clientWidth, text: el?.textContent.trim().slice(0, 24), off: el ? Math.round(el.getBoundingClientRect().top - t) : null };
	});
	// the offset of the block that was at the top before (a popup of another width wraps the text differently, so the block may be
	// shorter: the same top, not the same block covering the edge)
	const offOf = (p, text) => p.evaluate((text) => { const b = document.querySelector('#viewer .view-body'), t = b.getBoundingClientRect().top; const el = [...b.querySelectorAll('.vmd p, .vmd h2')].find((e) => e.textContent.trim().startsWith(text)); return { top: Math.round(b.scrollTop), w: b.clientWidth, text, off: el ? Math.round(el.getBoundingClientRect().top - t) : null }; }, text);
	const lineAt = (p) => p.evaluate(() => { const b = document.querySelector('#viewer .view-body'), pre = b.querySelector('pre.vsrc'), lh = parseFloat(getComputedStyle(pre).lineHeight), y = b.getBoundingClientRect().top - pre.getBoundingClientRect().top; const i = Math.floor(y / lh); return { text: pre.textContent.split('\n')[i], off: Math.round(i * lh - y), top: Math.round(b.scrollTop) }; });
	const visible = () => page.evaluate(() => document.visibilityState);

	// ---- Markdown ----
	const MD = cp('doc.md');
	await open(MD, '#viewer .vmd'); await scrollTo(2600); await sleep(250);
	const before = await atTop(page);
	let tab = await popOut('#viewer .vmd'), after = await offOf(tab, before.text);
	const opened = await page.evaluate(() => window.__opens.at(-1));
	check(`${label}: the pop-out button opens a tabless popup window (as ⌘-click), the file's view`, /popup=yes/.test(opened?.f || '') && /^\/#\/view\?p=/.test(opened?.u || ''), JSON.stringify(opened));
	check(`${label}: Markdown popped out: the same paragraph at the top of the new tab`, before.text && after.off != null && Math.abs(after.off - before.off) <= 4 && after.top > 1000, JSON.stringify([before, after, await visible()]));
	await tab.close();
	// a second pop-out without moving: the same place again (the file's own record), not the top
	tab = await popOut('#viewer .vmd'); after = await offOf(tab, before.text);
	check(`${label}: popped out again without scrolling: the same place`, after.off != null && Math.abs(after.off - before.off) <= 4, JSON.stringify([before, after]));
	await tab.close();

	// ---- Markdown in Source: the new tab opens in Source at the same line ----
	await page.evaluate(() => document.querySelector('#viewer .vsrcbtn').click()); await page.waitForSelector('#viewer pre.vsrc'); await sleep(300);
	await scrollTo(1500); await sleep(250);
	const s0 = await lineAt(page);
	tab = await popOut('#viewer pre.vsrc'); const s1 = await lineAt(tab);
	check(`${label}: Markdown in Source popped out: Source, the same line`, s0.text && s1.text === s0.text && Math.abs(s1.off - s0.off) <= 3, JSON.stringify([s0, s1]));
	await tab.close();
	await page.evaluate(() => document.querySelector('#viewer .vsrcbtn').click()); await page.waitForSelector('#viewer .vmd'); await sleep(300);

	// ---- ⌘-click on the button: the same popup window, once ----
	if (label === 'desktop') { const t2 = await popOut('#viewer .vmd', ['Meta']); const o2 = await page.evaluate(() => window.__opens.at(-1)); check(`${label}: ⌘-click on the pop-out button: a popup window too`, /popup=yes/.test(o2?.f || ''), JSON.stringify(o2)); await t2.close(); }

	// ---- code: the same line ----
	const JS = cp('code.js');
	await open(JS, '#viewer pre.vsrc'); await scrollTo(3000); await sleep(250);
	const l0 = await lineAt(page);
	tab = await popOut('#viewer pre.vsrc'); let l1 = await lineAt(tab);
	check(`${label}: code popped out: the same line at the same height`, l0.text && l1.text === l0.text && Math.abs(l1.off - l0.off) <= 3, JSON.stringify([l0, l1]));
	await tab.close();

	// ---- opened at a line: the place it was moved to wins, the line stays marked ----
	await open(JS + ':40', '#viewer .vhl'); await scrollTo(5000); await sleep(250);
	const l2 = await lineAt(page);
	tab = await popOut('#viewer pre.vsrc'); l1 = await lineAt(tab);
	const hl = await tab.locator('#viewer .vhl').count();
	check(`${label}: opened at line 40, moved, popped out: the moved-to line, line 40 still marked`, l1.text === l2.text && hl > 0, JSON.stringify([l2, l1, hl]));
	await tab.close();

	// ---- PDF and Word: zoom, page, place in the page ----
	const pages = async (f, what) => {
		const ready = (p) => waitFor(() => p.evaluate(() => document.querySelector('#viewer .zdocwrap')?._state?.().fitW > 0), { timeout: 20000 });
		const place = (p) => p.evaluate(() => { const q = document.querySelector('#viewer .zdocwrap')._place(); return { s: Math.round(q.s * 100), page: q.page, f: Math.round(q.f * 100) }; });
		await open(f, '#viewer .zdoc .zpg'); await ready(page);
		await page.evaluate(() => { const b = document.querySelector('#viewer .zdoc'); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); document.querySelector('#viewer .zdocwrap')._key({ key: '+', preventDefault() {} }); });
		await sleep(400);
		await page.evaluate(() => { const box = document.querySelector('#viewer .zdoc'), im = box.querySelectorAll('.zpg')[2]; box.scrollTop += im.getBoundingClientRect().top - box.getBoundingClientRect().top + im.offsetHeight * 0.4; });
		await sleep(300);
		const b = await place(page);
		const t = await popOut('#viewer .zdoc .zpg'); await ready(t); await sleep(800);
		const a = await place(t);
		check(`${label}: ${what} popped out: the same zoom, page and place in the page`, b.s === 150 && b.page === 2 && a.s === b.s && a.page === b.page && Math.abs(a.f - b.f) <= 3, JSON.stringify([b, a]));
		await t.close();
	};
	if (conv.status === 0) await pages(cp('long.pdf'), 'PDF'); else check(`${label}: PDF (soffice failed)`, false, conv.stderr?.slice(0, 80));
	if (conv2.status === 0) await pages(cp('long.docx'), 'Word file'); else check(`${label}: Word (soffice failed)`, false, conv2.stderr?.slice(0, 80));

	// ---- a picture zoomed and panned ----
	if (pic.status !== 0) check(`${label}: picture (magick failed)`, false, pic.stderr?.slice(0, 80));
	else {
		const PNG = cp('pic.png');
		await open(PNG, '#viewer .zpic.ready');
		await page.evaluate(() => { const z = document.querySelector('#viewer .zpic'); z._key({ key: '+', preventDefault() {} }); z._key({ key: '+', preventDefault() {} }); });
		await sleep(400);
		await page.evaluate(() => { const z = document.querySelector('#viewer .zpic'); z.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, deltaY: 80, bubbles: true, cancelable: true })); });
		await sleep(300);
		const centre = (p) => p.evaluate(() => { const st = document.querySelector('#viewer .zpic')._state(); return { s: +st.s.toFixed(2), u: +((st.bw / 2 - st.tx) / (st.iw * st.s)).toFixed(3), v: +((st.bh / 2 - st.ty) / (st.ih * st.s)).toFixed(3) }; });
		const b = await centre(page);
		tab = await popOut('#viewer .zpic.ready'); await sleep(300);
		const a = await centre(tab);
		check(`${label}: picture popped out: the same zoom from fit and the same point in the middle`, b.s > 2 && a.s === b.s && Math.abs(a.u - b.u) < 0.02 && Math.abs(a.v - b.v) < 0.02 && (b.u !== 0.5 || b.v !== 0.5), JSON.stringify([b, a]));
		await tab.close();
		// at fit: nothing handed over, the new tab shows it fitted
		await page.evaluate(() => document.querySelector('#viewer .zpic .zfit').click()); await sleep(300);
		tab = await popOut('#viewer .zpic.ready'); await sleep(300);
		const z = await tab.evaluate(() => document.querySelector('#viewer .zpic')._state().s);
		check(`${label}: picture at fit popped out: fitted`, Math.abs(z - 1) < 0.01, String(z));
		await tab.close();
	}

	// ---- the handoff is taken once ----
	const left = await page.evaluate(() => localStorage.getItem('file-handoff'));
	check(`${label}: no handoff left behind once taken`, left == null, String(left).slice(0, 120));
	await c.close();
}

try {
	await run('desktop', { width: 1280, height: 800 });
	await run('phone', { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
rmSync(F, { recursive: true, force: true });
summary();
