// node test/e2e-live-calm.mjs: a live redraw of the viewer does not flash and shows what changed (Ben, 2026-12-04: "can we make the
// refresh flicker less", then "it should at least not jump around. maybe a nice animation or shine or visual indication that the
// page was updated"; calmSwap in public/js/viewer-split.js). Starts a THROWAWAY instance (test/instance.sh) on a scratch folder,
// opens the viewer tab (#/view?p=) and changes files on disk, on desktop and phone:
// Markdown: a picture and a table that did not change are the same elements afterwards (nothing loads again); the changed paragraph
// shines (.vchg), the others do not; in a list only the changed item; a rewrite fades in as a whole (.vfresh); the "Updated" mark
// floats (the header's buttons do not move), goes once faded and, with the change out of view, is a button that scrolls to it; a
// block holding a heading (a quote) is never kept from before (the outline holds the new heading).
// The source view: a band over the changed lines. A PDF: no page is ever put in without a picture (the old one shows until the new
// one has loaded). Needs soffice (makes the PDF, with a profile of its own).
import { writeFileSync, readFileSync, mkdtempSync, rmSync, utimesSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep, waitFor } from './lib/browser.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const F = mkdtempSync(path.join(process.env.SMOKE_TMP || os.tmpdir(), 'calm-e2e-'));
const started = spawnSync('bash', [INSTANCE, 'start', `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }
const BASE = env.BASE;

copyFileSync(path.join(import.meta.dirname, '..', 'public', 'icon-192.png'), path.join(F, 'pic.png'));
const para = (i, extra = '') => `Paragraph ${i}${extra} with enough words in it to wrap across the width of the text column at least once on a phone, and more.`;
const mdDoc = (o = {}) => [`# Plan`, `![the picture](pic.png)`, `> ## A note\n>\n> inside a quote`, para(1), `| a | b |\n|---|---|\n| 1 | 2 |`, para(2, o.p2 || ''), `- item one\n- item two${o.li || ''}\n- item three`,
	...Array.from({ length: 40 }, (_, i) => `## Part ${i}\n\n${para(10 + i, i === 35 ? o.far || '' : '')}`)].join('\n\n') + '\n';
writeFileSync(path.join(F, 'long.txt'), Array.from({ length: 300 }, (_, i) => `Line ${i + 1} of the long text document.`).join('\n'));
const conv = spawnSync('soffice', [`-env:UserInstallation=file://${F}/lo-profile`, '--headless', '--convert-to', 'pdf', '--outdir', F, path.join(F, 'long.txt')], { encoding: 'utf8', timeout: 90_000 });

const browser = await launch();
const errors = [];
async function run(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
	const open = async (f, sel) => { await page.goto(`${BASE}/#/view?p=${encodeURIComponent(f)}`); await page.waitForSelector(sel, { timeout: 10000 }); await sleep(500); await page.evaluate(() => { window.__upd = 0; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('vfloat')) window.__upd++; }).observe(document.querySelector('#viewer'), { childList: true, subtree: true }); }); };
	let n = 0;
	const redrawn = async () => { n++; const ok = await waitFor(() => page.evaluate((k) => window.__upd >= k, n), { timeout: 8000 }); await sleep(150); return ok; };

	// ---- Markdown ----
	const MD = path.join(F, `plan-${label}.md`); writeFileSync(MD, mdDoc());
	await open(MD, '#viewer .vmd img'); n = 0;
	await waitFor(() => page.evaluate(() => document.querySelector('#viewer .vmd img').complete));
	await page.evaluate(() => { window.__img = document.querySelector('#viewer .vmd img'); window.__tbl = document.querySelector('#viewer .vmd .tblbox'); window.__bq = document.querySelector('#viewer .vmd blockquote'); window.__raw = [...document.querySelectorAll('#viewer .view-head a.vbtn')].map((a) => Math.round(a.getBoundingClientRect().left)).join(','); });
	writeFileSync(MD, mdDoc({ p2: ' (edited)' }));
	check(`${label}: Markdown, an edit is redrawn`, await redrawn());
	let st = await page.evaluate(() => ({
		img: document.querySelector('#viewer .vmd img') === window.__img, tbl: document.querySelector('#viewer .vmd .tblbox') === window.__tbl,
		chg: [...document.querySelectorAll('#viewer .vchg')].map((e) => e.textContent.slice(0, 30)),
		raw: [...document.querySelectorAll('#viewer .view-head a.vbtn')].map((a) => Math.round(a.getBoundingClientRect().left)).join(','), was: window.__raw,
		pill: document.querySelector('#viewer > .vfloat')?.textContent, inHead: Boolean(document.querySelector('#viewer .view-head .vlive:not(.vgone)')),
	}));
	check(`${label}: Markdown, the picture and the table that did not change are the same elements (nothing loads again)`, st.img && st.tbl, JSON.stringify(st));
	check(`${label}: Markdown, only the changed paragraph shines`, st.chg.length === 1 && st.chg[0].includes('Paragraph 2 (edited)'), JSON.stringify(st.chg));
	check(`${label}: the "Updated" mark floats under the header and the header's buttons do not move`, /^Updated \d+ · \d\d:\d\d$/.test(st.pill) && !st.inHead && st.raw === st.was, JSON.stringify(st));
	check(`${label}: a block holding a heading is the new one (the outline holds its heading)`, await page.evaluate(() => document.querySelector('#viewer .vmd blockquote') !== window.__bq && document.querySelector('#viewer .vmd blockquote h2').isConnected));
	await sleep(2800);
	check(`${label}: the shine and the "Updated" mark are gone after they fade`, await page.evaluate(() => !document.querySelector('#viewer .vchg') && !document.querySelector('#viewer > .vfloat')));
	writeFileSync(MD, mdDoc({ p2: ' (edited)', li: ' (changed)' }));
	await redrawn();
	st = await page.evaluate(() => [...document.querySelectorAll('#viewer .vchg')].map((e) => e.tagName + ':' + e.textContent.slice(0, 30)));
	check(`${label}: Markdown, in a list only the changed item shines`, st.length === 1 && st[0] === 'LI:item two (changed)', JSON.stringify(st));
	// a change out of view: the mark is a button that goes to it
	await page.evaluate(() => { document.querySelector('#viewer .view-body').scrollTop = 0; }); await sleep(200);
	writeFileSync(MD, mdDoc({ p2: ' (edited)', li: ' (changed)', far: ' (far below)' }));
	await redrawn();
	const pill = await page.evaluate(() => { const p = document.querySelector('#viewer > .vfloat'); return { tag: p?.tagName, text: p?.textContent }; });
	check(`${label}: a change out of view: the mark is a button "Updated ↓"`, pill.tag === 'BUTTON' && /^Updated \d+ · \d\d:\d\d ↓$/.test(pill.text), JSON.stringify(pill));
	await page.click('#viewer > .vfloat'); await sleep(900);
	st = await page.evaluate(() => { const b = document.querySelector('#viewer .view-body').getBoundingClientRect(), e = [...document.querySelectorAll('#viewer .vmd p')].find((p) => p.textContent.includes('far below')), r = e.getBoundingClientRect(); return { seen: r.top >= b.top && r.bottom <= b.bottom, shine: e.classList.contains('vchg') }; });
	check(`${label}: …which scrolls the change into view and shines it again`, st.seen && st.shine, JSON.stringify(st));
	// a rewrite: the whole text fades in, no shine on every block
	writeFileSync(MD, mdDoc().replace(/Paragraph/g, 'Section').replace(/Part/g, 'Chapter'));
	await redrawn();
	st = await page.evaluate(() => ({ fresh: Boolean(document.querySelector('#viewer .vmd.vfresh')), chg: document.querySelectorAll('#viewer .vchg').length }));
	check(`${label}: Markdown rewritten: the whole text fades in softly instead of shining every block`, st.fresh && st.chg === 0, JSON.stringify(st));

	// ---- the source view ----
	const JS = path.join(F, `code-${label}.js`);
	const code = (k) => Array.from({ length: 200 }, (_, i) => (i === 40 && k ? `const changed = ${k};` : `const v${i} = ${i};`)).join('\n') + '\n';
	writeFileSync(JS, code(0)); await open(JS, '#viewer pre.vsrc'); n = 0;
	await page.evaluate(() => { document.querySelector('#viewer .view-body').scrollTop = 600; }); await sleep(200);
	writeFileSync(JS, code(1)); await redrawn();
	st = await page.evaluate(() => { const b = document.querySelector('#viewer .vchgl'), p = document.querySelector('#viewer pre.vsrc'); if (!b) return null; const lh = parseFloat(getComputedStyle(p).lineHeight); return { line: Math.round((b.getBoundingClientRect().top - p.getBoundingClientRect().top) / lh), lines: Math.round(b.getBoundingClientRect().height / lh) }; });
	check(`${label}: source view, a band over the changed line`, st && st.line === 40 && st.lines === 1, JSON.stringify(st));

	// ---- a PDF ----
	if (conv.status !== 0) check(`${label}: PDF (soffice could not make one)`, false, conv.stderr?.slice(0, 120));
	else {
		const PDF = path.join(F, `long-${label}.pdf`); copyFileSync(path.join(F, 'long.pdf'), PDF);
		await open(PDF, '#viewer .zdoc .zpg'); n = 0;
		await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#viewer .zpg')].slice(0, 2).every((i) => i.complete && i.naturalWidth)), { timeout: 8000 });
		await page.evaluate(() => { window.__blank = 0; new MutationObserver((ms) => { for (const m of ms) for (const nd of m.addedNodes) for (const im of nd.querySelectorAll?.('.zpg') || []) if (!im.getAttribute('src') && im === im.closest('.zcol')?.querySelector('.zpg')) window.__blank++; }).observe(document.querySelector('#viewer .view-body'), { childList: true, subtree: true }); });
		const oldV = await page.evaluate(() => /[?&]v=(\d+)/.exec(document.querySelector('#viewer .zpg').currentSrc)?.[1]);
		const t = new Date(Date.now() + 3000); utimesSync(PDF, t, t);
		await redrawn();
		const fresh = await waitFor(() => page.evaluate((v) => { const im = document.querySelector('#viewer .zpg'); return im.complete && im.naturalWidth > 0 && !im.currentSrc.includes('&v=' + v + '&'); }, oldV), { timeout: 8000 });
		st = await page.evaluate(() => ({ blank: window.__blank, src: document.querySelector('#viewer .zpg').currentSrc.replace(/^.*\?/, '') }));
		check(`${label}: PDF, the first page is never put in without a picture, and the new one takes its place`, st.blank === 0 && fresh, JSON.stringify(st));
	}
	await page.close();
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
