// node test/e2e-md-inline.mjs [port] — Inline previews in the viewer's rendered Markdown (initMdInline in js/viewer-split.js; Ben,
// 2026-12-09: "can linked files be previewed inline in markdown viewer. make it toggleable"). Off by default: links only. The header
// switch turns them on for every Markdown file in this browser (localStorage md-inline): a picture (also a path with spaces) at the
// column's width, a PDF as its first page, other Markdown and code as folded rows (paths in code count here, unlike the chat), a
// missing file's row dropped; each preview folds on its own; kept after a reload; a viewer tab of its own follows the switch and
// repaints when another tab flips it; a live redraw keeps the picture element; the outline leaves a preview's headings out; the
// chat's own previews are unchanged. Phone: the same, pictures fit the narrow column.
// Scripted backend like e2e-md-zoom.mjs; WEBKIT_EXE=<pw_run.sh> adds WebKit desktop. VENDOR_MODULES=~/.local/opt/build/app/node_modules when the checkout has none.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { launch, webkit, check, summary, sleep, waitFor } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3994;
const SID = '11111111-2222-4333-8444-777777777777';
const DIR = '/tmp/mdi', DOC = `${DIR}/doc.md`, OTHER = `${DIR}/other.md`, SHOT = `${DIR}/shot.png`, SPACED = `${DIR}/My Shot.png`, PDF = `${DIR}/report.pdf`, CODE = `${DIR}/app.mjs`, MISSING = `${DIR}/missing.md`;
// a real PNG (w x h, one colour), so the browser decodes it and lays it out at its size
function png(w, h, rgb) {
	const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
	const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), c = Buffer.alloc(4); len.writeUInt32BE(data.length); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
	const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
	const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => rgb[i % 3])]);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = png(1600, 500, [40, 120, 200]), PAGE = png(600, 800, [250, 250, 250]);
const DOC0 = `# The doc\n\nA picture: [shot](${SHOT}) and one with spaces: \`${SPACED}\`.\n\n## Files\n\n- the report [report](${PDF})\n- other notes \`${OTHER}\`\n- the code \`${CODE}\`\n- gone [missing](${MISSING})\n\n## End\n\nLast words.\n`;
let docText = DOC0, docMtime = 1;
const OTHER_TEXT = '# Other heading\n\nOther body text.\n\n## Other sub\n\nMore.\n';
const status = { id: SID, cwd: DIR, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Inline previews test', since: null, activity: null };
let seq = 0; const subs = new Set(); const sent = []; const hits = { pdfPage: 0, check: 0 };
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, b) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Mdi', models: [] })}\n\n`);
		for (const l of sent) res.write(l);
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/files/check') {
		hits.check++; const b = await body(req), paths = b.paths || [];
		return json(200, { states: Object.fromEntries(paths.map((x) => [x, x === MISSING || !('session' in b) ? { ok: false, why: 'not found', status: 404 } : { ok: true, size: x === DOC ? docText.length : 10, mtime: x === DOC ? docMtime : 1 }])) });
	}
	if (p === '/api/file') {
		const fp = url.searchParams.get('path');
		if (url.searchParams.get('page')) { hits.pdfPage++; res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PAGE); }
		if (url.searchParams.get('raw')) {
			if (fp === SHOT || fp === SPACED) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
			res.writeHead(404); return res.end();
		}
		if (fp === MISSING) return json(404, { error: 'not found' });
		if (fp === PDF) return json(200, { path: fp, name: 'report.pdf', size: 9000, mtime: 1, kind: 'pdf', pages: 3 });
		if (fp === CODE) return json(200, { path: fp, name: 'app.mjs', size: 40, mtime: 1, kind: 'text', lang: 'javascript', text: 'export const a = 1;\nexport const b = 2;\n' });
		if (fp === OTHER) return json(200, { path: fp, name: 'other.md', size: OTHER_TEXT.length, mtime: 1, kind: 'markdown', text: OTHER_TEXT });
		if (fp === DOC) return json(200, { path: fp, name: 'doc.md', size: docText.length, mtime: docMtime, kind: 'markdown', text: docText });
		return json(404, { error: 'not found' });
	}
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

