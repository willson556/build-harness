// node test/e2e-inline.mjs [port] — inline previews of referenced files in a finished reply, against a SCRIPTED backend
// (the real public/ files, a fake API as in e2e-render.mjs): a code reference with a line gets a folded row whose lines
// are fetched on opening, with the named line marked; a bare path in code gets none; pictures still show.
import http from 'node:http';
import os from 'node:os';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3992;
const SID = '11111111-2222-4333-8444-666666666666';

const SRC = Array.from({ length: 120 }, (_, i) => (i === 41 ? 'export function answer() { return 42; }' : `const v${i + 1} = ${i + 1}; // line ${i + 1}`)).join('\n') + '\n';
const FILES = { 'app/lib/thing.mjs': { lang: 'javascript', text: SRC }, 'deploy/run.sh': { lang: 'bash', text: '#!/bin/sh\necho one\necho two\n' }, 'notes/plan.md': { lang: 'markdown', text: '# Plan\n\none\ntwo\nthree\n' } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const asked = [];

const status = { id: SID, cwd: '/tmp/inline-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Inline test', since: null, activity: null };
let seq = 0; const subs = new Set();
const sent = [];
const push = (ev) => { const line = `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n`; sent.push(line); for (const res of subs) res.write(line); };

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, status, partial: null, project: 'Inline', models: [] })}\n\n`);
		for (const l of sent) res.write(l); // a page that connects later gets the conversation so far
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status });
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === '/api/file') { // the shape server.mjs answers: a trailing :N, :N-M or #LN becomes line/end
		const raw = url.searchParams.get('path'); asked.push(raw + (url.searchParams.get('raw') ? ' raw' : ''));
		const m = /(?::(\d+)(?:-(\d+))?|#L(\d+))$/.exec(raw), name = m ? raw.slice(0, m.index) : raw;
		if (name.endsWith('.png') && !url.searchParams.get('raw')) return json(200, { path: '/tmp/inline-test/' + name, name: path.basename(name), size: PNG.length, kind: 'image', mime: 'image/png' });
		if (name.endsWith('.png')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
		const f = FILES[name]; if (!f) return json(404, { error: 'not found' });
		return json(200, { path: '/tmp/inline-test/' + name, name: path.basename(name), size: f.text.length, kind: name.endsWith('.md') ? 'markdown' : 'text', lang: f.lang, text: f.text, line: m ? Number(m[1] || m[3]) : 0, end: m && m[2] ? Number(m[2]) : 0 });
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

const browser = await launch();
const errors = [];
const REPLY = [
	'The bug is in `app/lib/thing.mjs:42`, and the helper spans [thing.mjs lines 10-12](app/lib/thing.mjs:10-12).',
	'',
	'- the launcher is [run.sh](deploy/run.sh)',
	'- a bare mention of `app/lib/other.mjs` gets no preview',
	'- same line again: `app/lib/thing.mjs:42`',
	'- a note at [plan.md](notes/plan.md:3) and the shot `shots/a.png`',
	'- gone: `app/lib/missing.mjs:7`',
	'- the whole plan: [plan](notes/plan.md)',
].join('\n');

async function run(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message} ${(e.stack || '').split('\n').slice(1, 3).join(' ')}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	if (!seq) { push({ t: 'user', uuid: 'u1', text: 'where is it' }); push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }); push({ t: 'user', uuid: 'u2', text: 'again' }); push({ t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: 'second shot `shots/b.png`' }] }); push({ t: 'user', uuid: 'u2b', text: 'long one' }); push({ t: 'assistant', uuid: 'a2b', blocks: [{ type: 'text', text: Array.from({ length: 40 }, (_, i) => `filler line ${i + 1} of the longer answer`).join('\n\n') }] }); push({ t: 'user', uuid: 'u3', text: 'and again' }); push({ t: 'assistant', uuid: 'a3', blocks: [{ type: 'text', text: 'newest shot `shots/c.png`' }] }); }
	await page.waitForSelector('#log .inlcode', { timeout: 6000 }).catch(async (e) => { console.log((await page.locator('#log').innerHTML()).slice(0, 1500)); throw e; });
	const rows = await page.$$eval('#log .inlcode', (ds) => ds.map((d) => [d.querySelector('.fn').textContent, d.querySelector('summary .sub').textContent, d.open]));
	check(`${label}: one folded row per distinct code reference, none for the bare path or the repeat`, JSON.stringify(rows) === JSON.stringify([['thing.mjs', 'line 42', false], ['thing.mjs', 'lines 10-12', false], ['run.sh', 'preview', false], ['plan.md', 'line 3', false], ['missing.mjs', 'line 7', false]]), JSON.stringify(rows));
	check(`${label}: nothing is fetched for a folded row`, !asked.some((a) => /thing|run\.sh|plan|missing/.test(a)), asked.join(' | '));
	check(`${label}: the picture still shows inline`, (await page.locator('#log .inl-image img').count()) === 3);

	const first = page.locator('#log .inlcode').nth(0);
	await first.locator('summary').click();
	await first.locator('.vsrc').waitFor({ timeout: 5000 });
	const g = await first.evaluate((d) => {
		const gut = d.querySelector('.vgut').textContent.split('\n'), src = d.querySelector('.vsrc'), hl = d.querySelector('.vhl').getBoundingClientRect(), sr = src.getBoundingClientRect();
		const lh = sr.height / gut.length, row = Math.round((hl.top - sr.top) / lh);
		return { first: gut[0], last: gut[gut.length - 1], marked: gut[row], text: src.textContent.split('\n')[row], hlRows: Math.round(hl.height / lh), coloured: Boolean(src.querySelector('.hljs-keyword')), note: d.querySelector('.inlnote').textContent, w: d.getBoundingClientRect().width, pw: d.parentElement.getBoundingClientRect().width, gutPad: getComputedStyle(d.querySelector('.vgut')).marginTop };
	});
	check(`${label}: opening shows the lines around line 42 with numbers`, g.first === '37' && g.last === '50' && g.note === 'lines 37-50 of 120', JSON.stringify(g));
	check(`${label}: the mark sits on line 42's own text`, g.marked === '42' && /answer\(\)/.test(g.text) && g.hlRows === 1, `${g.marked}: ${g.text}`);
	check(`${label}: coloured, and no wider than the reply`, g.coloured && g.w <= g.pw + 1, `${g.w} in ${g.pw}`);

	const range = page.locator('#log .inlcode').nth(1);
	await range.locator('summary').click(); await range.locator('.vsrc').waitFor({ timeout: 5000 });
	const r = await range.evaluate((d) => { const gut = d.querySelector('.vgut').textContent.split('\n'), sr = d.querySelector('.vsrc').getBoundingClientRect(), hl = d.querySelector('.vhl').getBoundingClientRect(), lh = sr.height / gut.length; return { first: gut[0], last: gut[gut.length - 1], at: gut[Math.round((hl.top - sr.top) / lh)], rows: Math.round(hl.height / lh) }; });
	check(`${label}: a range marks all its lines`, r.first === '5' && r.last === '20' && r.at === '10' && r.rows === 3, JSON.stringify(r));

	const sh = page.locator('#log .inlcode').nth(2);
	await sh.locator('summary').click(); await sh.locator('.vsrc').waitFor({ timeout: 5000 });
	check(`${label}: a linked code file with no line shows from the top, nothing marked`, (await sh.locator('.vhl').count()) === 0 && (await sh.locator('.inlnote').innerText()) === 'all 3 lines' && /echo two/.test(await sh.locator('.vsrc').innerText()));

	const gone = page.locator('#log .inlcode').nth(4);
	await gone.locator('summary').click(); await sleep(400);
	check(`${label}: a missing file says so in its row`, /not found/i.test(await gone.locator('.inlbody').innerText()), await gone.locator('.inlbody').innerText());

	await first.locator('.inlcap').click();
	await page.waitForSelector('#viewer:not([hidden]) .vhl', { timeout: 5000 });
	check(`${label}: the caption opens the file viewer at the line`, /thing\.mjs/.test(await page.locator('#viewer').innerText()));
	await page.screenshot({ path: `${process.env.SMOKE_TMP || "/tmp"}/inline-${label}.png`, fullPage: false });
	await page.close();
}

