// node test/e2e-link-rclick.mjs [port] — a right-click on a link or a file path in a reply selects the whole of it, against a
// SCRIPTED backend (the real public/ files, a fake API as in e2e-inline.mjs). Ben, 2026-11-30: right-clicking a Markdown link or a
// path selected only the word under the pointer and the highlight cleared. Chromium on Linux does not pick a word on right-click
// as the Mac does, so this checks build's own part: the whole link/path ends up selected, the message box lets go of the focus,
// a bigger selection is kept, the Files list keeps its own menu, and a plain click still opens the viewer.
// The keyboard side (2026-12-14, js/shortcuts.js): ⌥⇧K lists the reply's links and Enter on a filtered one opens it; ⌥⇧L then Tab
// reaches a link; ⌥Enter on a focused link is its right-click (the whole link selected); F6 moves the focus out of the message box.
import http from 'node:http';
import os from 'node:os';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, check, summary, sleep } from './lib/browser.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3993;
const SID = '11111111-2222-4333-8444-777777777777';

const SRC = Array.from({ length: 120 }, (_, i) => (i === 41 ? 'export function answer() { return 42; }' : `const v${i + 1} = ${i + 1}; // line ${i + 1}`)).join('\n') + '\n';
const FILES = { 'app/lib/thing.mjs': { lang: 'javascript', text: SRC }, 'deploy/run.sh': { lang: 'bash', text: '#!/bin/sh\necho one\necho two\n' }, 'notes/plan.md': { lang: 'markdown', text: '# Plan\n\none\ntwo\nthree\n' } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const asked = [];

const status = { id: SID, cwd: '/tmp/inline-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Rclick test', since: null, activity: null };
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
const REPLY = 'See [the release notes page](https://example.com/notes) and the file `app/lib/thing.mjs:42` for details, plus [run.sh](deploy/run.sh).';
const page = await (await browser.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
try {
	await page.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(300);
	push({ t: 'user', uuid: 'u1', text: 'where is it' }); push({ t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] });
	await page.waitForSelector('#log code.fileref', { timeout: 6000 });
	const sel = () => page.evaluate(() => String(getSelection()));
	const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
	const rclick = async (loc, dx = 0.5) => { const b = await loc.boundingBox(); await page.mouse.click(b.x + b.width * dx, b.y + b.height / 2, { button: 'right' }); await sleep(150); };

	const ext = page.locator('#log a[href^="https://example.com"]');
	await page.locator('#input').focus();
	await rclick(ext);
	check('right-click on a Markdown link selects the whole link text', (await sel()) === 'the release notes page', JSON.stringify(await sel()));
	check('and the message box gave up the focus (so the highlight stays)', (await active()) !== 'input', await active());
	await sleep(400);
	check('the selection is still there a moment later', (await sel()) === 'the release notes page', JSON.stringify(await sel()));

	await page.evaluate(() => getSelection().removeAllRanges()); await page.locator('#input').focus();
	const code = page.locator('#log code.fileref');
	await rclick(code, 0.8);
	check('right-click on a path in code selects the whole path', (await sel()) === 'app/lib/thing.mjs:42', JSON.stringify(await sel()));
	check('no viewer opened by the right-click', (await page.locator('#viewer:not([hidden])').count()) === 0);

	const fl = page.locator('#log a[data-fp]').first();
	await rclick(fl);
	check('right-click on a file link selects its text', (await sel()) === 'run.sh', JSON.stringify(await sel()));

	// a selection he made that reaches past the link stays
	await page.evaluate(() => { const p = document.querySelector('#log code.fileref').closest('p'); getSelection().selectAllChildren(p); });
	const whole = await sel();
	await rclick(ext);
	check('a bigger selection that holds the link is kept', (await sel()) === whole && whole.length > 40, JSON.stringify(await sel()).slice(0, 80));

	// part of a path he selected himself stays (not widened to the whole path)
	await page.evaluate(() => { const t = document.querySelector('#log code.fileref').firstChild; const r = document.createRange(); r.setStart(t, 4); r.setEnd(t, 7); getSelection().removeAllRanges(); getSelection().addRange(r); });
	await rclick(code, 0.2);
	check('part of a path he selected stays as it is', (await sel()) === 'lib', JSON.stringify(await sel()));

	// the keyboard: ⌥⇧K the links in the chat, Enter opens; ⌥⇧L + Tab reaches a link, ⌥Enter on it is its right-click; F6 leaves the box
	await page.evaluate(() => getSelection().removeAllRanges()); await page.locator('#input').focus();
	await page.keyboard.press('Alt+Shift+KeyK'); await page.waitForSelector('#sheet:not([hidden]) .optc', { timeout: 4000 });
	const names = await page.$$eval('#sheet .optc b', (b) => b.map((x) => x.textContent));
	check('⌥⇧K lists the links of the reply', ['the release notes page', 'app/lib/thing.mjs:42', 'run.sh'].every((n) => names.includes(n)), names.join(' | '));
	await page.keyboard.type('thing'); await sleep(100); await page.keyboard.press('Enter');
	await page.waitForSelector('#viewer:not([hidden])', { timeout: 5000 }).then(() => check('Enter on the filtered link opens it (the viewer)', true), () => check('Enter on the filtered link opens it (the viewer)', false));
	await page.keyboard.press('Escape'); await sleep(400); if (await page.locator('#viewer:not([hidden])').count()) { await page.keyboard.press('Escape'); await sleep(400); }
	await page.locator('#input').focus(); await page.keyboard.press('Alt+Shift+KeyL'); await sleep(100);
	let hit = null; for (let i = 0; i < 12 && !hit; i++) { await page.keyboard.press('Tab'); hit = await page.evaluate(() => { const a = document.activeElement; return a?.closest?.('#log') && a.matches('a[href], code.fileref') ? a.textContent : null; }); }
	check('⌥⇧L then Tab reaches a link in the reply', Boolean(hit), String(hit));
	await page.keyboard.press('Alt+Enter'); await sleep(200);
	check('⌥Enter on the focused link is its right-click (the whole link selected)', (await sel()) === hit, JSON.stringify(await sel()));
	await page.evaluate(() => getSelection().removeAllRanges()); await page.locator('#input').focus(); await page.keyboard.press('F6'); await sleep(150);
	check('F6 moves the focus out of the message box to the next area', (await active()) !== 'input', await active());

	// a plain click still opens the viewer
	await page.evaluate(() => getSelection().removeAllRanges());
	await code.click();
	await page.waitForSelector('#viewer:not([hidden])', { timeout: 5000 });
	check('a plain click on the path still opens the viewer', true);
	await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/link-rclick.png` });
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
summary();