function script() {
	push({ t: 'user', uuid: 'u1', text: 'the doc please' });
	push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: `Here: \`${DOC}\`, and the notes \`${OTHER}\` (a path in code: no preview in the chat). A [picture](${SHOT}).` }] });
	push({ t: 'result', uuid: 'res1' });
}

const errors = [];
// window.open recorded and answered with a stand-in (as e2e-open-window.mjs)
const STUB = () => { window.__opens = []; window.open = (u, n, f) => { window.__opens.push({ u, n, f: f || '' }); return { closed: true, focus() {} }; }; };
async function open(browser, label, viewport) {
	const context = await browser.newContext({ viewport });
	const page = await context.newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) script();
	await page.waitForSelector('#log code.fileref', { timeout: 8000 });
	await sleep(400);
	return { page, context };
}
async function openDoc(page) {
	await page.locator(`#log code.fileref[data-fp="${DOC}"]`).first().click();
	await page.waitForSelector('#viewer .vmd .prose p', { timeout: 5000 });
	await sleep(250);
}
const state = (page) => page.evaluate(() => {
	const v = document.querySelector('#viewer .vmd'), prose = v?.querySelector(':scope > .prose'), b = document.querySelector('#viewer .vinlbtn');
	const pics = [...(prose?.querySelectorAll('.inl-image') || [])].map((x) => { const img = x.querySelector('img'); return { path: x.dataset.inl, loaded: Boolean(img?.complete && img.naturalWidth), w: img ? Math.round(img.getBoundingClientRect().width) : 0, folded: x.classList.contains('folded') }; });
	const cs = prose ? getComputedStyle(prose) : null, col = prose ? prose.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) : 0;
	return { btn: b ? { pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label'), title: b.title } : null, n: prose?.querySelectorAll('.inl').length ?? -1, pics, col: Math.round(col),
		pdfPages: prose?.querySelectorAll('.inlpdfbox img.inlpage').length ?? 0, docs: [...(prose?.querySelectorAll('details.inldoc') || [])].map((d) => ({ path: d.dataset.inl, open: d.open, code: d.classList.contains('inlcode') })),
		pref: localStorage.getItem('md-inline'), chatInl: document.querySelectorAll('#log .inl').length, chatDocs: document.querySelectorAll('#log details.inldoc').length, outline: [...document.querySelectorAll('#viewer .otoc .oti')].map((x) => x.textContent.trim()) };
});