// fold / unfold (Ben, 2026-12-06): three replies, each with a picture; a file row in the first
async function foldTest(label, viewport, extra = {}) {
	const page = await (await browser.newContext({ viewport, ...extra })).newPage();
	page.on('pageerror', (e) => errors.push(`${label} fold pageerror: ${e.message}`));
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	await page.waitForSelector('#log .inl-image .inlbar', { timeout: 8000 });
	await sleep(500);
	const st = () => page.$$eval('#log .inl-image', (hs) => hs.map((x) => ({ folded: x.classList.contains('folded'), exp: x.querySelector('.inlbar-t').getAttribute('aria-expanded'), vis: (x.querySelector('img')?.getBoundingClientRect().height || 0) > 2 })));
	let s = await st();
	check(`${label} fold: untouched pictures are folded in older replies, open in the newest`, s.length === 3 && s[0].folded && s[1].folded && !s[2].folded && s[2].vis && !s[0].vis && s[0].exp === 'false' && s[2].exp === 'true', JSON.stringify(s));
	// a preview with replies below it: folding must not move its bar (at the very end of a short log the pane has to shrink, nothing to hold)
	const bar = page.locator('#log .inl-image').nth(1).locator('.inlbar-t');
	await bar.click(); await sleep(250); // unfold the older one
	await page.evaluate(() => { const l = document.getElementById('log'), b = l.querySelectorAll('.inl-image')[1].querySelector('.inlbar-t'); l.scrollTop += b.getBoundingClientRect().top - l.getBoundingClientRect().top - 120; });
	await sleep(250);
	const top = async () => (await bar.boundingBox()).y;
	await bar.scrollIntoViewIfNeeded(); await sleep(300); const t0 = await top(); await bar.click(); await sleep(250);
	s = await st();
	check(`${label} fold: pressing the bar folds it to the name line, and the bar stays put`, s[1].folded && !s[1].vis && Math.abs((await top()) - t0) <= 1, `${t0} -> ${await top()} ${JSON.stringify(s[1])}`);
	await page.locator('#log .inl-image').nth(2).locator('.inlbar-t').click(); await sleep(250); // the newest: folds too
	s = await st(); check(`${label} fold: the newest folds as well`, s[2].folded && !s[2].vis, JSON.stringify(s[2]));
	await page.reload(); await page.waitForSelector('#log .inl-image .inlbar', { timeout: 8000 }); await sleep(500);
	s = await st();
	check(`${label} fold: the folded state is remembered after a reload`, s[2].folded && s[1].folded, JSON.stringify(s));
	await page.locator('#log .inl-image').nth(2).locator('.inlbar-t').click(); await page.locator('#log .inl-image').nth(0).locator('.inlbar-t').click(); await sleep(250);
	await page.reload(); await page.waitForSelector('#log .inl-image .inlbar', { timeout: 8000 }); await sleep(500);
	s = await st();
	check(`${label} fold: an older preview Ben opened stays open, an untouched one stays folded`, !s[0].folded && s[0].vis && s[1].folded && !s[2].folded && s[2].vis, JSON.stringify(s));
	// the file row: its open state is remembered too
	const doc = page.locator('#log .inldoc:not(.inlcode)').first();
	await doc.locator('summary').click(); await doc.locator('.inlbody h1').waitFor({ timeout: 5000 });
	await page.reload(); await page.waitForSelector('#log .inldoc', { timeout: 8000 });
	await page.locator('#log .inldoc:not(.inlcode)').first().locator('.inlbody h1').waitFor({ timeout: 5000 });
	check(`${label} fold: an opened file row opens again after a reload`, await page.locator('#log .inldoc:not(.inlcode)').first().evaluate((d) => d.open));
	// the footer's Fold: same behaviour, same memory, and the header comes back into view
	const inView = (loc) => loc.evaluate((e) => { const r = e.getBoundingClientRect(), l = document.getElementById('log').getBoundingClientRect(); return r.top >= l.top - 1 && r.bottom <= l.bottom + 1; });
	const pic = page.locator('#log .inl-image').nth(2); await pic.scrollIntoViewIfNeeded();
	await pic.locator('.inlfold').click(); await sleep(250);
	check(`${label} fold: the footer's Fold folds a picture, its bar in view`, (await pic.evaluate((x) => x.classList.contains('folded'))) && await inView(pic.locator('.inlbar-t')));
	await page.reload(); await page.waitForSelector('#log .inl-image .inlbar', { timeout: 8000 }); await sleep(500);
	check(`${label} fold: the picture folded from the footer stays folded after a reload`, await page.locator('#log .inl-image').nth(2).evaluate((x) => x.classList.contains('folded')));
	const row = page.locator('#log .inldoc:not(.inlcode)').first(); await row.locator('.inlfold').scrollIntoViewIfNeeded();
	const lb = await page.locator('#log').boundingBox(); await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2); await page.mouse.wheel(0, -40); await sleep(300); // a reader scrolling: the transcript stops following the end
	if (!(await row.locator('.inlfold').isVisible())) await row.locator('.inlfold').scrollIntoViewIfNeeded();
	await row.locator('.inlfold').click(); await sleep(250);
	check(`${label} fold: the footer's Fold closes a file row, its header in view`, !(await row.evaluate((d) => d.open)) && await inView(row.locator('summary')));
	await page.reload(); await page.waitForSelector('#log .inldoc', { timeout: 8000 }); await sleep(500);
	check(`${label} fold: a row closed from the footer stays closed after a reload`, !(await page.locator('#log .inldoc:not(.inlcode)').first().evaluate((d) => d.open)));
	await page.locator('#log .inl-image').nth(0).scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/inline-fold-${label}.png` });
	// folded, the Open button still opens the viewer and the full-size link stays on the picture
	await page.locator('#log .inl-image').nth(1).locator('.inlopen').click();
	await page.waitForSelector('#viewer:not([hidden])', { timeout: 5000 });
	check(`${label} fold: Open on a folded preview opens the viewer`, true);
	check(`${label} fold: the full-size link is still under an open picture`, (await page.locator('#log .inl-image').nth(2).locator('.inlcap').count()) === 1);
	await page.close();
}

try {
	await run('desktop', { width: 1300, height: 900 });
	asked.length = 0;
	await run('phone', { width: 390, height: 844 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	await foldTest('desktop', { width: 1300, height: 560 });
	await foldTest('phone', { width: 390, height: 560 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
summary();
