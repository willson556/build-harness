// node test/e2e-text-layer.mjs — the see-through words over the viewer's PDF / Word page pictures (Ben, 2026-12-07: "why is docx
// viewer highlighting all offset?": a double-click painted the whole page picture blue). Starts a THROWAWAY instance of this
// checkout's server (test/instance.sh) so LibreOffice really converts test/fixtures/office/margins.docx (wide left and top margins,
// two heading levels) and poppler really gives the word boxes; opens it in the standalone viewer (#/view?p=), desktop and phone.
// Checks: the page picture is not selectable and page 1 gets its words; every word's highlight box (a Range over its text, what a
// selection or Find paints) sits on the word's box in the picture within 1.5 px, at fit width, zoomed in (+ +) and out (−); the
// copied text reads in order with spaces and line breaks; a double-click on a word selects that word only (desktop); a select-all copy is the browser's; the
// words hide while a zoom moves; a far page drops its words and gets them back; a copy across pages has a blank line; the same for
// a PDF opened as a PDF. Needs soffice, bwrap and poppler (the maintainer's server has them).
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, ctx, check, summary, sleep, waitFor } from './lib/browser.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const F = mkdtempSync(path.join(os.tmpdir(), 'textlayer-e2e-'));
copyFileSync(path.join(import.meta.dirname, 'fixtures', 'office', 'margins.docx'), path.join(F, 'margins.docx'));

const started = spawnSync('bash', [INSTANCE, 'start'], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }
const browser = await launch();
const errors = [];

// the docx's converted PDF, copied out of the instance's cache, is the plain-PDF case
async function pdfCopy() {
	await fetch(`${env.BASE}/api/file?path=${encodeURIComponent(path.join(F, 'margins.docx'))}`).then((r) => r.json());
	const dir = path.join(env.D, 'data', 'cache', 'office'), pdf = readdirSync(dir).find((f) => f.endsWith('.pdf'));
	copyFileSync(path.join(dir, pdf), path.join(F, 'margins.pdf'));
	return path.join(F, 'margins.pdf');
}

// the worst distance, in px, between each word's highlight box on page 1 and where the picture draws it (the server's fractions)
const offsets = (page) => page.evaluate(() => {
	const w = document.querySelector('#viewer .zpw'), im = w.querySelector('.zpg'), layer = w.querySelector('.ztl'), ans = layer._ans;
	const r = im.getBoundingClientRect(), spans = [...layer.querySelectorAll('span')], words = ans.lines.flat();
	let worst = 0, at = '';
	spans.forEach((s, i) => {
		const [x0, y0, x1, y1, t] = words[i], rg = document.createRange(), tn = s.firstChild;
		rg.setStart(tn, 0); rg.setEnd(tn, t.length);
		const b = rg.getBoundingClientRect();
		const d = Math.max(Math.abs(b.left - (r.left + x0 * r.width)), Math.abs(b.right - (r.left + x1 * r.width)), Math.abs(b.top - (r.top + y0 * r.height)), Math.abs(b.bottom - (r.top + y1 * r.height)));
		if (d > worst) { worst = d; at = t; }
	});
	return { worst: Math.round(worst * 100) / 100, at, n: spans.length, pageW: Math.round(r.width) };
});

