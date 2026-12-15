// node test/e2e-md-zoom.mjs [port] — the viewer's rendered Markdown has a font size of its own (js/md-zoom.js, Ben 2026-12-03):
// desktop ⌘/⌃ + − 0 with the pointer over the viewer (5% a press, 50% to 300%), and with the pointer elsewhere the keys are left to
// the browser's page zoom; ⌃+wheel and Safari gesture events; the % pill; the text near the middle stays in view; remembered per
// file across closing and a reload. The code view (code and text files, Source view; Ben, same day: "the same for code
// previews"): keys, its own size apart from the rendered Markdown's, font + line grid + gutter + highlighted line scale together,
// opening at a line scrolls to it at the stored size; the browser keeps the keys with the viewer closed. Phone: a real two-finger pinch (CDP touch) sizes the
// text, the page itself stays at 1x, one finger still scrolls, swipe-away still closes, the size is remembered.
// Scripted backend like e2e-zoom.mjs; WEBKIT_EXE=<pw_run.sh> adds WebKit desktop. VENDOR_MODULES=~/.local/opt/build/app/node_modules when the checkout has none.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, webkit, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3993;
const SID = '11111111-2222-4333-8444-999999999999';
const NOTES = '/tmp/mdz/notes.md', OTHER = '/tmp/mdz/other.md', PLAIN = '/tmp/mdz/plain.txt', CODE = '/tmp/mdz/app.mjs', FLAT = '/tmp/mdz/flat.md';
const CODE_TEXT = Array.from({ length: 120 }, (_, i) => `export const value${i + 1} = ${i + 1}; // line ${i + 1}${i === 5 ? ' and a long line '.repeat(20) : ''}`).join('\n') + '\n';
const WIDE_TABLE = '| ' + Array.from({ length: 8 }, (_, i) => `Column ${i + 1}`).join(' | ') + ' |\n|' + '---|'.repeat(8) + '\n' + Array.from({ length: 3 }, (_, r) => '| ' + Array.from({ length: 8 }, (_, i) => `row ${r + 1} cell ${i + 1} with some words`).join(' | ') + ' |').join('\n') + '\n';
const MD = '# The notes\n\n' + WIDE_TABLE + '\n' + Array.from({ length: 30 }, (_, i) => `${i % 7 === 3 ? '### Detail ' + (i + 1) + '\n\nA detail.\n\n' : ''}## Section ${i + 1}\n\nParagraph ${i + 1}: ${'lorem ipsum dolor sit amet '.repeat(12)}\n\n${i % 5 === 0 ? '```js\nconst x = ' + i + ';\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n' : ''}`).join('\n');
const status = { id: SID, cwd: '/tmp/mdz', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Markdown zoom test', since: null, activity: null };
let seq = 0; const subs = new Set(); const sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Mdz', models: [] })}\n\n`);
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
	if (p === '/api/file') {
		const at = /^(.*?):(\d+)$/.exec(url.searchParams.get('path')), fp = at ? at[1] : url.searchParams.get('path'), line = at ? Number(at[2]) : 0; // the server splits a :line off (routes/files.mjs)
		if (url.searchParams.get('raw')) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(MD); }
		if (fp === CODE) return json(200, { path: fp, name: 'app.mjs', size: CODE_TEXT.length, mtime: 1, line, end: 0, kind: 'text', lang: 'javascript', text: CODE_TEXT });
		if (fp === FLAT) return json(200, { path: fp, name: 'flat.md', size: 30, mtime: 1, kind: 'markdown', text: 'Just a paragraph, no headings.\n\n###\n\nAn empty heading above (left out of the outline).\n\n| [Item](/tmp/mdz/app.mjs) | Qty | Kind |\n|---|---|---|\n| x | 1,200 | a |\n| y | 30 | b |\n| z | n/a | c |\n' });
		if (fp === PLAIN) return json(200, { path: fp, name: 'plain.txt', size: 20, mtime: 1, kind: 'text', text: 'just some text\n'.repeat(5) });
		return json(200, { path: fp, name: path.basename(fp), size: MD.length, mtime: 1, kind: 'markdown', text: MD });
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
	push({ t: 'user', uuid: 'u1', text: 'notes please' });
	push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: `Notes: \`${NOTES}\`, the other one \`${OTHER}\`, \`${PLAIN}\`, code \`${CODE}\` and at a line \`${CODE}:90\`, flat \`${FLAT}\`.\n\n${'Some reply text to fill the chat. '.repeat(20)}\n\n${WIDE_TABLE}\nA small one:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nFiles:\n\n| Name | Size | Date |\n|---|---|---|\n| beta | 1,200 | 2026-01-03 |\n| alpha | 30 | 2025-12-01 |\n| gamma | 5 |  |\n| Delta | 400 | 2026-02-10 |\n` }] });
	push({ t: 'result', uuid: 'res1' });
}

const errors = [];
const st = (page) => page.evaluate(() => document.querySelector('#viewer .vmd')?._state?.() || null);
const cst = (page) => page.evaluate(() => document.querySelector('#viewer .vcz')?._state?.() || null);
// the code view's geometry: font, line height, gutter vs code height, the highlight against line N
const cgeo = (page) => page.evaluate(() => {
	const src = document.querySelector('#viewer .vcz .vsrc'), gut = document.querySelector('#viewer .vcz .vgut'), hl = document.querySelector('#viewer .vcz .vhl'), b = document.querySelector('#viewer .view-body');
	const cs = getComputedStyle(src), lh = parseFloat(cs.lineHeight), r = src.getBoundingClientRect(), br = b.getBoundingClientRect();
	return { font: parseFloat(cs.fontSize), lh, srcH: r.height, gutH: gut.getBoundingClientRect().height, hlLine: hl ? (hl.getBoundingClientRect().top - r.top) / lh + 1 : null, hlRows: hl ? hl.getBoundingClientRect().height / lh : null, hlInView: hl ? hl.getBoundingClientRect().top > br.top && hl.getBoundingClientRect().bottom < br.bottom : null };
});
const sizes = (page) => page.evaluate(() => {
	const fs = (sel) => { const el = document.querySelector(sel); return el ? parseFloat(getComputedStyle(el).fontSize) : null; };
	const pre = document.querySelector('#viewer .vmd .prose pre'); // zoomed, not a larger font-size: its drawn height
	return { md: fs('#viewer .vmd .prose p'), pre: pre ? pre.getBoundingClientRect().height : null, log: fs('#log .prose p'), root: fs('html') };
});
// the % pill: its own box holds its text (not stretched to nothing by its bar), centred, clear of the pane's right edge
const pillGeo = (page, sel) => page.evaluate((s) => {
	const p = document.querySelector(s), b = document.querySelector('#viewer .view-body'); if (!p || p.hidden) return null;
	const r = p.getBoundingClientRect(), br = b.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(p); const tr = range.getBoundingClientRect();
	return { h: Math.round(r.height), w: Math.round(r.width), textIn: tr.top >= r.top - 0.5 && tr.bottom <= r.bottom + 0.5 && tr.left >= r.left && tr.right <= r.right, centred: Math.abs((tr.left + tr.right) / 2 - (r.left + r.right) / 2) < 1.5 && Math.abs((tr.top + tr.bottom) / 2 - (r.top + r.bottom) / 2) < 2, right: Math.round(br.left + b.clientWidth - r.right), top: Math.round(r.top - br.top) };
}, sel);
const pillOk = (g) => g && g.h >= 24 && g.w >= 50 && g.textIn && g.centred && g.right >= 8 && g.top >= 4 && g.top <= 16;
const pageScale = (page) => page.evaluate(() => window.visualViewport?.scale ?? 1);
// presses a key and says whether the page kept the browser from acting on it (a later capture listener on window sees the outcome)
const press = (page, key) => page.evaluate(() => { window.__kp = null; if (window.__kpFn) removeEventListener('keydown', window.__kpFn, true); window.__kpFn = (e) => { window.__kp = e.defaultPrevented; }; addEventListener('keydown', window.__kpFn, true); }).then(() => page.keyboard.press(key)).then(() => sleep(80)).then(() => page.evaluate(() => window.__kp)); // re-added each time, so it runs after every other capture listener on window

async function open(browser, label, viewport, extra = {}) {
	const context = await browser.newContext({ viewport, ...extra });
	const page = await context.newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) script();
	await page.waitForSelector('#log code.fileref', { timeout: 8000 });
	await sleep(400);
	return page;
}
async function openFile(page, fp) {
	await page.locator(`#log code.fileref[data-fp="${fp}"]`).first().click();
	await page.waitForSelector(/\.(txt|mjs)/.test(fp) ? '#viewer .vcode' : '#viewer .vmd .prose p', { timeout: 5000 });
	await sleep(150);
}
const closeViewer = async (page) => { await page.keyboard.press('Escape'); await sleep(250); };
const center = async (page, sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, sel);