async function run(browser, label, viewport) {
	docText = DOC0; docMtime++;
	const { page, context } = await open(browser, label, viewport);
	await openDoc(page);
	let s = await state(page);
	check(`${label}: off by default: a switch in the header, no previews`, s.btn && s.btn.pressed === 'false' && s.btn.label === 'Inline previews' && s.n === 0 && s.pref === null, JSON.stringify(s));
	check(`${label}: the chat's own previews are unchanged (its picture; a path in code to a .md gets none there)`, s.chatInl === 1 && s.chatDocs === 0, JSON.stringify([s.chatInl, s.chatDocs]));
	await page.locator('#viewer .vinlbtn').click();
	await waitFor(() => state(page).then((x) => x.pics.length === 2 && x.pics.every((p) => p.loaded) && x.pdfPages === 1), { timeout: 6000 }).catch(() => {});
	await waitFor(() => state(page).then((x) => !x.docs.some((d) => d.path === MISSING)), { timeout: 3000 }).catch(() => {});
	s = await state(page);
	check(`${label}: on: the switch is pressed and remembered in this browser`, s.btn.pressed === 'true' && s.pref === '1', JSON.stringify(s.btn));
	check(`${label}: both pictures (one path with spaces) load at the column's width`, s.pics.length === 2 && s.pics.every((p) => p.loaded && Math.abs(p.w - s.col) <= 3) && s.pics.some((p) => p.path === SPACED), JSON.stringify({ pics: s.pics, col: s.col }));
	check(`${label}: the PDF shows its first page only`, s.pdfPages === 1, String(s.pdfPages));
	check(`${label}: the other Markdown and the code (paths in code) are folded rows; the missing file's row is dropped`, s.docs.length === 2 && s.docs.some((d) => d.path === OTHER && !d.open && !d.code) && s.docs.some((d) => d.path === CODE && d.code && !d.open), JSON.stringify(s.docs));
	check(`${label}: the switch keeps focus after it repaints`, await page.evaluate(() => document.activeElement?.classList.contains('vinlbtn')));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdinline-${label}-on.png` });
	// ⌘-click (⌃-click off a Mac) or a middle click on a preview opens that file's viewer in a window of its own (js/shell.js inlTarget; Ben,
	// 2026-12-09: "cmd click on inline previews should open in new window"); the viewer here stays on the document
	await page.evaluate(STUB);
	await page.locator('#viewer .vmd .inl-image img').first().click({ modifiers: ['Meta'] }); await sleep(150);
	await page.locator('#viewer .vmd .inlpdfbox img.inlpage').first().click({ modifiers: ['Control'] }); await sleep(150);
	await page.locator(`#viewer .vmd details.inlcode > summary`).click({ button: 'middle' }); await sleep(150);
	let opens = await page.evaluate(() => window.__opens.map((o) => [o.u, /popup=yes/.test(o.f)]));
	const want = [SHOT, PDF, CODE].map((f) => ['/#/view?p=' + encodeURIComponent(f), true]);
	check(`${label}: ⌘-click a picture, ⌃-click a PDF page, middle-click a code row: each opens its file's viewer in a new window`, JSON.stringify(opens) === JSON.stringify(want), JSON.stringify(opens));
	s = await state(page);
	check(`${label}: ... and the viewer stays on the document, the code row stays folded`, (await page.evaluate(() => document.querySelector('#viewer .vpath')?.textContent)).endsWith('doc.md') && s.docs.every((d) => !d.open) && s.pics.length === 2, JSON.stringify(s.docs));
	// each preview folds on its own; the Markdown excerpt opens; its headings stay out of the outline
	await page.locator('#viewer .vmd .inl-image .inlbar-t').first().click(); await sleep(150);
	s = await state(page);
	check(`${label}: a picture folds on its own`, s.pics.filter((p) => p.folded).length === 1, JSON.stringify(s.pics));
	await page.locator('#viewer .vmd .inl-image .inlbar-t').first().click(); await sleep(100);
	await page.locator(`#viewer .vmd details.inldoc[data-inl="${OTHER}"] > summary`).click();
	await page.waitForSelector(`#viewer .vmd details.inldoc[data-inl="${OTHER}"] .inlbody h1`, { timeout: 4000 }).catch(() => {});
	const excerpt = await page.evaluate((o) => document.querySelector(`#viewer .vmd details.inldoc[data-inl="${o}"] .inlbody`)?.textContent || '', OTHER);
	check(`${label}: the other Markdown opens as an excerpt`, excerpt.includes('Other body text'), excerpt.slice(0, 80));
	if (await page.locator('#viewer .vtocbtn').count()) {
		await page.locator('#viewer .vtocbtn').click(); await sleep(300);
		// a redraw rebuilds the outline with the excerpt open (it was opened before, so it opens again)
		docMtime++; docText = docText.replace('Last words.', 'Last words, changed.');
		const redrawn = await waitFor(() => page.evaluate(() => Boolean(document.querySelector('#viewer .vlive'))), { timeout: 6000 }).then(Boolean);
		check(`${label}: the file changed on disk: the viewer redraws`, redrawn);
		await sleep(400);
		s = await state(page);
		check(`${label}: the outline lists the file's headings, not a preview's`, s.outline.includes('The doc') && s.outline.includes('End') && !s.outline.some((t) => t.startsWith('Other')), JSON.stringify(s.outline));
		await page.locator('#viewer .vtocbtn').click(); await sleep(200);
	}
	// a live redraw keeps the picture element (calmSwap reuses unchanged blocks, previews included)
	await page.evaluate(() => { window.__pic = document.querySelector('#viewer .vmd .inl-image img'); });
	docMtime++; docText = docText.replace('Last words', 'Final words');
	const redrew = await waitFor(() => page.evaluate(() => document.querySelector('#viewer .vmd .prose')?.textContent.includes('Final words')), { timeout: 6000 }).then(Boolean);
	const same = redrew && await page.evaluate(() => window.__pic && window.__pic === document.querySelector('#viewer .vmd .inl-image img') && window.__pic.isConnected);
	check(`${label}: a live redraw keeps the picture (no reload of it)`, same);
	// kept after a reload
	await page.reload(); await page.waitForSelector('#log code.fileref', { timeout: 8000 }); await sleep(400);
	if (!(await page.locator('#viewer .vmd .prose p').count())) await openDoc(page);
	await waitFor(() => state(page).then((x) => x.pics.length === 2), { timeout: 5000 }).catch(() => {});
	s = await state(page);
	check(`${label}: still on after a reload`, s.btn?.pressed === 'true' && s.pics.length === 2, JSON.stringify(s.btn));
	// a viewer tab of its own (the pop-out) follows the switch, and repaints when this tab flips it
	const tab = await context.newPage();
	tab.on('pageerror', (e) => errors.push(`${label} tab pageerror: ${e.message}`));
	await tab.goto(`http://127.0.0.1:${PORT}/#/view?p=${encodeURIComponent(DOC)}`);
	await tab.waitForSelector('#viewer .vmd .prose p', { timeout: 8000 });
	await waitFor(() => state(tab).then((x) => x.pics.length === 2), { timeout: 5000 }).catch(() => {});
	let t = await state(tab);
	check(`${label}: the viewer's own tab shows the previews too`, t.btn?.pressed === 'true' && t.pics.length === 2, JSON.stringify(t.btn));
	await page.bringToFront(); await page.locator('#viewer .vinlbtn').click(); await sleep(300);
	s = await state(page);
	check(`${label}: off again: plain links, remembered`, s.n === 0 && s.btn.pressed === 'false' && s.pref === '0', JSON.stringify(s));
	await waitFor(() => state(tab).then((x) => x.n === 0), { timeout: 4000 }).catch(() => {});
	t = await state(tab);
	check(`${label}: the other tab follows the switch`, t.n === 0 && t.btn?.pressed === 'false', JSON.stringify(t));
	await tab.close();
	// the chat's own previews: ⌘-click, ⌃-click and middle click open a window; a plain click opens the viewer here, as before
	await page.keyboard.press('Escape'); await sleep(300);
	await page.evaluate(STUB);
	const chatPic = page.locator('#log .inl-image img').first();
	await chatPic.scrollIntoViewIfNeeded();
	await chatPic.click({ modifiers: ['Meta'] }); await sleep(150);
	await chatPic.click({ modifiers: ['Control'] }); await sleep(150);
	await chatPic.click({ button: 'middle' }); await sleep(150);
	opens = await page.evaluate(() => window.__opens.map((o) => o.u));
	const viewerShut = await page.evaluate(() => document.getElementById('viewer')?.hidden !== false);
	check(`${label}: in the chat, ⌘/⌃/middle-click on a previewed picture open its viewer in a new window, not here`, opens.length === 3 && opens.every((u) => u === '/#/view?p=' + encodeURIComponent(SHOT)) && viewerShut, JSON.stringify({ opens, viewerShut }));
	await chatPic.click(); await sleep(400);
	const here = await page.evaluate(() => ({ opens: window.__opens.length, path: document.querySelector('#viewer .vpath')?.textContent || '' }));
	check(`${label}: a plain click still opens the viewer in place`, here.opens === 3 && here.path.endsWith('shot.png'), JSON.stringify(here));
	await context.close();
}

if (process.env.MDI_SERVE) { script(); console.log(`serving the scripted backend on ${PORT} (MDI_SERVE: no browsers; for the iOS Simulator)`); await new Promise(() => {}); }
try {
	const cr = await launch();
	await run(cr, 'chromium-desktop', { width: 1300, height: 900 });
	await run(cr, 'chromium-phone', { width: 393, height: 852 });
	await cr.close();
	if (process.env.WEBKIT_EXE) {
		const wk = await webkit.launch({ executablePath: process.env.WEBKIT_EXE });
		await run(wk, 'webkit-desktop', { width: 1300, height: 900 });
		await run(wk, 'webkit-phone', { width: 393, height: 852 });
		await wk.close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
server.close();
summary();
