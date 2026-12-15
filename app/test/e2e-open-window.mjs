// ⌘-click, and ⌃/⌘Enter on a focused one, open a link or a chat in a NEW WINDOW (js/shell.js popTarget, Ben's task board 2026-12-03:
// "cmd-enter on selected links or chats should open in new window. as well as cmd-click"); plain click and Enter stay as they were.
// End to end on a THROWAWAY instance this script starts itself, with planted chats: a reply holding a web link, a link to another chat
// and a file path; the sidebar search box's selected chat and its file rows.
//   node app/test/e2e-open-window.mjs        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';

const HERE = import.meta.dirname;
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-owtest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'heron');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(W, { recursive: true });
const tdir = path.join(P, 'projects', enc(PROJ)); await fs.mkdir(tdir, { recursive: true });
const NOTE = path.join(PROJ, 'wader-notes.md'); await fs.writeFile(NOTE, '# Waders\n');
const A = randomUUID(), B = randomUUID(), ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
const plant = async (id, title, said, ago) => {
	const L = (o) => JSON.stringify({ sessionId: id, cwd: PROJ, uuid: randomUUID(), ...o });
	await fs.writeFile(path.join(tdir, id + '.jsonl'), [
		L({ type: 'user', timestamp: ts(ago + 1), message: { role: 'user', content: `tell me about ${title}` } }),
		L({ type: 'assistant', timestamp: ts(ago), message: { role: 'assistant', content: [{ type: 'text', text: said }] } }),
		JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: id }),
	].join('\n') + '\n');
};
await plant(B, 'Egret census', 'Counted the egrets.', 40);
await plant(A, 'Heron links', `See [the report](https://example.com/heron-report), the [egret chat](/#/s/${B}) and \`${NOTE}\`.`, 20);

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const errs = [];
const browser = await launch();
// window.open is recorded (and answered with a stand-in window), so each check sees exactly what would open, and how
const STUB = () => { window.__opens = []; const real = window.open.bind(window); window.open = (u, n, f) => { window.__opens.push({ u, n, f: f || '' }); if (window.__real) return real(u, n, f); return { closed: true, location: { href: 'about:blank', hash: '' }, focus() {} }; }; }; // closed: popOut opens it afresh next time, not focus the stand-in
try {
	const bc = await ctx(browser, 'desktop'); const page = await bc.newPage();
	page.on('pageerror', (e) => errs.push(e.message));
	await page.goto(BASE + `/#/s/${A}`); await page.waitForSelector('#log .prose a[href^="https://example.com"]', { timeout: 15000 }); await sleep(400);
	await page.evaluate(STUB);
	const opens = async () => { await sleep(120); return page.evaluate(() => window.__opens.splice(0)); }; // the open runs just after the event (outOfEvent)
	const sel = { web: '#log a[href^="https://example.com"]', chat: `#log a[data-route="#/s/${B}"]`, file: '#log code.fileref' };
	check('the reply has a web link, a chat link and a file link', await page.evaluate((s) => Object.values(s).every((q) => document.querySelector(q)), sel));

	// ⌘-click
	await page.click(sel.web, { modifiers: ['Meta'] }); let o = await opens();
	check('⌘-click a web link: opens it in a popup window, no opener', o.length === 1 && o[0].u === 'https://example.com/heron-report' && /popup=yes/.test(o[0].f) && /noopener/.test(o[0].f), JSON.stringify(o));
	await page.click(sel.chat, { modifiers: ['Meta'] }); o = await opens();
	check('⌘-click a chat link: pops that chat out (its own named window)', o.length === 1 && o[0].n === `build-pop-${B}` && /popup=yes/.test(o[0].f), JSON.stringify(o));
	check('… and this window stays on its chat', page.url().endsWith(`#/s/${A}`), page.url());
	await page.click(sel.file, { modifiers: ['Meta'] }); o = await opens();
	check('⌘-click a file path: the viewer alone in a popup window', o.length === 1 && o[0].u === '/#/view?p=' + encodeURIComponent(NOTE) && /popup=yes/.test(o[0].f), JSON.stringify(o));
	check('… and the viewer did not open here', await page.evaluate(() => !document.getElementById('viewer') || document.getElementById('viewer').hidden));

	// ⌘Enter / ⌃Enter on the focused link
	await page.focus(sel.web); await page.keyboard.press('Meta+Enter'); o = await opens();
	check('⌘Enter on a focused web link: popup window', o.length === 1 && o[0].u === 'https://example.com/heron-report' && /popup=yes/.test(o[0].f), JSON.stringify(o));
	await page.focus(sel.chat); await page.keyboard.press('Control+Enter'); o = await opens();
	check('⌃Enter on a focused chat link: pops it out', o.length === 1 && o[0].n === `build-pop-${B}`, JSON.stringify(o));
	await page.focus(sel.file); await page.keyboard.press('Meta+Enter'); o = await opens();
	check('⌘Enter on a focused file path: viewer window, not the viewer here', o.length === 1 && o[0].u.startsWith('/#/view?p=') && await page.evaluate(() => !document.getElementById('viewer') || document.getElementById('viewer').hidden), JSON.stringify(o));

	// a real window, not the stand-in: the page opens as a popup
	{
		await page.evaluate((h) => { const a = document.createElement('a'); a.id = 'owself'; a.href = h; a.textContent = 'self'; document.querySelector('#log .prose').append(a); window.__real = true; }, BASE + '/healthz');
		const pend = bc.waitForEvent('page', { timeout: 5000 }).catch(() => null);
		await page.click('#owself', { modifiers: ['Meta'] }); const pop = await pend;
		check('a real ⌘-click opens a new window at the link', Boolean(pop) && (await pop.waitForLoadState('domcontentloaded').then(() => pop.url())).endsWith('/healthz'), pop?.url());
		await pop?.close(); await opens(); await page.evaluate(() => { window.__real = false; document.getElementById('owself').remove(); });
	}

	// plain click / Enter unchanged; a control inside a link is not the link
	await page.focus(sel.file); await page.keyboard.press('Enter'); await sleep(500); o = await opens();
	check('plain Enter on a file path still opens the viewer here', o.length === 0 && await page.evaluate(() => Boolean(document.getElementById('viewer') && !document.getElementById('viewer').hidden)), JSON.stringify(o));
	await page.keyboard.press('Escape'); await sleep(400);
	await page.click(sel.chat); await sleep(800); o = await opens();
	check('plain click on a chat link still switches here, no window', o.length === 0 && page.url().endsWith(`#/s/${B}`), page.url());
	await page.goto(BASE + `/#/s/${A}`); await page.waitForSelector(sel.web, { timeout: 15000 }); await sleep(300); await page.evaluate(STUB);
	await page.evaluate(() => { const a = document.createElement('a'); a.id = 'owctl'; a.href = 'https://example.com/x'; const s = document.createElement('span'); s.setAttribute('role', 'button'); s.id = 'owctlb'; s.textContent = 'pin'; s.onclick = (e) => e.preventDefault(); a.append('row ', s); document.querySelector('#log .prose').append(a); });
	await page.click('#owctlb', { modifiers: ['Meta'] }); o = await opens();
	check('⌘-click on a control inside a link row (pin / copy / hide) opens nothing', o.length === 0, JSON.stringify(o));
	await page.evaluate(() => { const a = document.createElement('a'); a.id = 'owhash'; a.href = '#'; a.textContent = 'jobs.toml'; a.onclick = (e) => { e.preventDefault(); window.__hashClicked = (window.__hashClicked || 0) + 1; }; document.querySelector('#log .prose').append(a); });
	await page.click('#owhash', { modifiers: ['Meta'] }); o = await opens();
	check('⌘-click on an href="#" link with its own onclick (Jobs / Memory file links) opens nothing and its onclick still runs', o.length === 0 && await page.evaluate(() => window.__hashClicked === 1), JSON.stringify(o));
	await page.click(sel.web, { modifiers: ['Meta', 'Shift'] }); o = await opens();
	check('⌘⇧-click is left to the browser', o.length === 0, JSON.stringify(o));

	// the sidebar's search box: ⌘Enter on the selected chat pops it out and keeps the search; plain Enter opens it here
	await page.click('#sq'); await page.fill('#sq', 'egret census');
	await waitFor(() => page.evaluate((id) => document.querySelector(`#sessions .srow[data-id="${id}"].qhit`) || null, B), { timeout: 8000 });
	await page.keyboard.press('Meta+Enter'); await sleep(300); o = await opens();
	check('search: ⌘Enter on the selected chat pops it out', o.length === 1 && o[0].n === `build-pop-${B}`, JSON.stringify(o));
	check('search: … and the search stays as it was', await page.evaluate(() => document.getElementById('sq').value === 'egret census' && document.activeElement?.id === 'sq') && page.url().endsWith(`#/s/${A}`), page.url());
	await page.keyboard.press('Control+Enter'); await sleep(300); o = await opens();
	check('search: ⌃Enter does the same', o.length === 1 && o[0].n === `build-pop-${B}`, JSON.stringify(o));
	// a file row below the chats (files Claude touched / opened): ⌘-click opens the viewer in a window
	await page.fill('#sq', 'wader');
	const fileRow = await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#sessions .sa-row')].findIndex((r) => r.textContent.includes('wader-notes')) >= 0 || null), { timeout: 8000 });
	if (fileRow) {
		await page.locator('#sessions .sa-row', { hasText: 'wader-notes' }).first().click({ modifiers: ['Meta'] }); await sleep(300); o = await opens();
		check('search: ⌘-click on a file result opens the viewer in a window', o.length === 1 && o[0].u === '/#/view?p=' + encodeURIComponent(NOTE), JSON.stringify(o));
		check('search: … and the viewer did not open here', await page.evaluate(() => !document.getElementById('viewer') || document.getElementById('viewer').hidden));
	} else console.log('skip search file row: no file result for "wader" (Related index or touched-files empty)');
	await page.fill('#sq', 'egret census');
	await waitFor(() => page.evaluate((id) => document.querySelector(`#sessions .srow[data-id="${id}"].qhit`) || null, B), { timeout: 8000 });
	await page.keyboard.press('Enter'); await sleep(800); o = await opens();
	check('search: plain Enter still opens the chat here', o.length === 0 && page.url().endsWith(`#/s/${B}`), page.url());

	// the shortcuts list names it
	check('the shortcuts list has the new row', await page.evaluate(() => /open it in a new window/.test(document.documentElement.innerHTML) || null) || await page.evaluate(async () => (await (await fetch('/app.js')).text()).includes('open it in a new window instead of here')));
	check('no page errors', errs.length === 0, errs.join(' | '));
} catch (e) { check('ran without throwing', false, e.stack || e.message); }
finally {
	await browser.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { stdio: 'ignore' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
