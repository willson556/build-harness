// Files, links and media in the Quick thought search (js/quick-find-refs.js, js/quick-find.js, GET /api/find/refs, lib/find-refs.mjs;
// Ben, 2026-12-15: layout C with chips, sources pins + written in chats, "make sure the quick search is still fully and intuitively
// keyboard navigable. make sure it isn't noisy and excludes missing files"), end to end on a THROWAWAY instance this script starts:
// a chat whose reply links an existing file, a missing one, a folder, eight pictures and two web links (one with a token), a pinned link
// in another chat; then the API (missing and folder left out, the token masked), the desktop keys (Tab through the chips, ← → on a row,
// ↓ ↑ ← → in the picture grid, Space previews, Enter opens the viewer) and the phone (chips by tap, a tap on a picture, a hold on a file).
//   node app/test/e2e-quick-find-refs.mjs [outdir]        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';

const OUT = process.argv[2] || '/tmp/e2e-quick-find-refs';
const HERE = import.meta.dirname;
await fs.mkdir(OUT, { recursive: true });
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-qfrefs-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'aviary');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(W, { recursive: true }); await fs.mkdir(path.join(PROJ, 'gauge-dir'));
const tdir = path.join(P, 'projects', enc(PROJ)); await fs.mkdir(tdir, { recursive: true });
const ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAqRZ1WIAAAAASUVORK5CYII=', 'base64');
await fs.writeFile(path.join(PROJ, 'gauge-report.md'), '# Gauge report\n\nThe gauge reads 212 W.\n');
for (let i = 1; i <= 8; i++) await fs.writeFile(path.join(PROJ, `gauge-shot-${i}.png`), PNG);
const KEY = 'sk-ant-api03-' + 'Qx7Lm2Np9Rs4Tv6Wy8Za1Bc3De5Fg7Hi9Jk0Lm';
async function plant(title, lines, ago = 30) {
	const id = randomUUID(), L = (o) => JSON.stringify({ sessionId: id, cwd: PROJ, uuid: randomUUID(), ...o });
	await fs.writeFile(path.join(tdir, id + '.jsonl'), [...lines.map(([who, text], i) => L({ type: who === 'u' ? 'user' : 'assistant', timestamp: ts(ago - i), message: { role: who === 'u' ? 'user' : 'assistant', content: who === 'u' ? text : [{ type: 'text', text }] } })), JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: id })].join('\n') + '\n');
	return id;
}
const shots = Array.from({ length: 8 }, (_, i) => `![shot ${i + 1}](${PROJ}/gauge-shot-${i + 1}.png)`).join('\n');
const GAUGE = await plant('Gauge dashboards', [['u', 'make the gauge dashboard'], ['a', `Wrote \`${PROJ}/gauge-report.md\` and the old \`${PROJ}/gauge-old.md\` is gone; the folder is \`${PROJ}/gauge-dir/\`.\n\nThe panel lives at https://grafana.example.com/d/gauge?orgId=1 and the [shared gauge](https://grafana.example.com/public/gauge?token=${KEY}).\n\n${shots}`]]);
const NOTES = await plant('Kitchen notes', [['u', 'the kettle is fine'], ['a', 'Noted.']], 90);

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const errs = [];
const browser = await launch();
try {
	// ---- API
	await api('PATCH', `/api/sessions/${NOTES}`, { pin: { kind: 'link', ref: 'https://pinned.example.net/gauge-guide', on: true, label: 'Gauge guide' } });
	const r = await waitFor(async () => { const x = await api('GET', '/api/find/refs?q=gauge'); return x.j.items?.some((i) => i.kind === "media") && !x.j.pending && !x.j.partial ? x.j : null; }, { timeout: 30000 });
	const names = (r?.items || []).map((i) => `${i.kind}:${i.name}`);
	check('api: the written file, the pictures and both web links are found', names.includes('file:gauge-report.md') && names.filter((n) => n.startsWith('media:')).length === 8 && (r?.items || []).filter((i) => i.kind === 'link' && /grafana/.test(i.href)).length === 2, JSON.stringify(names));
	check('api: a missing file and a folder only written about are left out', !names.some((n) => /gauge-old|gauge-dir/.test(n)), JSON.stringify(names));
	const pinned = r?.items?.find((i) => i.href === 'https://pinned.example.net/gauge-guide');
	check('api: a pinned link is found, says pinned and which chat', pinned?.how?.[0] === 'pinned' && pinned.chat?.id === NOTES, JSON.stringify(pinned));
	const tok = r?.items?.find((i) => /token=/.test(i.href || ''));
	check('api: a token in a link is masked in what is shown', tok && !tok.show.includes(KEY.slice(14, 30)) && /\[redacted\]/.test(tok.show), tok?.show);
	check('api: each row says the chat it came from', r?.items?.filter((i) => i.kind !== 'link' || i.how[0] !== 'pinned').every((i) => i.chat?.id === GAUGE), JSON.stringify(r?.items?.map((i) => i.chat?.title)));
	check('api: counts per kind', r?.counts?.media === 8 && r.counts.file === 1 && r.counts.link === 3, JSON.stringify(r?.counts));
	check('api: nothing typed, nothing listed', ((await api('GET', '/api/find/refs?q=')).j.items || []).length === 0);

	const chipsOf = () => [...document.querySelectorAll('.qf-chip')].map((b) => `${b.dataset.chip}${b.classList.contains('on') ? '*' : ''}:${b.lastChild.textContent}`).join(' ');
	const sel = () => { const e = document.querySelector('.qf-list [aria-selected="true"]'); return e ? (e.classList.contains('qf-tile') ? 'tile:' + e.getAttribute('aria-label') : e.querySelector('.qf-name')?.textContent) : null; };
	const mode = () => document.querySelector('.qf-mode .qf-what')?.textContent || '';
	// ---- desktop
	{
		const page = await (await ctx(browser, 'desktop')).newPage();
		page.on('pageerror', (e) => errs.push(`desktop: ${e.message}`));
		await page.goto(BASE + '/#/'); await page.waitForSelector('#sessions .srow', { timeout: 15000 }); await sleep(300);
		await page.keyboard.press('Control+k'); await page.waitForSelector('.thoughtsheet .qf-chips', { state: 'attached' });
		check('desktop: no chips before anything is typed (hidden, their space kept)', await page.evaluate(() => { const c = document.querySelector('.qf-chips'); return c?.classList.contains('off') && getComputedStyle(c).visibility === 'hidden' && c.offsetHeight > 0; }));
		await page.keyboard.type('gauge');
		const c0 = await waitFor(() => page.evaluate((f) => { const c = eval(f)(); return /media:8/.test(c) ? c : null; }, chipsOf.toString()), { timeout: 10000 });
		check('desktop: chips with counts, All on', /^all\*:\d+ chats:\d+ file:1 link:3 media:8$/.test(c0 || ''), c0);
		const all = await page.evaluate(() => ({ heads: [...document.querySelectorAll('.qf-head')].map((x) => x.firstChild.textContent), tiles: document.querySelectorAll('.qf-grid .qf-tile').length, imgs: [...document.querySelectorAll('.qf-grid img')].filter((i) => i.complete && i.naturalWidth > 0).length }));
		check('desktop: All shows the chats, one line of 4 pictures, the file and links', all.heads.includes('Chats') && all.heads.includes('Media') && all.heads.includes('Files') && all.heads.includes('Links') && all.tiles === 4, JSON.stringify(all));
		check('desktop: the mode line names the next chip', /Tab: Chats/.test(await page.evaluate(() => document.querySelector('.qf-mode .qf-hint')?.textContent || '')), await page.evaluate(() => document.querySelector('.qf-mode')?.textContent));
		await page.screenshot({ path: path.join(OUT, 'desktop-all.png') });
		await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
		check('desktop: Tab twice from the box: Files, the box keeps the caret', /file\*/.test(await page.evaluate(chipsOf)) && await page.evaluate(() => document.activeElement?.matches('.thoughtsheet textarea')), await page.evaluate(chipsOf));
		check('desktop: Files lists only files', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.qf-row:not(.qf-top) .qf-name')].map((x) => x.textContent))) === '["gauge-report.md"]');
		await page.keyboard.press('Shift+Tab');
		check('desktop: Shift+Tab goes back to Chats', /chats\*/.test(await page.evaluate(chipsOf)));
		await page.keyboard.press('Tab'); await page.keyboard.press('ArrowDown');
		check('desktop: ↓ picks the file; Enter opens it', (await page.evaluate(sel)) === 'gauge-report.md' && /open “gauge-report\.md”/.test(await page.evaluate(mode)), await page.evaluate(mode));
		await page.keyboard.press('Tab');
		check('desktop: Tab on the file: Open its chat', /open “Gauge dashboards”/.test(await page.evaluate(mode)), await page.evaluate(mode));
		await page.keyboard.press('Tab');
		check('desktop: then Copy path', /copy path/.test(await page.evaluate(mode)), await page.evaluate(mode));
		await page.keyboard.press('Tab');
		await page.keyboard.press('Space');
		const pk = await waitFor(() => page.evaluate(() => { const p = document.querySelector('.qf-peek:not([hidden])'); return p ? { t: p.textContent, btns: [...p.querySelectorAll('.qp-acts button')].map((b) => b.textContent) } : null; }), { timeout: 3000 });
		check('desktop: Space previews the file: its path, where it came from, its actions', pk && pk.t.includes('gauge-report.md') && pk.t.includes(PROJ) && /Gauge dashboards/.test(pk.t) && pk.btns.join('|') === 'Open|Open its chat|Copy path|Close', JSON.stringify(pk));
		await page.keyboard.press('Escape');
		check('desktop: Esc closes the preview, the sheet stays', await page.evaluate(() => document.querySelector('.qf-peek').hidden && !document.getElementById('sheet').hidden));
		await page.keyboard.press('ArrowRight');
		check('desktop: → on a row: the next chip (Links), its first row picked', /link\*/.test(await page.evaluate(chipsOf)) && (await page.evaluate(sel)) !== null, `${await page.evaluate(chipsOf)} ${await page.evaluate(sel)}`);
		const ln = await page.evaluate(() => [...document.querySelectorAll('.qf-row:not(.qf-top)')].map((x) => x.querySelector('.qf-sub1')?.textContent || ''));
		check('desktop: Links: the token shows as hidden, never in the page text', ln.some((t) => /•••• hidden/.test(t)) && !(await page.evaluate(() => document.querySelector('.qf-list').textContent)).includes(KEY.slice(14, 30)), JSON.stringify(ln));
		await page.keyboard.press('ArrowRight');
		check('desktop: → again: Media, the first picture picked', /media\*/.test(await page.evaluate(chipsOf)) && (await page.evaluate(sel)) === 'tile:gauge-shot-1.png', `${await page.evaluate(chipsOf)} ${await page.evaluate(sel)}`);
		await page.screenshot({ path: path.join(OUT, 'desktop-media.png') });
		const walk = [];
		for (const k of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowUp']) { await page.keyboard.press(k); walk.push(await page.evaluate(sel)); }
		check('desktop: the grid walks by arrows: → 2, ↓ 6, ← 5, ↓ stays on the last line, ↑ 1, ↑ the box', walk.map((x) => x?.replace(/tile:gauge-shot-|\.png/g, '')).join(',') === '2,6,5,5,1,Send as a quick thought', JSON.stringify(walk));
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('Space');
		check('desktop: Space on a picture: the preview shows it large', Boolean(await waitFor(() => page.evaluate(() => { const i = document.querySelector('.qf-peek:not([hidden]) img.qp-pic'); return i && i.complete && i.naturalWidth > 0 ? true : null; }), { timeout: 4000 })));
		await page.keyboard.press('Escape');
		await page.keyboard.press('Enter');
		check('desktop: Enter on a picture opens it in the chat it came from (Ben\'s pick): that chat, the picture shown, the sheet closed', Boolean(await waitFor(() => page.evaluate((id) => (document.getElementById('sheet').hidden && location.hash === `#/s/${id}` && (document.querySelector('.voverlay:not([hidden]), #viewer:not([hidden])') || /gauge-shot-1/.test(document.body.innerText))) || null, GAUGE), { timeout: 6000 })), await page.evaluate(() => location.hash));
		await page.screenshot({ path: path.join(OUT, 'desktop-opened.png') });
		await page.close();
	}
	// ---- phone
	{
		const page = await (await ctx(browser, 'phone')).newPage();
		page.on('pageerror', (e) => errs.push(`phone: ${e.message}`));
		await page.goto(BASE + '/#/quick-thought'); await page.waitForSelector('.thoughtsheet textarea', { timeout: 15000 });
		await page.locator('.thoughtsheet textarea').fill('gauge'); await page.locator('.thoughtsheet textarea').dispatchEvent('input');
		await waitFor(() => page.evaluate((f) => /media:8/.test(eval(f)()) || null, chipsOf.toString()), { timeout: 10000 });
		check('phone: a line of 3 pictures in All', (await page.evaluate(() => document.querySelectorAll('.qf-grid .qf-tile').length)) === 3);
		await page.screenshot({ path: path.join(OUT, 'phone-all.png') });
		await page.tap('.qf-chip[data-chip="file"]');
		check('phone: a tap on Files shows the files', /file\*/.test(await page.evaluate(chipsOf)));
		const box = await page.locator('.qf-row[data-key^="r:"]').first().boundingBox();
		await page.mouse.move(box.x + 40, box.y + 20); await page.mouse.down(); await sleep(700); await page.mouse.up();
		check('phone: holding a file previews it', Boolean(await waitFor(() => page.evaluate(() => /gauge-report\.md/.test(document.querySelector('.qf-peek:not([hidden])')?.textContent || '') || null), { timeout: 3000 })));
		await page.screenshot({ path: path.join(OUT, 'phone-peek.png') });
		await page.click('.qp-acts .qp-close');
		await page.tap('.qf-chip[data-chip="media"]');
		await page.screenshot({ path: path.join(OUT, 'phone-media.png') });
		await page.tap('.qf-tile[aria-label="gauge-shot-2.png"]');
		check('phone: a tap on a picture opens its chat with the picture in the viewer', Boolean(await waitFor(() => page.evaluate((id) => (location.hash === `#/s/${id}` && !document.querySelector('#viewer[hidden]') && /gauge-shot-2/.test(document.getElementById('viewer')?.innerText || '')) || null, GAUGE), { timeout: 6000 })), await page.evaluate(() => location.hash));
		await page.screenshot({ path: path.join(OUT, 'phone-opened.png') });
		await page.close();
	}
	check('no page errors', errs.length === 0, errs.join(' | '));
} finally {
	await browser.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { stdio: 'ignore' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
