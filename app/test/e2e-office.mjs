// node test/e2e-office.mjs [port] — Word/Excel/PowerPoint previews (Ben, 2026-12-02) in a real browser, desktop and phone. The page
// runs against a SCRIPTED chat (as e2e-inline.mjs) whose /api/file goes to a THROWAWAY instance of this checkout's server
// (test/instance.sh, started and stopped here), so LibreOffice really converts the fixtures in test/fixtures/office/.
// Checks: in a finished reply, a .docx/.pptx shows its pages as pictures under a DOCX/PPTX header ("2 pages", "3 slides"), a .xlsx
// its tables in a sandboxed frame, a file too big to convert says so; in the viewer the docx is zoomable page pictures and the xlsx
// a frame of tables (allowing no script), and the too-big file says why with Download. Needs soffice and bwrap (the maintainer's server has both).
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdtempSync, copyFileSync, rmSync, closeSync, openSync, ftruncateSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { launch, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3993;
const SID = '11111111-2222-4333-8444-777777777777';
const INSTANCE = path.join(import.meta.dirname, 'instance.sh');

// the files, in a folder of their own under /tmp (the viewer may open /tmp)
const F = mkdtempSync(path.join(os.tmpdir(), 'office-e2e-'));
for (const f of ['doc.docx', 'deck.pptx', 'sheet.xlsx']) copyFileSync(path.join(import.meta.dirname, 'fixtures', 'office', f), path.join(F, f));
{ const fd = openSync(path.join(F, 'huge.pptx'), 'w'); ftruncateSync(fd, (40 << 20) + 1); closeSync(fd); } // sparse: over the 40 MB cap

const started = spawnSync('bash', [INSTANCE, 'start'], { encoding: 'utf8' });
const env = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
if (!env.BASE || !env.D) { console.error('could not start a throwaway instance:', started.stderr); process.exitCode = 1; throw new Error('no instance'); }

const status = { id: SID, cwd: F, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Office test', since: null, activity: null };
let seq = 0; const subs = new Set(), sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Office', models: [] })}\n\n`);
		for (const l of sent) res.write(l);
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/file') { // the real server's answer, headers (CSP, encoding) and all
		const r = await fetch(new URL(req.url, env.BASE), { headers: { 'accept-encoding': 'identity' } });
		const h = {}; for (const k of ['content-type', 'content-security-policy', 'x-content-type-options', 'content-disposition', 'cache-control']) if (r.headers.get(k)) h[k] = r.headers.get(k);
		res.writeHead(r.status, h); return res.end(Buffer.from(await r.arrayBuffer()));
	}
	if (p === '/api/files/check') return json(200, { states: {} });
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p === '/api/prefs') return json(200, {});
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' };
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const REPLY = [
	'Here are the files:',
	'',
	`- the report [doc.docx](${F}/doc.docx)`,
	`- the slides [deck.pptx](${F}/deck.pptx)`,
	`- the numbers [sheet.xlsx](${F}/sheet.xlsx)`,
	`- a big one [huge.pptx](${F}/huge.pptx)`,
].join('\n');
const browser = await launch();
const errors = [];
const loaded = (loc) => loc.evaluateAll((ims) => ims.filter((i) => i.complete && i.naturalWidth > 0).length);
const sheetText = async (page, sel) => { const h = await page.$(sel); const fr = h && (await h.contentFrame()); return fr ? fr.evaluate(() => document.body.innerText).catch(() => '') : ''; };