async function run(label, kind, file) {
	const page = await (await ctx(browser, kind)).newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.addInitScript(() => { // keep each layer's answer on it, to compare with what is drawn
		const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (/[?&]text=1/.test(String(a[0]))) r.clone().json().then((j) => { window.__ans ||= {}; window.__ans[/[?&]page=(\d+)/.exec(String(a[0]))[1]] = j; }).catch(() => {}); return r; };
	});
	await page.goto(`${env.BASE}/#/view?p=${encodeURIComponent(file)}`);
	await page.waitForSelector('#viewer .zdoc .zpw .zpg', { timeout: 30000 });
	const got = await waitFor(() => page.evaluate(() => { const l = document.querySelector('#viewer .zpw .ztl'); if (!l || !window.__ans?.['1'] || l.querySelectorAll('span').length < 50) return false; l._ans = window.__ans['1']; return document.querySelector('#viewer .zpg').naturalWidth > 0; }), { timeout: 20000 });
	check(`${label}: page 1 gets its see-through words`, got, String(await page.locator('#viewer .zpw >> nth=0 >> .ztl span').count()));
	if (!got) return;
	const sel = await page.evaluate(() => [getComputedStyle(document.querySelector('#viewer .zpg')).userSelect, getComputedStyle(document.querySelector('#viewer .ztl')).userSelect, getComputedStyle(document.querySelector('#viewer .ztl span')).color]);
	check(`${label}: the picture is not selectable, the words are, and they are invisible`, sel[0] === 'none' && sel[1] !== 'none' && /rgba\(0, 0, 0, 0\)|transparent/.test(sel[2]), JSON.stringify(sel));
	await sleep(300);
	let o = await offsets(page);
	check(`${label}: at fit width every word's highlight sits on the word (within 1.5 px)`, o.worst <= 1.5, JSON.stringify(o));
	const zoom = async (key, times) => { await page.locator('#viewer .zdoc').focus(); for (let i = 0; i < times; i++) await page.keyboard.press(key); await sleep(700); };
	await zoom('=', 2);
	o = await offsets(page);
	check(`${label}: zoomed in (225%) the words still line up`, o.worst <= 1.5 && o.pageW > 1.5 * (kind === 'phone' ? 370 : 1000), JSON.stringify(o));
	await zoom('0', 1); await zoom('-', 1);
	o = await offsets(page);
	check(`${label}: zoomed out the words still line up`, o.worst <= 1.5, JSON.stringify(o));
	await zoom('0', 1);
	const copied = await page.evaluate(() => { // a selection from the middle of "Findings" to the middle of "highlight", copied
		const sp = [...document.querySelectorAll('#viewer .zpw .ztl span')], a = sp.find((x) => x.textContent.startsWith('Findings')), b = sp.find((x) => x.textContent.startsWith('highlight'));
		const rg = document.createRange(); rg.setStart(a.firstChild, 3); rg.setEnd(b.firstChild, 4);
		getSelection().removeAllRanges(); getSelection().addRange(rg);
		const dt = new DataTransfer(); document.querySelector('#viewer .zdoc').dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
		const t = dt.getData('text/plain'); getSelection().removeAllRanges(); return t;
	});
	check(`${label}: a copy reads as the document does (spaces, a line break per line)`, copied === 'dings and Margins\nPart 1.1 high', JSON.stringify(copied));
	if (kind === 'desktop') {
		const b = await page.evaluate(() => { const s = [...document.querySelectorAll('#viewer .zpw .ztl span')].find((x) => x.textContent.trim() === 'highlight'); s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); return [r.left + r.width * 0.3, r.top + r.height / 2]; });
		await page.mouse.dblclick(b[0], b[1]); await sleep(200);
		const picked = await page.evaluate(() => getSelection().toString().trim());
		check(`${label}: a double-click on a word selects that word, not the page`, picked === 'highlight', JSON.stringify(picked));
	}
	const wide = await page.evaluate(() => { // select all, then copy: the browser's own copy, not just the page words
		getSelection().selectAllChildren(document.body);
		const dt = new DataTransfer(), ev = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true });
		document.querySelector('#viewer .zpw .ztl span').dispatchEvent(ev); getSelection().removeAllRanges();
		return [ev.defaultPrevented, dt.getData('text/plain')];
	});
	check(`${label}: a select-all copy is left to the browser`, wide[0] === false && wide[1] === '', JSON.stringify(wide));
	const moving = await page.evaluate(async () => {
		const box = document.querySelector('#viewer .zdoc'); box.focus(); box.dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true }));
		const during = box.classList.contains('zmoving') && getComputedStyle(box.querySelector('.ztl')).display === 'none';
		await new Promise((r) => setTimeout(r, 600)); const after = !box.classList.contains('zmoving') && getComputedStyle(box.querySelector('.ztl')).display !== 'none';
		box.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true })); return [during, after];
	});
	check(`${label}: the words hide while a zoom moves and come back when it settles`, moving[0] && moving[1], JSON.stringify(moving));
	await sleep(600);
	const spans1 = () => page.evaluate(() => document.querySelector('#viewer .zpw .ztl').querySelectorAll('span').length);
	await page.evaluate(() => { const box = document.querySelector('#viewer .zdoc'); box.scrollTop = box.scrollHeight; });
	const dropped = await waitFor(async () => (await spans1()) === 0, { timeout: 4000 });
	const lastFilled = await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#viewer .zpw')].at(-1).querySelectorAll('.ztl span').length), { timeout: 4000 });
	await page.evaluate(() => { document.querySelector('#viewer .zdoc').scrollTop = 0; });
	const back = await waitFor(async () => (await spans1()) > 50, { timeout: 4000 });
	check(`${label}: a page far off screen drops its words and gets them back on return; the last page has its own`, dropped && back && lastFilled > 20, JSON.stringify({ dropped, back, lastFilled }));
	const across = await page.evaluate(async () => { // from the last word of page 1 to the first word of page 2: a blank line between
		const w = [...document.querySelectorAll('#viewer .zpw')]; w[1].scrollIntoView();
		for (let i = 0; i < 40 && !w[1].querySelector('.ztl span'); i++) await new Promise((r) => setTimeout(r, 100));
		const a = [...w[0].querySelectorAll('.ztl span')].at(-1), b = w[1].querySelector('.ztl span'); if (!a || !b) return 'no layer';
		const rg = document.createRange(); rg.setStart(a.firstChild, 0); rg.setEnd(b.firstChild, b.firstChild.length);
		getSelection().removeAllRanges(); getSelection().addRange(rg);
		const dt = new DataTransfer(); document.querySelector('#viewer .zdoc').dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
		getSelection().removeAllRanges(); return [dt.getData('text/plain'), a.textContent.trim(), b.textContent.trim()];
	});
	check(`${label}: a copy across two pages has a blank line between them`, Array.isArray(across) && across[0] === `${across[1]}\n\n${across[2]}`, JSON.stringify(across));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/text-layer-${label}.png` });
	await page.context().close();
}

try {
	const pdf = await pdfCopy();
	await run('desktop docx', 'desktop', path.join(F, 'margins.docx'));
	await run('phone docx', 'phone', path.join(F, 'margins.docx'));
	await run('desktop pdf', 'desktop', pdf);
} finally {
	await browser.close();
	spawnSync('bash', [INSTANCE, 'stop', env.D]);
	rmSync(F, { recursive: true, force: true });
}
check('no page errors', !errors.length, errors.join(' | '));
summary();