// wide tables (js/md-tables.js): the boxes in the chat or the viewer, and where their tables sit against their pane
const tbls = (page, scope) => page.evaluate((sc) => [...document.querySelectorAll(`${sc} .tblbox`)].map((b) => {
	const pane = b.closest('.vmd') || b.closest('.log'), cs = getComputedStyle(pane), pr = pane.getBoundingClientRect(), tr = b.querySelector('table').getBoundingClientRect(), pe = b.closest('.prose'), pcs = getComputedStyle(pe), pb = pe.getBoundingClientRect(), col = { left: pb.left + parseFloat(pcs.paddingLeft), width: pe.clientWidth - parseFloat(pcs.paddingLeft) - parseFloat(pcs.paddingRight) };
	const left = pr.left + pane.clientLeft + parseFloat(cs.paddingLeft), right = pr.left + pane.clientLeft + pane.clientWidth - parseFloat(cs.paddingRight);
	const btn = b.querySelector('.tblwide');
	const sv = btn.querySelector('svg')?.getBoundingClientRect(), br = btn.getBoundingClientRect();
	return { over: b.classList.contains('over'), btn: btn.offsetParent ? btn.getAttribute('aria-label') : null, icon: btn.offsetParent ? { w: Math.round(br.width), h: Math.round(br.height), text: btn.textContent, centred: Boolean(sv) && Math.abs(sv.left + sv.width / 2 - (br.left + br.width / 2)) < 1 && Math.abs(sv.top + sv.height / 2 - (br.top + br.height / 2)) < 1 } : null, w: Math.round(tr.width), col: Math.round(col.width), l: Math.round(tr.left - left), r: Math.round(right - tr.right), colL: Math.round(col.left - left) };
}), scope);
async function desktop(browser, label) {
	const page = await open(browser, label, { width: 1300, height: 900 });
	// wide tables in the chat: a Wider button on the squeezed table only; pressing it spreads every such table, centred, and is kept
	let tb = await tbls(page, '#log');
	await page.evaluate(() => document.querySelector('#log .tblbox')?.scrollIntoView({ block: 'center' })); await sleep(150);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-tables-chat-before.png` });
	check(`${label} tables: the button is an icon only, centred in a small box`, tb[0]?.icon && tb[0].icon.text === '' && tb[0].icon.centred && tb[0].icon.w === 32 && tb[0].icon.h === 26, JSON.stringify(tb[0]?.icon));
	check(`${label} tables: in the chat the squeezed table has a Wider button, the small one none`, tb.length === 3 && tb[0].over && tb[0].btn === 'Wider tables' && !tb[1].over && tb[1].btn === null && tb[0].w <= tb[0].col + 1, JSON.stringify(tb));
	await page.locator('#log .tblwide').first().click(); await sleep(250);
	tb = await tbls(page, '#log');
	check(`${label} tables: Wider spreads it past the 760 px column, centred in the chat, inside the pane`, tb[0].w > tb[0].col + 100 && tb[0].l >= 0 && tb[0].r >= 0 && Math.abs(tb[0].l - tb[0].r) <= 2 && tb[0].btn === 'Narrower tables' && (await page.evaluate(() => document.documentElement.classList.contains('wide-tables'))), JSON.stringify(tb));
	await page.evaluate(() => document.querySelector('#log .tblbox')?.scrollIntoView({ block: 'center' })); await sleep(150);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-tables-chat.png` });
	check(`${label} tables: the small table is left alone`, !tb[1].over && tb[1].w < tb[1].col, JSON.stringify(tb[1]));
	await page.reload(); await page.waitForSelector('#log code.fileref', { timeout: 8000 }); await sleep(500);
	tb = await tbls(page, '#log');
	check(`${label} tables: kept after a reload (this browser)`, tb[0].w > tb[0].col + 100 && tb[0].btn === 'Narrower tables' && (await page.evaluate(() => localStorage.getItem('wide-tables'))) === '1', JSON.stringify(tb));
	// table tools (js/table-tools.js) on the Files table: sort, widths, columns, reset
	await page.locator('#log .tblwide').first().click(); await sleep(200); // back to the column for these
	const ft = () => page.evaluate(() => { const b = [...document.querySelectorAll('#log .tblbox')][2]; const col = (i) => [...b.querySelectorAll('tbody tr')].map((r) => r.cells[i].textContent.trim()); return { ...b._tableState(), names: col(0), sizes: col(1), dates: col(2), reset: Boolean(b.querySelector('.tblreset').offsetParent), cols: Boolean(b.querySelector('.tblcols').offsetParent), hiddenCells: b.querySelectorAll('th[hidden], td[hidden]').length, th: [...b.querySelectorAll('thead th')].map((x) => Math.round(x.getBoundingClientRect().width)), menu: Boolean(b.querySelector('.tblmenu')), sortAttr: [...b.querySelectorAll('thead th')].map((x) => x.getAttribute('aria-sort')) }; });
	const fth = (i) => page.locator('#log .tblbox').nth(2).locator('thead th').nth(i);
	let f = await ft();
	check(`${label} tools: a 3-column table has the columns button, no reset yet`, f.cols && !f.reset && f.names.join() === 'beta,alpha,gamma,Delta', JSON.stringify(f));
	check(`${label} tools: the 2-column table has no tools row`, await page.evaluate(() => getComputedStyle([...document.querySelectorAll('#log .tblbox')][1].querySelector('.tbltools')).display === 'none'));
	await fth(0).click(); await sleep(100); f = await ft();
	check(`${label} tools: a header sorts ascending (text, case-insensitive)`, f.names.join() === 'alpha,beta,Delta,gamma' && f.sortAttr[0] === 'ascending' && f.reset, JSON.stringify(f));
	await fth(1).click(); await sleep(100); f = await ft();
	check(`${label} tools: numbers sort as numbers (5, 30, 400, 1,200)`, f.sizes.join('|') === '5|30|400|1,200' && f.sortAttr[0] === null && f.sortAttr[1] === 'ascending', JSON.stringify(f));
	await fth(1).click(); await sleep(100); f = await ft();
	check(`${label} tools: again: descending`, f.sizes.join('|') === '1,200|400|30|5' && f.sortAttr[1] === 'descending', JSON.stringify(f));
	await fth(1).click(); await sleep(100); f = await ft();
	check(`${label} tools: a third time: the order as written, no reset`, f.names.join() === 'beta,alpha,gamma,Delta' && !f.sortAttr[1] && !f.reset, JSON.stringify(f));
	await fth(2).focus(); await page.keyboard.press('Enter'); await sleep(100); f = await ft();
	check(`${label} tools: Enter on a header sorts; empty cells go last`, f.dates.join('|') === '2025-12-01|2026-01-03|2026-02-10|' && f.sortAttr[2] === 'ascending', JSON.stringify(f));
	await page.keyboard.press('Space'); await sleep(100); f = await ft();
	check(`${label} tools: descending keeps empty cells last`, f.dates.join('|') === '2026-02-10|2026-01-03|2025-12-01|', JSON.stringify(f));
	await fth(0).focus(); await page.keyboard.press('ArrowRight'); await sleep(50);
	const rv = await page.evaluate(() => { const ths = [...[...document.querySelectorAll('#log .tblbox')][2].querySelectorAll('thead th')]; return { focus: ths.indexOf(document.activeElement), tabs: ths.map((x) => x.tabIndex) }; });
	check(`${label} tools: one Tab stop a table, ← → move between headers`, rv.focus === 1 && rv.tabs.join() === '-1,0,-1', JSON.stringify(rv));
	// drag the first header's right edge 80 px
	const tw0 = f.th;
	const rz = await page.evaluate(() => { const r = [...document.querySelectorAll('#log .tblbox')][2].querySelector('thead th .tblrz').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
	await page.mouse.move(rz[0], rz[1]); await page.mouse.down(); await page.mouse.move(rz[0] + 40, rz[1], { steps: 4 }); await page.mouse.move(rz[0] + 80, rz[1], { steps: 4 }); await page.mouse.up(); await sleep(150);
	f = await ft();
	check(`${label} tools: dragging a header's edge widens that column only`, f.fixed && Math.abs(f.th[0] - tw0[0] - 80) <= 2 && Math.abs(f.th[1] - tw0[1]) <= 1 && Math.abs(f.th[2] - tw0[2]) <= 1 && f.sortDir === -1, `${tw0} -> ${f.th} ${JSON.stringify(f.widths)}`);
	// hide a column from the list; the last one cannot go
	await page.locator('#log .tblbox').nth(2).locator('.tblcols').click(); await sleep(100);
	const mb = page.locator('#log .tblbox').nth(2).locator('.tblmenu input');
	check(`${label} tools: the columns list names every header, all ticked`, (await mb.count()) === 3 && (await page.locator('#log .tblmenu label').allInnerTexts()).join() === 'Name,Size,Date');
	await mb.nth(1).uncheck(); await sleep(100); f = await ft();
	check(`${label} tools: unticking Size hides its header and cells`, f.hidden.join() === '1' && f.hiddenCells === 5 && f.th[1] === 0, JSON.stringify(f));
	await mb.nth(0).uncheck(); await sleep(100);
	check(`${label} tools: the last shown column cannot be hidden`, await mb.nth(2).isDisabled() && (await ft()).hidden.length === 2);
	const tabs = await page.evaluate(() => [...[...document.querySelectorAll('#log .tblbox')][2].querySelectorAll('thead th')].map((x) => x.tabIndex).join());
	check(`${label} tools: with the first columns hidden the Tab stop is on the shown header`, tabs === '-1,-1,0', tabs);
	await page.mouse.click(5, 450); await sleep(100);
	check(`${label} tools: a click elsewhere closes the list`, !(await ft()).menu);
	const before = await ft();
	await page.reload(); await page.waitForSelector('#log .tblbox', { timeout: 8000 }); await sleep(500); f = await ft();
	check(`${label} tools: after a reload the table comes back as left (sort, widths, hidden columns)`, f.sortCol === 2 && f.sortDir === -1 && f.fixed && f.hidden.slice().sort().join() === '0,1' && f.widths.join() === before.widths.join() && f.names.join() === before.names.join() && f.reset, JSON.stringify([before, f]));
	check(`${label} tools: kept under the table's own key`, await page.evaluate((k) => Boolean(JSON.parse(localStorage.getItem('table-views') || '{}')[k]), f.key), f.key);
	await page.locator('#log .tblbox').nth(2).locator('.tblreset').click(); await sleep(150); f = await ft();
	check(`${label} tools: reset puts back the order, the widths and every column`, f.names.join() === 'beta,alpha,gamma,Delta' && !f.fixed && f.hidden.length === 0 && f.hiddenCells === 0 && f.widths.every((w) => !w) && f.sortAttr.every((x) => !x) && !f.reset && Math.abs(f.th[0] - tw0[0]) <= 1, JSON.stringify(f));
	check(`${label} tools: reset forgets the kept view`, await page.evaluate((k) => !JSON.parse(localStorage.getItem('table-views') || '{}')[k], f.key));
	await page.reload(); await page.waitForSelector('#log .tblbox', { timeout: 8000 }); await sleep(500); f = await ft();
	check(`${label} tools: and a reload then shows the table as written`, f.names.join() === 'beta,alpha,gamma,Delta' && !f.fixed && f.hidden.length === 0 && !f.reset, JSON.stringify(f));
	await page.evaluate(() => [...document.querySelectorAll('#log .tblbox')][2].scrollIntoView({ block: 'center' }));
	await fth(1).click(); await sleep(100);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-table-tools.png` });
	await page.locator('#log .tblbox').nth(2).locator('.tblreset').click(); await sleep(100);
	await page.locator('#log .tblwide').first().click(); await sleep(200); // wide again, as the viewer part expects
	// a table's own text size (Ben, 2026-12-05): ⌃+wheel / keys over the table, the % button, remembered; the chat and page untouched
	const tz = () => page.evaluate(() => { const b = [...document.querySelectorAll('#log .tblbox')][2], td = b.querySelector('tbody td'), z = b.querySelector('.tblz'); return { z: b._tableState().z, font: parseFloat(getComputedStyle(td).fontSize), other: parseFloat(getComputedStyle([...document.querySelectorAll('#log .tblbox')][1].querySelector('td')).fontSize), para: parseFloat(getComputedStyle(document.querySelector('#log .prose p')).fontSize), pill: z.hidden ? null : z.textContent, w: Math.round(b.querySelector('table').getBoundingClientRect().width), wrap: b.querySelector('.tablewrap').clientWidth }; });
	await page.evaluate(() => [...document.querySelectorAll('#log .tblbox')][2].scrollIntoView({ block: 'center' })); await sleep(150);
	const z0 = await tz();
	const cell = await page.evaluate(() => { const r = [...document.querySelectorAll('#log .tblbox')][2].querySelector('tbody td').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
	await page.mouse.move(cell[0], cell[1]);
	let zk = await press(page, 'Control+Equal'); await press(page, 'Control+Equal');
	let zz = await tz();
	check(`${label} table zoom: ⌃= over a table sizes its text 5% a press, the browser's zoom kept off`, zk === true && Math.abs(zz.z - 1.1) < 1e-6 && Math.abs(zz.font / z0.font - 1.1) < 0.01, JSON.stringify([z0, zz]));
	check(`${label} table zoom: only that table: other tables, the reply's text and the page unchanged`, zz.other === z0.other && zz.para === z0.para && (await pageScale(page)) === 1, JSON.stringify([z0, zz]));
	check(`${label} table zoom: the table keeps its natural width (wider with its text, inside its wrap)`, zz.w > z0.w && zz.w <= zz.wrap + 1, JSON.stringify([z0, zz]));
	check(`${label} table zoom: a % button shows the size`, zz.pill === '110%', JSON.stringify(zz));
	await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control'); await sleep(150);
	check(`${label} table zoom: a ⌃+wheel notch over it is one more 5% step`, Math.abs((await tz()).z - 1.15) < 1e-6, JSON.stringify(await tz()));
	await page.keyboard.down('Control'); for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -8); await page.keyboard.up('Control'); await sleep(150);
	const zw = await tz();
	check(`${label} table zoom: small trackpad-pinch steps grow it smoothly`, zw.z > 1.15 && zw.z < 1.6, JSON.stringify(zw));
	// a click in the table leaves the message box its cursor (Ben's 2026-11-16 rule)
	await page.locator('#input').focus(); await page.mouse.click(cell[0], cell[1]); await sleep(150);
	check(`${label} table zoom: a click in a table leaves the cursor in the message box`, await page.evaluate(() => document.activeElement?.id === 'input'));
	await page.reload(); await page.waitForSelector('#log .tblbox', { timeout: 8000 }); await sleep(500);
	check(`${label} table zoom: remembered for that table after a reload`, Math.abs((await tz()).z - zw.z) < 0.002, JSON.stringify(await tz()));
	await page.evaluate(() => [...document.querySelectorAll('#log .tblbox')][2].scrollIntoView({ block: 'center' })); await sleep(150);
	await page.locator('#log .tblbox').nth(2).locator('.tblz').click(); await sleep(400);
	zz = await tz();
	check(`${label} table zoom: the % button puts it back to 100%`, zz.z === 1 && zz.pill === null && zz.font === z0.font, JSON.stringify(zz));
	await page.mouse.move(5, 450); zk = await press(page, 'Control+Equal');
	check(`${label} table zoom: with the pointer off the tables ⌃= stays the browser's`, zk === false && (await tz()).z === 1);
	// in the viewer: a pane wider than the reading column; the table spreads from the text's left edge to the pane's right edge
	await openFile(page, NOTES);
	await page.evaluate(() => { document.documentElement.style.setProperty('--view-w', '1150px'); }); await sleep(300); // after opening: the viewer sets its saved width as it opens
	let vt = await tbls(page, '#viewer');
	check(`${label} tables: in a wide viewer pane the table spreads to the pane's right edge, from the text's left`, vt[0].over && vt[0].btn === 'Narrower tables' && vt[0].r <= 2 && Math.abs(vt[0].l - vt[0].colL) <= 2 && vt[0].w > vt[0].col + 100, JSON.stringify(vt[0]));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-tables-viewer.png` });
	await page.locator('#viewer .vtocbtn').click(); await sleep(300); // the outline column moves the text without resizing the pane
	vt = await tbls(page, '#viewer');
	check(`${label} tables: with the outline open (the column moved, not resized) the table is measured again: it never runs past the pane`, vt[0].r >= 0 && Math.abs(vt[0].l - vt[0].colL) <= 2 && (vt[0].over ? vt[0].r <= 2 : vt[0].w <= vt[0].col + 1 && vt[0].btn === null), JSON.stringify(vt[0]));
	await page.locator('#viewer .vtocbtn').click(); await sleep(300);
	await page.evaluate(() => localStorage.removeItem('md-outline'));
	await page.locator('#viewer .tblwide').first().click(); await sleep(250);
	vt = await tbls(page, '#viewer');
	check(`${label} tables: Narrower puts the viewer's table back in its column`, vt[0].w <= vt[0].col + 1 && vt[0].btn === 'Wider tables' && (await page.evaluate(() => localStorage.getItem('wide-tables'))) === null, JSON.stringify(vt[0]));
	await closeViewer(page);
	await page.evaluate(() => { document.documentElement.style.removeProperty('--view-w'); }); await sleep(300);
	tb = await tbls(page, '#log');
	check(`${label} tables: and the chat's too (all tables)`, tb[0].w <= tb[0].col + 1 && tb[0].btn === 'Wider tables', JSON.stringify(tb[0]));
	await openFile(page, NOTES); await sleep(200);
	vt = await tbls(page, '#viewer');
	check(`${label} tables: in a narrow viewer pane (no room beside the text) no button`, !vt[0].over && vt[0].btn === null, JSON.stringify(vt[0]));
	await closeViewer(page);
	await openFile(page, NOTES);
	let s = await st(page); const s0 = await sizes(page);
	check(`${label}: a Markdown file opens at 100%, no pill`, s.s === 1 && (await page.locator('#viewer .mdzpill').isHidden()), JSON.stringify(s));
	const [vx, vy] = await center(page, '#viewer .view-body');
	// the pointer on the viewer but on no table (a table under the pointer sizes its own text): its header bar, by the path; keys only need the pointer over the viewer
	const overText = async () => { const pt = await page.evaluate(() => { const r = document.querySelector('#viewer .view-head .vpath').getBoundingClientRect(); return [r.left + Math.min(40, r.width / 2), r.top + r.height / 2]; }); await page.mouse.move(pt[0], pt[1]); return pt; };
	// for a wheel over the preview's text: the middle of the topmost paragraph showing
	const overPara = async () => { const pt = await page.evaluate(() => { const b = document.querySelector('#viewer .view-body').getBoundingClientRect(); const p = [...document.querySelectorAll('#viewer .vmd .prose > p')].find((x) => { const r = x.getBoundingClientRect(); return r.top >= b.top + 4 && r.bottom <= b.bottom - 4; }); const r = p.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }); await page.mouse.move(pt[0], pt[1]); return pt; };
	await overText();
	let kept = await press(page, 'Control+Equal'); await press(page, 'Control+Equal'); await press(page, 'Control+Equal');
	s = await st(page); let s1 = await sizes(page);
	check(`${label}: ⌃= over the viewer grows the preview 5% a press`, Math.abs(s.s - 1.15) < 1e-6, JSON.stringify(s));
	check(`${label}: and keeps the browser from zooming the page`, kept === true);
	check(`${label}: the preview's text (and code) is 15% larger`, Math.abs(s1.md / s0.md - 1.15) < 0.01 && Math.abs(s1.pre / s0.pre - 1.15) < 0.03, JSON.stringify([s0, s1]));
	check(`${label}: the chat's text and the page are unchanged`, s1.log === s0.log && s1.root === s0.root, JSON.stringify([s0, s1]));
	check(`${label}: the pill shows 115%`, (await page.locator('#viewer .mdzpill').innerText()) === '115%');
	const pg = await pillGeo(page, '#viewer .vmd .mdzpill');
	check(`${label}: the pill holds its text, centred, in the top right corner clear of the edge`, pillOk(pg), JSON.stringify(pg));
	await press(page, 'Control+Minus');
	check(`${label}: ⌃− shrinks 5%`, Math.abs((await st(page)).s - 1.1) < 1e-6);
	await press(page, 'Meta+Equal');
	check(`${label}: ⌘= works too`, Math.abs((await st(page)).s - 1.15) < 1e-6);
	await press(page, 'Control+0');
	check(`${label}: ⌃0 goes back to 100%`, (await st(page)).s === 1 && (await page.locator('#viewer .mdzpill').isHidden()));
	for (let i = 0; i < 15; i++) await page.keyboard.press('Control+Minus');
	check(`${label}: it stops at 50%`, Math.abs((await st(page)).s - 0.5) < 1e-6, JSON.stringify(await st(page)));
	for (let i = 0; i < 60; i++) await page.keyboard.press('Control+Equal');
	check(`${label}: and at 300%`, Math.abs((await st(page)).s - 3) < 1e-6, JSON.stringify(await st(page)));
	await press(page, 'Control+0');
	// the pointer over the chat: the keys belong to the browser
	const [lx, ly] = await center(page, '#log');
	await page.mouse.move(lx, ly);
	await page.locator('#input').focus().catch(() => {});
	kept = await press(page, 'Control+Equal');
	check(`${label}: with the pointer over the chat, ⌃= is left to the browser's page zoom`, kept === false && (await st(page)).s === 1, `prevented ${kept}`);
	kept = await press(page, 'Control+0');
	check(`${label}: ⌃0 too`, kept === false);
	// the pointer wins over the focus: focus in the viewer, pointer over the chat = the browser's
	await page.focus('#viewer .view-body');
	kept = await press(page, 'Control+Equal');
	check(`${label}: focus in the viewer but the pointer over the chat: ⌃= is still the browser's`, kept === false && (await st(page)).s === 1, `prevented ${kept}`);
	// the pointer off the page (hovering nothing): the focus decides
	await page.mouse.move(-20, -20); await sleep(50);
	const offPage = await page.evaluate(() => !document.documentElement.matches(':hover'));
	kept = await press(page, 'Control+Equal');
	check(`${label}: the pointer off the page and the focus in the viewer: ⌃= sizes the preview`, !offPage || (kept === true && Math.abs((await st(page)).s - 1.05) < 1e-6), `off page ${offPage}, prevented ${kept}`);
	await overText();
	await press(page, 'Control+0');
	// keys keep the top of the pane: from the top of the file it stays at the top
	await page.evaluate(() => { document.querySelector('#viewer .view-body').scrollTop = 0; });
	await press(page, 'Control+Equal'); await press(page, 'Control+Equal');
	check(`${label}: from the top of the file, ⌃= keeps it at the top`, (await st(page)).top === 0, JSON.stringify(await st(page)));
	await press(page, 'Control+0');
	// the text at the top of the pane stays there (as the browser's zoom keeps the top)
	await page.evaluate(() => { document.querySelector('#viewer .view-body').scrollTop = 1500; });
	await sleep(100);
	const mark = () => page.evaluate(() => {
		const b = document.querySelector('#viewer .view-body'), r = b.getBoundingClientRect(), mid = r.top + 80;
		const hs = [...b.querySelectorAll('h2')]; const near = hs.reduce((a, x) => (Math.abs(x.getBoundingClientRect().top - mid) < Math.abs(a.getBoundingClientRect().top - mid) ? x : a));
		return { text: near.textContent, y: near.getBoundingClientRect().top - r.top, h: b.clientHeight };
	});
	const m0 = await mark();
	for (let i = 0; i < 6; i++) await page.keyboard.press('Control+Equal');
	await sleep(100);
	const m1 = await page.evaluate((t) => { const b = document.querySelector('#viewer .view-body'), r = b.getBoundingClientRect(); const el = [...b.querySelectorAll('h2')].find((x) => x.textContent === t); return el.getBoundingClientRect().top - r.top; }, m0.text);
	check(`${label}: zooming keeps the text at the top of the pane there`, m1 > -20 && Math.abs(m1 - m0.y) < 120, `${m0.text}: ${Math.round(m0.y)} -> ${Math.round(m1)} of ${m0.h}`);
	await press(page, 'Control+0');
	// ⌃+wheel (Chrome's trackpad pinch) over the preview
	await overPara();
	await page.keyboard.down('Control'); await page.mouse.wheel(0, -40); await page.keyboard.up('Control'); await sleep(200);
	s = await st(page);
	check(`${label}: ⌃+wheel (trackpad pinch) grows the text`, s.s > 1.3, JSON.stringify(s));
	check(`${label}: the page stays at 1x`, (await pageScale(page)) === 1);
	const small = await page.evaluate(() => { const el = document.querySelector('#viewer .vmd'); let n = 0; for (let i = 0; i < 20; i++) { const e = new WheelEvent('wheel', { deltaY: 0.3, ctrlKey: true, bubbles: true, cancelable: true }); el.dispatchEvent(e); } return el._state().s; });
	check(`${label}: many tiny pinch steps add up (granular, not rounded away)`, small < s.s - 0.03, `${s.s} -> ${small}`);
	const notch = await page.evaluate(() => { const el = document.querySelector('#viewer .vmd'), a = el._state().s; el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true })); const b = el._state().s; el.dispatchEvent(new WheelEvent('wheel', { deltaY: 3, deltaMode: 1, ctrlKey: true, bubbles: true, cancelable: true })); return [a, b, el._state().s]; });
	check(`${label}: a mouse wheel's notch with ⌃ is one 5% step (pixel and line modes)`, Math.abs(notch[1] - Math.round((notch[0] + 0.05) * 100) / 100) < 1e-6 && Math.abs(notch[2] - Math.round((notch[1] - 0.05) * 100) / 100) < 1e-6, JSON.stringify(notch));
	// Safari's trackpad pinch: gesture events (synthetic: no engine on Linux fires them)
	await page.keyboard.press('Control+0'); await sleep(50);
	const g = await page.evaluate(({ x, y }) => {
		const el = document.querySelector('#viewer .vmd .prose p');
		const ev = (type, scale) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperties(e, { scale: { value: scale }, clientX: { value: x }, clientY: { value: y } }); el.dispatchEvent(e); return e.defaultPrevented; };
		const a = ev('gesturestart', 1), b = ev('gesturechange', 1.3), c = ev('gesturechange', 1.6), d = ev('gestureend', 1.6);
		return { prevented: a && b && c && d, s: document.querySelector('#viewer .vmd')._state().s };
	}, { x: vx, y: vy });
	check(`${label}: Safari gesture events size the text and are kept from zooming the page`, g.prevented && Math.abs(g.s - 1.6) < 0.01, JSON.stringify(g));
	check(`${label}: the pill shows 160%`, (await page.locator('#viewer .mdzpill').innerText()) === '160%');
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}.png` });
	// remembered per file: close, reopen; another file starts at 100%; a reload keeps it
	await closeViewer(page);
	await openFile(page, NOTES);
	check(`${label}: reopening the file keeps its size`, Math.abs((await st(page)).s - 1.6) < 0.01, JSON.stringify(await st(page)));
	await closeViewer(page);
	await openFile(page, OTHER);
	check(`${label}: another file opens at 100%`, (await st(page)).s === 1);
	await overText();
	await press(page, 'Control+Minus');
	await closeViewer(page);
	await sleep(400); // the write is debounced
	await page.reload();
	await page.waitForSelector('#log code.fileref', { timeout: 8000 }); await sleep(400);
	await openFile(page, NOTES);
	check(`${label}: after a reload the file keeps its size`, Math.abs((await st(page)).s - 1.6) < 0.01, JSON.stringify(await st(page)));
	const pillOver = await page.evaluate(() => { const b = document.querySelector('#viewer .mdzbar'), p = document.querySelector('#viewer .vmd .prose'); return b.offsetHeight === 0 && p.getBoundingClientRect().width > 300; });
	check(`${label}: the pill takes no room from the text`, pillOver);
	await page.locator('#viewer .mdzpill').click(); await sleep(100);
	check(`${label}: the pill goes back to 100%`, (await st(page)).s === 1 && (await page.locator('#viewer .mdzpill').isHidden()));
	await closeViewer(page);
	await openFile(page, OTHER);
	check(`${label}: and the other file kept its own 95%`, Math.abs((await st(page)).s - 0.95) < 1e-6, JSON.stringify(await st(page)));
	// Full width / Column (Ben: "Text uses full pane"): the header button lifts the reading column, kept for this browser
	await page.evaluate(() => { document.documentElement.style.setProperty('--view-w', '1150px'); }); await sleep(200); // a pane wider than the column
	const pw = () => page.evaluate(() => { const p = document.querySelector('#viewer .vmd .prose'), v = document.querySelector('#viewer .vmd'); return { prose: Math.round(p.getBoundingClientRect().width), inner: Math.round(v.clientWidth - parseFloat(getComputedStyle(v).paddingLeft) - parseFloat(getComputedStyle(v).paddingRight)), btn: document.querySelector('#viewer .vwidebtn')?.getAttribute('aria-label'), pressed: document.querySelector('#viewer .vwidebtn')?.getAttribute('aria-pressed') }; });
	const w0 = await pw();
	check(`${label} wide: rendered Markdown has a Full width button, the text in its column`, w0.btn === 'Full width' && w0.pressed === 'false' && w0.prose < w0.inner - 50, JSON.stringify(w0));
	await page.locator('#viewer .vwidebtn').click(); await sleep(150);
	const w1 = await pw();
	check(`${label} wide: Full width lets the text use the whole pane`, w1.btn === 'Column' && w1.pressed === 'true' && Math.abs(w1.prose - w1.inner) <= 1, JSON.stringify(w1));
	await closeViewer(page); await openFile(page, OTHER);
	check(`${label} wide: kept for the next file`, (await pw()).btn === 'Column' && Math.abs((await pw()).prose - (await pw()).inner) <= 1, JSON.stringify(await pw()));
	await page.locator('#viewer .vwidebtn').click(); await sleep(150);
	check(`${label} wide: Column goes back to the reading column`, (await pw()).prose < (await pw()).inner - 50, JSON.stringify(await pw()));
	// the outline (Ben: "add md document outlines as a toggleable pane in md preview"): a side column in a wide pane
	const ost = () => page.evaluate(() => {
		const v = document.querySelector('#viewer .vmd'), toc = v.querySelector('.otoc'), list = v.querySelector('.otpanel'), p = v.querySelector('.prose'), b = document.querySelector('#viewer .view-body');
		const tr = toc.getBoundingClientRect(), lr = list.getBoundingClientRect(), pr = p.getBoundingClientRect(), br = b.getBoundingClientRect();
		const items = [...list.querySelectorAll('.oti')];
		return { ...v._outlineState(), btn: document.querySelector('#viewer .vtocbtn')?.getAttribute('aria-pressed'), shown: getComputedStyle(toc).display !== 'none', tocRight: tr.right, tocTop: Math.round(tr.top - br.top), listH: Math.round(lr.height), proseLeft: pr.left, proseTop: Math.round(pr.top - br.top), items: items.length, on: list.querySelector('.oti.on')?.textContent || null, pad: items.slice(0, 6).map((x) => x.getBoundingClientRect().left - list.getBoundingClientRect().left), none: list.querySelector('.otnone')?.textContent || null, paneW: b.clientWidth };
	});
	const headTop = (text) => page.evaluate((t) => { const b = document.querySelector('#viewer .view-body'); const el = [...b.querySelectorAll('.prose h1, .prose h2, .prose h3')].find((x) => x.textContent === t); return Math.round(el.getBoundingClientRect().top - b.getBoundingClientRect().top); }, text);
	let o = await ost();
	check(`${label} outline: an Outline button, off at first`, o.btn === 'false' && !o.on && !o.shown, JSON.stringify(o));
	await page.locator('#viewer .vtocbtn').click(); await sleep(200);
	o = await ost();
	check(`${label} outline: in a wide pane it is a column left of the text with every heading`, o.btn === 'true' && o.shown && o.tocRight <= o.proseLeft && o.items === o.n && o.n === 1 + 30 + 4, JSON.stringify(o));
	check(`${label} outline: headings indented by level (# , ##, ###)`, o.pad[0] < o.pad[1] && o.pad[4] > o.pad[3], JSON.stringify(o.pad));
	await page.locator('#viewer .oti', { hasText: /^Section 20$/ }).click(); await sleep(300);
	o = await ost();
	const t20 = await headTop('Section 20');
	check(`${label} outline: a heading jumps to the top of the pane and is marked`, t20 >= 0 && t20 < 30 && o.on === 'Section 20', `top ${t20}, on ${o.on}`);
	check(`${label} outline: the column stays at the top of the pane while the text scrolls (sticky)`, Math.abs(o.tocTop) <= 2, JSON.stringify(o));
	await page.evaluate(() => { const b = document.querySelector('#viewer .view-body'), el = [...b.querySelectorAll('.prose h2')].find((x) => x.textContent === 'Section 5'); b.scrollTop += el.getBoundingClientRect().top - b.getBoundingClientRect().top - 2; });
	await sleep(200);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-outline-side.png` });
	check(`${label} outline: scrolling the text marks the section being read`, (await ost()).on === 'Section 5', JSON.stringify(await ost()));
	{ // the column's width (Ben, 2026-12-09: "make the document outline pane … width adjustable"): a grip on its edge, kept per browser
	const gst = () => page.evaluate(() => {
		const v = document.querySelector('#viewer .vmd'), og = v.querySelector('.otgrip'), r = og.getBoundingClientRect(), pill = getComputedStyle(og, '::after'), b = document.querySelector('#viewer .view-body');
		return { ...v._outlineState(), shown: getComputedStyle(og).display !== 'none', cursor: getComputedStyle(og).cursor, x: r.left + r.width / 2, y: r.top + r.height / 2, gw: r.width, pill: pill.backgroundColor, proseLeft: v.querySelector('.prose').getBoundingClientRect().left, scroll: b.scrollTop, paneW: b.clientWidth, now: og.getAttribute('aria-valuenow'), role: og.getAttribute('role') };
	});
	let og = await gst(); const w0 = og.w, sc0 = og.scroll;
	check(`${label} outline width: a grip on the column's edge, a col-resize cursor, a separator with a visible pill`, og.shown && og.cursor === 'col-resize' && og.role === 'separator' && og.pill !== 'rgba(0, 0, 0, 0)' && w0 >= 140 && w0 <= 240, JSON.stringify(g));
	const drag = async (dx) => { const a = await gst(); await page.mouse.move(a.x, a.y); await page.mouse.down(); for (let i = 1; i <= 6; i++) await page.mouse.move(a.x + dx * i / 6, a.y); await page.mouse.up(); await sleep(150); return gst(); };
	og = await drag(100);
	await page.mouse.move(og.x, og.y); await sleep(250); await page.screenshot({ path: `${process.env.SMOKE_TMP || "/tmp"}/mdzoom-${label}-outline-resized.png` }); await page.mouse.move(og.x + 300, og.y);
	check(`${label} outline width: a mouse drag widens the column and moves the text with it, kept in localStorage`, Math.abs(og.w - (w0 + 100)) <= 3 && og.kept === og.w && og.proseLeft > og.x, JSON.stringify(g));
	check(`${label} outline width: the drag did not close the viewer or scroll the text`, (await page.locator('#viewer').isVisible()) && og.scroll === sc0, JSON.stringify(g));
	og = await drag(900);
	check(`${label} outline width: never wider than 520 px or 55% of the pane`, og.w <= Math.min(520, Math.round(og.paneW * 0.55)) + 1 && og.w > w0 + 150, JSON.stringify(g));
	og = await drag(-900);
	check(`${label} outline width: never narrower than 140 px`, og.w === 140 && og.kept === 140, JSON.stringify(g));
	await page.locator('#viewer .otgrip').focus(); await page.keyboard.press('ArrowRight'); await sleep(100); og = await gst();
	check(`${label} outline width: → on the focused grip widens it 16 px (not a page down)`, og.w === 156 && og.kept === 156 && og.now === '156' && og.scroll === sc0, JSON.stringify(g));
	await page.keyboard.press('Shift+ArrowRight'); await sleep(100); og = await gst();
	check(`${label} outline width: ⇧→ a bigger step`, og.w === 156 + 64, JSON.stringify(g));
	await page.keyboard.press('Home'); await sleep(100);
	check(`${label} outline width: Home goes to the narrowest`, (await gst()).w === 140);
	await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await sleep(100); const wk = (await gst()).w;
	await closeViewer(page); await openFile(page, NOTES); await sleep(150);
	check(`${label} outline width: kept for the next file`, (await gst()).w === wk && wk === 172, JSON.stringify(await gst()));
	await page.reload(); await page.waitForSelector('#log code.fileref', { timeout: 8000 }); await sleep(300);
	await openFile(page, NOTES); await page.evaluate(() => { document.documentElement.style.setProperty('--view-w', '1150px'); }); await sleep(250);
	check(`${label} outline width: kept after a reload`, (await gst()).w === 172, JSON.stringify(await gst()));
	{ const a = await gst(); await page.mouse.dblclick(a.x, a.y); await sleep(150); }
	og = await gst();
	check(`${label} outline width: a double-click puts the default back and forgets the width`, Math.abs(og.w - w0) <= 1 && og.kept === 0 && (await page.evaluate(() => localStorage.getItem('outline-width'))) === null, JSON.stringify(g));
	}
	await page.evaluate(() => localStorage.setItem('outline-width', '5')); await closeViewer(page); await openFile(page, NOTES); await sleep(150);
	{ const c = await page.evaluate(() => document.querySelector('#viewer .vmd')._outlineState().w); check(`${label} outline width: a kept width out of range (5) is read as the narrowest, 140 px`, c === 140, String(c)); }
	await page.evaluate(() => localStorage.setItem('outline-width', '300'));
	await closeViewer(page); await openFile(page, NOTES); await sleep(100);
	o = await ost();
	check(`${label} outline: kept open for the next file (a wide pane)`, o.on !== undefined && o.btn === 'true' && o.shown, JSON.stringify(o));
	await closeViewer(page); await openFile(page, FLAT); await sleep(100);
	check(`${label} outline: a file without headings says so`, (await ost()).none === 'No headings in this file');
	{ const c = await page.evaluate(() => { const r = document.querySelector('#viewer .tblbox tbody td').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
		await page.mouse.move(c[0], c[1]); const s0v = (await st(page)).s;
		const kv = await press(page, 'Control+Equal');
		const vz = await page.evaluate(() => document.querySelector('#viewer .tblbox')._tableState().z);
		check(`${label} table zoom: in the viewer ⌃= over a table sizes the table, not the whole preview`, kv === true && Math.abs(vz - 1.05) < 1e-6 && (await st(page)).s === s0v, `${vz} preview ${s0v} -> ${(await st(page)).s}`);
		await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control'); await sleep(150);
		check(`${label} table zoom: ⌃+wheel over it too`, Math.abs((await page.evaluate(() => document.querySelector('#viewer .tblbox')._tableState().z)) - 1.1) < 1e-6 && (await st(page)).s === s0v);
		await page.locator('#viewer .tblbox .tblz').click(); await sleep(300); }
	// table tools here: a column mixing numbers and text sorts all as text; a link in a header is followed, not a sort
	const vst = () => page.evaluate(() => document.querySelector('#viewer .tblbox')._tableState());
	await page.locator('#viewer .tblbox thead th').nth(1).click(); await sleep(100);
	const mx = await page.evaluate(() => [...document.querySelectorAll('#viewer .tblbox tbody tr')].map((r) => r.cells[1].textContent.trim()).join('|'));
	check(`${label} tools: a column of numbers and text sorts all as text, the same rule both ways`, mx === '1,200|30|n/a', mx);
	await page.locator('#viewer .tblbox thead th').nth(1).click(); await sleep(100);
	const mx2 = await page.evaluate(() => [...document.querySelectorAll('#viewer .tblbox tbody tr')].map((r) => r.cells[1].textContent.trim()).join('|'));
	check(`${label} tools: descending is its exact reverse`, mx2 === 'n/a|30|1,200', mx2);
	await page.locator('#viewer .tblbox thead th').nth(1).click(); await sleep(100);
	const ln = await page.evaluate(() => { const a = document.querySelector('#viewer .tblbox thead th a'); if (!a) return null; const stop = (e) => { e.preventDefault(); e.stopPropagation(); }; a.addEventListener('click', stop, { once: true }); a.click(); return document.querySelector('#viewer .tblbox')._tableState().sortDir; });
	check(`${label} tools: a click on a link in a header does not sort`, ln === 0, String(ln));
	await page.locator('#viewer .vtocbtn').click(); await sleep(150);
	check(`${label} outline: the button turns it off, and off is kept`, (await ost()).btn === 'false' && !(await ost()).shown && (await page.evaluate(() => localStorage.getItem('md-outline'))) === null);
	await closeViewer(page);
	await page.evaluate(() => { document.documentElement.style.removeProperty('--view-w'); }); await sleep(150);
	// a narrow pane (under 480 px): a panel sliding over the text, closed again by a jump, never remembered open
	await openFile(page, NOTES);
	await page.evaluate(() => { document.documentElement.style.setProperty('--view-w', '420px'); }); await sleep(200);
	await page.locator('#viewer .vtocbtn').click(); await sleep(200);
	o = await ost();
	check(`${label} outline: in a narrow pane (${o.paneW} px) the list floats over the text`, o.shown && o.listH > 100 && o.proseTop < 40 && o.btn === 'true', JSON.stringify(o));
	check(`${label} outline: opening it there is not remembered`, (await page.evaluate(() => localStorage.getItem('md-outline'))) === null);
	{ const n = await page.evaluate(() => { const v = document.querySelector('#viewer .vmd'); return { grip: getComputedStyle(v.querySelector('.otgrip')).display, w: Math.round(v.querySelector('.otpanel').getBoundingClientRect().width), kept: localStorage.getItem('outline-width') }; });
		check(`${label} outline width: the sliding panel has no grip and keeps its own width (a kept width is for the column)`, n.grip === 'none' && n.w <= 320 && n.w !== 300 && n.kept === '300', JSON.stringify(n)); }
	await page.locator('#viewer .oti', { hasText: /^Section 12$/ }).click(); await sleep(300);
	o = await ost(); const t12 = await headTop('Section 12');
	check(`${label} outline: a heading picked there jumps and closes the list`, !o.shown && o.btn === 'false' && t12 >= 0 && t12 < 30, `top ${t12} ${JSON.stringify(o)}`);
	check(`${label} outline: and the text has the focus again (arrow keys scroll it)`, await page.evaluate(() => document.activeElement === document.querySelector('#viewer .view-body')));
	await page.locator('#viewer .vtocbtn').click(); await sleep(150);
	await page.keyboard.press('Escape'); await sleep(200);
	check(`${label} outline: Esc closes the floating list, not the viewer`, !(await ost()).shown && (await page.locator('#viewer').isVisible()));
	await page.locator('#viewer .vtocbtn').click(); await sleep(150);
	await page.mouse.click(vx, vy + 300); await sleep(200);
	check(`${label} outline: a click on the text (the scrim over it) closes the sliding panel`, !(await ost()).shown && (await page.locator('#viewer').isVisible()), JSON.stringify(await ost()));
	// across 480 px: the pane follows its width
	await page.evaluate(() => { localStorage.setItem('md-outline', '1'); document.documentElement.style.setProperty('--view-w', '1150px'); }); await sleep(300);
	check(`${label} outline: widened past 480 px, the kept column shows`, (await ost()).shown && !(await ost()).narrow, JSON.stringify(await ost()));
	await page.evaluate(() => { document.documentElement.style.setProperty('--view-w', '420px'); }); await sleep(300);
	check(`${label} outline: narrowed again, the column does not turn into a panel over the text`, !(await ost()).shown && (await ost()).btn === 'false', JSON.stringify(await ost()));
	await page.evaluate(() => { localStorage.removeItem('md-outline'); localStorage.removeItem('outline-width'); document.documentElement.style.removeProperty('--view-w'); });
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-outline.png` });
	await closeViewer(page);
	await openFile(page, OTHER);
	// the code view: Source view of a Markdown file has its own size, apart from the rendered view's
	await page.locator('#viewer .vsrcbtn[aria-label="Show the source"]').click(); await sleep(150);
	await overText();
	check(`${label} code: Source view opens at its own 100%, not the rendered 95%`, (await cst(page))?.s === 1, JSON.stringify(await cst(page)));
	kept = await press(page, 'Control+Equal');
	check(`${label} code: in Source view ⌃= sizes the code view`, kept === true && Math.abs((await cst(page)).s - 1.05) < 1e-6, JSON.stringify(await cst(page)));
	await page.locator('#viewer .vsrcbtn[aria-label="Show it rendered"]').click(); await sleep(150);
	check(`${label} code: the rendered view kept its 95%`, Math.abs((await st(page)).s - 0.95) < 1e-6, JSON.stringify(await st(page)));
	await closeViewer(page);
	// a code file
	await openFile(page, CODE);
	const g0 = await cgeo(page);
	await overText();
	for (let i = 0; i < 6; i++) kept = await press(page, 'Control+Equal');
	const g1 = await cgeo(page);
	check(`${label} code: ⌃= over a code file sizes it 5% a press`, kept === true && Math.abs((await cst(page)).s - 1.3) < 1e-6, JSON.stringify(await cst(page)));
	const cpg = await pillGeo(page, '#viewer .vcz .mdzpill');
	check(`${label} code: the pill holds its text, centred, in the top right corner clear of the edge`, pillOk(cpg), JSON.stringify(cpg));
	check(`${label} code: font and line height grow together`, Math.abs(g1.font / g0.font - 1.3) < 0.01 && Math.abs(g1.lh / g0.lh - 1.3) < 0.01, JSON.stringify([g0, g1]));
	check(`${label} code: the line numbers stay beside their lines`, Math.abs(g1.gutH - g1.srcH) < 2 && Math.abs(g1.srcH / g0.srcH - 1.3) < 0.02, JSON.stringify([g0, g1]));
	check(`${label} code: the chat's text is unchanged`, (await sizes(page)).log === s0.log);
	await page.mouse.move(lx, ly);
	kept = await press(page, 'Control+Equal');
	check(`${label} code: with the pointer over the chat ⌃= is the browser's`, kept === false && Math.abs((await cst(page)).s - 1.3) < 1e-6);
	await page.mouse.move(vx, vy); // over the code itself (no tables in a code view)
	await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control'); await sleep(150);
	check(`${label} code: a ⌃+wheel notch is one 5% step`, Math.abs((await cst(page)).s - 1.35) < 1e-6, JSON.stringify(await cst(page)));
	const side = await page.evaluate(() => { const b = document.querySelector('#viewer .view-body'); b.scrollLeft = 400; const r = b.getBoundingClientRect(), p = document.querySelector('#viewer .vcz .mdzpill').getBoundingClientRect(); return { left: b.scrollLeft, wide: b.scrollWidth > b.clientWidth, pill: [Math.round(p.left), Math.round(p.right)], pane: [Math.round(r.left), Math.round(r.right)] }; });
	check(`${label} code: long lines scrolled sideways keep the pill in view`, side.wide && side.left > 0 && side.pill[0] > side.pane[0] && side.pill[1] <= side.pane[1], JSON.stringify(side));
	await page.evaluate(() => { document.querySelector('#viewer .view-body').scrollLeft = 0; });
	await press(page, 'Control+Minus');
	check(`${label} code: the page stays at 1x`, (await pageScale(page)) === 1);
	await closeViewer(page);
	// opened at a line, at the stored 130%: the highlight is on that line and in view
	await page.locator(`#log code.fileref[data-fp="${CODE}:90"]`).first().click();
	await page.waitForSelector('#viewer .vcz .vhl', { timeout: 5000 }); await sleep(200);
	const g2 = await cgeo(page);
	check(`${label} code: the same file at a line opens at its stored size`, Math.abs((await cst(page)).s - 1.3) < 1e-6, JSON.stringify(await cst(page)));
	check(`${label} code: the highlight sits on line 90, one line tall, in view`, Math.abs(g2.hlLine - 90) < 0.1 && Math.abs(g2.hlRows - 1) < 0.05 && g2.hlInView, JSON.stringify(g2));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-code.png` });
	await overText(); // the click on the link left the pointer over the chat
	await press(page, 'Control+Equal'); await press(page, 'Control+Equal');
	const g3 = await cgeo(page);
	check(`${label} code: zoomed further, the highlight stays on line 90`, g3.font > g2.font && Math.abs(g3.hlLine - 90) < 0.1 && Math.abs(g3.hlRows - 1) < 0.05, JSON.stringify(g3));
	await closeViewer(page);
	await openFile(page, PLAIN);
	check(`${label} code: a plain text file has its own 100%`, (await cst(page))?.s === 1);
	await closeViewer(page);
	kept = await press(page, 'Control+Equal');
	check(`${label}: with the viewer closed ⌃= is the browser's`, kept === false);
	// a reply streamed (live drawing, no tools) and then left as drawn (no final text): its table gets the tools at the turn's end
	push({ t: 'delta', kind: 'text', text: 'Streamed:\n\n| P | Q | R |\n|---|---|---|\n| 3 | 1 | 2 |\n| 1 | 2 | 3 |\n' });
	await page.waitForFunction(() => document.querySelector('#log .prose.live .tblbox'), null, { timeout: 5000 }).catch(() => {});
	const lv = await page.evaluate(() => { const b = document.querySelector('#log .prose.live .tblbox'); return b ? { handles: b.querySelectorAll('.tblrz').length, cols: Boolean(b.querySelector('.tblcols')) } : null; });
	check(`${label} tools: a reply still streaming has no table tools`, lv && lv.handles === 0 && !lv.cols, JSON.stringify(lv));
	push({ t: 'result', uuid: 'res2' }); await sleep(400);
	const ar = await page.evaluate(() => { const bs = [...document.querySelectorAll('#log .tblbox')], b = bs[bs.length - 1]; return { live: Boolean(b.closest('.live')), handles: b.querySelectorAll('.tblrz').length, cols: Boolean(b.querySelector('.tblcols')), state: Boolean(b._tableState) }; });
	check(`${label} tools: left as drawn at the turn's end, it gets them`, !ar.live && ar.handles === 3 && ar.cols && ar.state, JSON.stringify(ar));
	const stored = await page.evaluate(() => localStorage.getItem('md-zoom'));
	check(`${label}: stored per file`, /notes\.md/.test(stored || '') === false && /"\/tmp\/mdz\/other\.md"/.test(stored || '') && /"src:\/tmp\/mdz\/other\.md"/.test(stored || '') && /"src:\/tmp\/mdz\/app\.mjs":1\.4\b/.test(stored || ''), stored); // notes.md went back to 100%: dropped
	await page.close();
}

async function phone(browser, label) {
	const page = await open(browser, label, { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	const cdp = await page.context().newCDPSession(page);
	const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
	const ptb = await tbls(page, '#log');
	// table tools on the phone: a tap sorts, a finger drags a header's edge
	await page.evaluate(() => [...document.querySelectorAll('#log .tblbox')][2].scrollIntoView({ block: 'center' })); await sleep(200);
	await page.locator('#log .tblbox').nth(2).locator('thead th').nth(1).tap(); await sleep(150);
	const ps = await page.evaluate(() => [...document.querySelectorAll('#log .tblbox')][2]._tableState());
	check(`${label} tools: a tap on a header sorts`, ps.sortCol === 1 && ps.sortDir === 1 && ps.order.join() === '2,1,3,0', JSON.stringify(ps));
	const prz = await page.evaluate(() => { const b = [...document.querySelectorAll('#log .tblbox')][2], r = b.querySelector('thead th .tblrz').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: b.querySelector('thead th').getBoundingClientRect().width }; });
	{ const cdp = await page.context().newCDPSession(page); const t = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
		await t('touchStart', [[prz.x, prz.y]]); for (let i = 1; i <= 6; i++) { await t('touchMove', [[prz.x + i * 10, prz.y]]); await sleep(16); } await t('touchEnd', []); await sleep(200); }
	const pw = await page.evaluate(() => { const b = [...document.querySelectorAll('#log .tblbox')][2]; return { w: b.querySelector('thead th').getBoundingClientRect().width, fixed: b._tableState().fixed, viewer: !document.getElementById('viewer') || document.getElementById('viewer').hidden }; });
	check(`${label} tools: a finger drags a header's edge wider`, pw.fixed && pw.w > prz.w + 40, JSON.stringify([prz, pw]));
	{ const r = await page.evaluate(() => { const b = [...document.querySelectorAll('#log .tblbox')][2], c = b.querySelector('tbody tr:nth-child(2) td').getBoundingClientRect(); return { x: c.left + 30, y: c.top + c.height / 2, font: parseFloat(getComputedStyle(b.querySelector('td')).fontSize), para: parseFloat(getComputedStyle(document.querySelector('#log .prose p')).fontSize) }; });
		const cdp3 = await page.context().newCDPSession(page); const t3 = (type, pts) => cdp3.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
		await t3('touchStart', [[r.x - 20, r.y], [r.x + 20, r.y]]); for (let i = 1; i <= 8; i++) { await t3('touchMove', [[r.x - 20 - i * 4, r.y], [r.x + 20 + i * 4, r.y]]); await sleep(20); } await t3('touchEnd', []); await sleep(400);
		const a = await page.evaluate(() => { const b = [...document.querySelectorAll('#log .tblbox')][2]; return { z: b._tableState().z, font: parseFloat(getComputedStyle(b.querySelector('td')).fontSize), para: parseFloat(getComputedStyle(document.querySelector('#log .prose p')).fontSize) }; });
		check(`${label} table zoom: a two-finger pinch on a table sizes its text only; the page stays at 1x`, a.z > 1.5 && a.font > r.font * 1.5 && a.para === r.para && (await pageScale(page)) === 1, JSON.stringify([r, a])); }
	check(`${label} tables: on the phone no Wider button (the column is the whole width)`, ptb.every((x) => !x.over && x.btn === null), JSON.stringify(ptb));
	await openFile(page, NOTES);
	// a finger on a column edge in the viewer drags the column, never the viewer away
	{ const r = await page.evaluate(() => { const z = document.querySelector('#viewer .tblbox thead th .tblrz').getBoundingClientRect(), th = document.querySelector('#viewer .tblbox thead th'); return { x: z.left + z.width / 2, y: z.top + z.height / 2, w: th.getBoundingClientRect().width }; });
		const cdp2 = await page.context().newCDPSession(page); const t2 = (type, pts) => cdp2.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
		await t2('touchStart', [[r.x, r.y]]); for (let i = 1; i <= 10; i++) { await t2('touchMove', [[r.x + i * 12, r.y + 1]]); await sleep(16); } await t2('touchEnd', []); await sleep(400);
		const after = await page.evaluate(() => ({ open: !document.getElementById('viewer').hidden, moved: document.getElementById('viewer').style.translate || '', w: document.querySelector('#viewer .tblbox thead th')?.getBoundingClientRect().width }));
		check(`${label} tools: dragging a column edge in the phone viewer widens it and the viewer stays`, after.open && !after.moved && after.w > r.w + 60, JSON.stringify([r, after]));
		await page.locator('#viewer .tblbox .tblreset').tap().catch(() => {}); await sleep(150); }
	const [cx, cy] = await center(page, '#viewer .view-body');
	const s0 = await sizes(page);
	await touch('touchStart', [[cx - 40, cy], [cx + 40, cy]]);
	for (let i = 1; i <= 10; i++) { const d = 40 + i * 6; await touch('touchMove', [[cx - d, cy], [cx + d, cy]]); await sleep(20); }
	await touch('touchEnd', []); await sleep(300);
	let s = await st(page); const s1 = await sizes(page);
	check(`${label}: a two-finger pinch grows the preview's text and code`, s.s > 2.2 && s.s < 2.7 && Math.abs(s1.md / s0.md - s.s) < 0.02 && Math.abs(s1.pre / s0.pre - s.s) < 0.05, JSON.stringify([s, s0, s1]));
	check(`${label}: the page itself does not zoom`, (await pageScale(page)) === 1);
	const ppg = await pillGeo(page, '#viewer .vmd .mdzpill');
	check(`${label}: the pill holds its text, centred, in the top right corner clear of the edge`, pillOk(ppg), JSON.stringify(ppg));
	check(`${label}: the viewer stays open`, await page.locator('#viewer').isVisible());
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}.png` });
	await touch('touchStart', [[cx - 80, cy], [cx + 80, cy]]);
	for (let i = 1; i <= 10; i++) { const d = 80 - i * 4; await touch('touchMove', [[cx - d, cy], [cx + d, cy]]); await sleep(20); }
	await touch('touchEnd', []); await sleep(300);
	const s2 = (await st(page)).s;
	check(`${label}: pinching in shrinks it`, s2 < s.s - 0.3, `${s.s} -> ${s2}`);
	const top0 = (await st(page)).top;
	await touch('touchStart', [[cx, cy + 200]]);
	for (let i = 1; i <= 10; i++) { await touch('touchMove', [[cx, cy + 200 - i * 25]]); await sleep(16); }
	await touch('touchEnd', []); await sleep(500);
	s = await st(page);
	check(`${label}: one finger still scrolls, the size unchanged`, s.top > top0 + 100 && s.s === s2, JSON.stringify(s));
	await touch('touchStart', [[60, cy]]);
	for (let i = 1; i <= 10; i++) { await touch('touchMove', [[60 + i * 20, cy + 2]]); await sleep(16); }
	await touch('touchEnd', []); await sleep(500);
	check(`${label}: a swipe right still closes the viewer`, await page.locator('#viewer').isHidden());
	await sleep(300);
	await openFile(page, NOTES);
	check(`${label}: reopened, the file keeps its size`, Math.abs((await st(page)).s - s2) < 1e-6, JSON.stringify(await st(page)));
	await page.locator('#viewer .vclose').click(); await sleep(300);
	await openFile(page, NOTES);
	check(`${label} wide: no Full width button on the phone (the pane is narrower than the column)`, await page.locator('#viewer .vwidebtn').isHidden());
	await page.evaluate(() => document.querySelector('#viewer .vtocbtn').scrollIntoView());
	await page.locator('#viewer .vtocbtn').tap(); await sleep(250);
	const po = await page.evaluate(() => { const v = document.querySelector('#viewer .vmd'), l = v.querySelector('.otpanel').getBoundingClientRect(); return { ...v._outlineState(), listH: Math.round(l.height), listW: Math.round(l.width) }; });
	check(`${label} outline: on the phone the Outline button floats the headings over the text`, po.on && po.narrow && po.listH > 100 && po.listW > 300, JSON.stringify(po));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-outline.png` });
	await page.locator('#viewer .oti', { hasText: /^Section 8$/ }).tap(); await sleep(300);
	const p8 = await page.evaluate(() => { const b = document.querySelector('#viewer .view-body'), el = [...b.querySelectorAll('.prose h2')].find((x) => x.textContent === 'Section 8'); return { top: Math.round(el.getBoundingClientRect().top - b.getBoundingClientRect().top), ...document.querySelector('#viewer .vmd')._outlineState() }; });
	check(`${label} outline: tapping a heading jumps there and closes the list`, !p8.on && p8.top >= 0 && p8.top < 30, JSON.stringify(p8));
	{ // a phone on its side shows the column: a finger drags its grip
		await page.locator('#viewer .vclose').click(); await sleep(300);
		await page.setViewportSize({ width: 844, height: 390 }); await page.evaluate(() => localStorage.setItem('md-outline', '1')); await sleep(200);
		await openFile(page, NOTES); await sleep(250);
		const gp = () => page.evaluate(() => { const v = document.querySelector('#viewer .vmd'), g = v.querySelector('.otgrip'), r = g.getBoundingClientRect(); return { ...v._outlineState(), x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 120), gw: r.width, shown: getComputedStyle(g).display !== 'none', open: !document.querySelector('#viewer').hidden }; });
		const a = await gp();
		await touch('touchStart', [[a.x, a.y]]);
		for (let i = 1; i <= 8; i++) { await touch('touchMove', [[a.x + i * 10, a.y]]); await sleep(20); }
		await touch('touchEnd', []); await sleep(250);
		const b = await gp();
		check(`${label} outline width: on its side a finger drags the column wider (a wider grip for touch), the viewer stays`, a.on && !a.narrow && a.shown && a.gw >= 20 && b.open && Math.abs(b.w - (a.w + 80)) <= 4 && b.kept === b.w, JSON.stringify([a, b]));
		const tap = async () => { await touch('touchStart', [[b.x, a.y]]); await sleep(40); await touch('touchEnd', []); };
		await tap(); await sleep(120); await tap(); await sleep(250);
		const c = await gp();
		check(`${label} outline width: a double tap on the grip puts the default back`, Math.abs(c.w - a.w) <= 1 && c.kept === 0, JSON.stringify(c));
		await page.evaluate(() => { localStorage.removeItem('md-outline'); localStorage.removeItem('outline-width'); });
		await page.setViewportSize({ width: 390, height: 844 }); await sleep(200);
	}
	await page.locator('#viewer .vclose').click(); await sleep(300);
	// the code view pinches too
	await openFile(page, CODE);
	const c0 = await cgeo(page);
	const [qx, qy] = await center(page, '#viewer .view-body');
	await touch('touchStart', [[qx - 40, qy], [qx + 40, qy]]);
	for (let i = 1; i <= 10; i++) { const d = 40 + i * 4; await touch('touchMove', [[qx - d, qy], [qx + d, qy]]); await sleep(20); }
	await touch('touchEnd', []); await sleep(300);
	const cs = await cst(page), c1 = await cgeo(page);
	check(`${label} code: a two-finger pinch sizes the code view, lines and numbers together`, cs.s > 1.6 && cs.s < 2.2 && Math.abs(c1.font / c0.font - cs.s) < 0.02 && Math.abs(c1.gutH - c1.srcH) < 2, JSON.stringify([cs, c0, c1]));
	check(`${label} code: the page itself does not zoom`, (await pageScale(page)) === 1);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/mdzoom-${label}-code.png` });
	await page.close();
}

try {
	const cr = await launch();
	await desktop(cr, 'chromium-desktop');
	await phone(cr, 'chromium-phone');
	await cr.close();
	if (process.env.WEBKIT_EXE) { // WEBKIT_EXE=<pw_run.sh> also runs the desktop part in WebKit (Safari's engine)
		const wk = await webkit.launch({ executablePath: process.env.WEBKIT_EXE });
		await desktop(wk, 'webkit-desktop');
		await wk.close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
server.close();
summary();