async function run(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) { push({ t: 'user', uuid: 'u1', text: 'show me' }); push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }); }
	await page.waitForSelector('#log .inlpdfbox', { timeout: 20000 });
	await page.waitForFunction(() => document.querySelectorAll('#log .inlpdfbox').length >= 3 && document.querySelector('#log .inlsheet'), null, { timeout: 20000 }).catch(() => {});
	const boxes = await page.$$eval('#log .inlpdfbox', (ds) => ds.map((d) => [d.querySelector('.fi').textContent, d.querySelector('.fn').textContent, d.querySelector('summary .sub').textContent]));
	check(`${label}: docx, pptx and xlsx each get a preview with their own label`, JSON.stringify(boxes) === JSON.stringify([['DOCX', 'doc.docx', '2 pages'], ['PPTX', 'deck.pptx', '3 slides'], ['XLSX', 'sheet.xlsx', 'spreadsheet']]), JSON.stringify(boxes));
	const pics = page.locator('#log .inlpdfbox img.inlpage');
	await page.waitForFunction(() => [...document.querySelectorAll('#log .inlpdfbox img.inlpage')].filter((i) => i.complete && i.naturalWidth).length >= 4, null, { timeout: 15000 }).catch(() => {});
	check(`${label}: the first pages of the docx and the pptx show as pictures`, (await loaded(pics)) >= 4, `${await loaded(pics)} of ${await pics.count()}`);
	const w = await page.$eval('#log .inlpdfbox img.inlpage', (i) => [i.getBoundingClientRect().width, i.closest('.inlpdfbox').getBoundingClientRect().width]);
	check(`${label}: a page fits the reply's width`, w[0] > 100 && w[0] <= w[1] + 1, JSON.stringify(w));
	let txt = ''; for (let i = 0; i < 40 && !/Numbers/.test(txt); i++) { txt = await sheetText(page, '#log .inlsheet'); if (!/Numbers/.test(txt)) await sleep(250); }
	check(`${label}: the xlsx shows its tables inline`, /Numbers/.test(txt) && /North/.test(txt), txt.slice(0, 120));
	check(`${label}: the inline sheet frame allows no script`, (await page.$eval('#log .inlsheet', (f) => f.getAttribute('sandbox'))) === 'allow-popups allow-popups-to-escape-sandbox');
	const big = await page.locator('#log .inl', { hasText: 'huge.pptx' }).innerText().catch(() => '');
	check(`${label}: the file over the cap says it is too big`, /too big/.test(big), big);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/office-inline-${label}.png` });

	// the viewer: docx as zoomable page pictures
	await page.locator('#log .inlpdfbox', { hasText: 'doc.docx' }).locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) .zdoc img.zpg', { timeout: 10000 });
	await page.waitForFunction(() => [...document.querySelectorAll('#viewer .zpg')].filter((i) => i.complete && i.naturalWidth).length >= 2, null, { timeout: 15000 }).catch(() => {});
	check(`${label}: the viewer shows the docx's 2 pages as pictures`, (await page.locator('#viewer .zpg').count()) === 2 && (await loaded(page.locator('#viewer .zpg'))) === 2);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/office-viewer-docx-${label}.png` });
	await page.keyboard.press('Escape'); await sleep(300);

	// the viewer: xlsx as a frame of tables
	await page.locator('#log .inlpdfbox', { hasText: 'sheet.xlsx' }).locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) iframe.vsheet', { timeout: 10000 });
	txt = ''; for (let i = 0; i < 40 && !/Second/.test(txt); i++) { txt = await sheetText(page, '#viewer iframe.vsheet'); if (!/Second/.test(txt)) await sleep(250); }
	check(`${label}: the viewer shows the xlsx's sheets`, /Numbers/.test(txt) && /Second/.test(txt), txt.slice(0, 120));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/office-viewer-xlsx-${label}.png` });
	await page.keyboard.press('Escape'); await sleep(300);

	// the viewer: too big says why
	await page.locator('#log .inl', { hasText: 'huge.pptx' }).locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) .vmsg >> text=No preview', { timeout: 10000 }).catch(() => {}); // not the "Loading…" .vmsg before it
	const msg = await page.locator('#viewer .vmsg').innerText();
	check(`${label}: the viewer says why there is no preview, and points at Download`, /No preview/.test(msg) && /too big/.test(msg) && /Download/.test(msg), msg);
	await page.close();
}

try {
	await run('desktop', { width: 1300, height: 900 });
	await run('phone', { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
spawnSync('bash', [INSTANCE, 'stop', env.D], { stdio: 'ignore' });
rmSync(F, { recursive: true, force: true });
summary();
