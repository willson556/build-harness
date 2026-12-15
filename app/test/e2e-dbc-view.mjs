// CAN databases in the file viewer (Ben, task board 2026-12-11: "can you add a dbc viewer to build"; js/dbc-view.js, js/dbc-parse.js,
// js/can-formats.js, js/dbc-worker.js). On a THROWAWAY instance this script starts itself, with a planted chat whose reply names CAN
// files in a folder with spaces: generated DBCs (J1939, CAN FD, problems, Windows-1252, malformed, 3,000 messages, one trying to
// inject HTML), fixtures in KCD, SYM and ARXML, a .sym that is not a CAN database, and a sparse file over the size limit; plus a
// Markdown link for the inline preview. Checks: nothing CAN loads with the chat; each file opens with the right counts; search,
// sort, node filter, the bit layout and hover, the signal table, keys, Esc, decode (hex and candump, J1939 by PGN), copy, problems,
// Source and back keeping the place, the line links, the New tab view (side by side), the phone's drill-in, the inline preview.
//   node app/test/e2e-dbc-view.mjs        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree). Shots: /tmp/dbc-*.png
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';
import * as G from './fixtures/can/gen.mjs';

const HERE = import.meta.dirname, FIX = path.join(HERE, 'fixtures/can');
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-dbctest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'tug'), CAN = path.join(PROJ, 'CAN db (rev 2)');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(CAN, { recursive: true }); await fs.mkdir(W, { recursive: true });
const tdir = path.join(P, 'projects', enc(PROJ)); await fs.mkdir(tdir, { recursive: true });
const at = (n) => path.join(CAN, n);
const FILES = {
	j1939: at('engine j1939.dbc'), fd: at('fd frame.dbc'), probs: at('problems.dbc'), cp: at('cp1252.dbc'), broken: at('broken.dbc'), big: at('big bus.dbc'),
	xss: at('hostile.dbc'), mux: at('multiplex_2.dbc'), kcd: at('the_homer.kcd'), sym: at('jopp-6.0.sym'), arxml: at('system-4.2.arxml'), notcan: at('linker.sym'), huge: at('huge.dbc'),
};
await fs.writeFile(FILES.j1939, G.j1939Dbc()); await fs.writeFile(FILES.fd, G.fdDbc()); await fs.writeFile(FILES.probs, G.problemsDbc()); await fs.writeFile(FILES.cp, G.cp1252Dbc());
await fs.writeFile(FILES.broken, G.brokenDbc()); await fs.writeFile(FILES.big, G.bigDbc(3000));
await fs.writeFile(FILES.xss, 'VERSION "<img src=x onerror=window.__pwn=1>"\n\nBU_: A\n\nBO_ 1 Evil: 8 A\n SG_ Sig : 0|8@1+ (1,0) [0|0] "<b>u</b>" A\n\nCM_ BO_ 1 "<script>window.__pwn=2</script><img src=x onerror=window.__pwn=3>";\nVAL_ 1 Sig 0 "<i onmouseover=window.__pwn=4>x</i>" ;\n');
for (const k of ['mux', 'kcd', 'sym', 'arxml']) await fs.copyFile(path.join(FIX, path.basename(FILES[k])), FILES[k]);
await fs.writeFile(FILES.notcan, 'just some text\nthat is not a symbol file\n');
await fs.writeFile(FILES.huge, ''); await fs.truncate(FILES.huge, 130 << 20); // sparse: only the size matters

const ID = randomUUID(), ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
const list = Object.values(FILES);
const said = 'The CAN databases:\n\n' + list.map((f) => `- \`${f}\``).join('\n') + `\n\nAnd as a link: [the J1939 one](<${FILES.j1939}>).`;
const L = (o) => JSON.stringify({ sessionId: ID, cwd: PROJ, uuid: randomUUID(), ...o });
await fs.writeFile(path.join(tdir, ID + '.jsonl'), [
	L({ type: 'user', timestamp: ts(3), message: { role: 'user', content: 'where are the dbc files?' } }),
	L({ type: 'assistant', timestamp: ts(2), message: { role: 'assistant', content: [{ type: 'text', text: said }] } }),
	JSON.stringify({ type: 'custom-title', customTitle: 'CAN', sessionId: ID }),
].join('\n') + '\n');

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }

const errs = [];
const browser = await launch();
const text = (page, sel = '#viewer .view-body') => page.evaluate((s) => document.querySelector(s)?.textContent || '', sel);
const ready = (page, root = '#viewer') => waitFor(() => page.evaluate((r) => { const w = document.querySelector(`${r} .dbcwrap`); return w && (w.querySelector('.dbc-main') || w.querySelector('.vmsg:not(:empty)')) && !/Reading the CAN|Loading the CAN/.test(w.textContent) ? true : null; }, root), { timeout: 15000 }).catch(() => null);
async function open(page, fp) {
	await page.keyboard.press('Escape'); await sleep(200);
	if (!(await page.evaluate(() => document.getElementById('viewer')?.hidden !== false))) { await page.keyboard.press('Escape'); await sleep(200); }
	await page.click(`#log code[data-fp="${fp}"]`);
	await ready(page);
}
const rows = (page) => page.$$eval('#viewer .dbc-row', (els) => els.map((e) => e.querySelector('b')?.textContent));
try {
	for (const kind of ['desktop', 'phone']) {
		const c = await ctx(browser, kind);
		await c.addInitScript(() => { window.__copied = []; try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true }); } catch {} });
		const page = await c.newPage();
		const asked = []; page.on('request', (r) => { if (/dbc-|can-formats/.test(r.url())) asked.push(r.url()); });
		page.on('pageerror', (e) => errs.push(`${kind}: ${e.message}`));
		page.on('console', (m) => { if (m.type() === 'error' && !/favicon|401|403/.test(m.text())) errs.push(`${kind} console: ${m.text()}`); });
		await page.goto(BASE + `/#/s/${ID}`); await page.waitForSelector('#log .prose code', { timeout: 15000 }); await sleep(800);
		check(`${kind}: a chat that names CAN files loads none of the viewer`, asked.length === 0, asked.join(' '));
		const fps = await page.$$eval('#log .prose code[data-fp]', (els) => els.map((e) => e.dataset.fp));
		check(`${kind}: every CAN path (spaces, brackets) is a link`, list.every((f) => fps.includes(f)), JSON.stringify(fps));

		// J1939: counts, the PGN column, the message, the bit layout
		await open(page, FILES.j1939);
		let t = await text(page);
		check(`${kind}: J1939 file: summary counts, J1939 protocol, bus speed`, /2 messages · 3 signals · 2 nodes/.test(t) && /ProtocolType J1939/.test(t) && /250 kbit\/s/.test(t), t.slice(0, 300));
		check(`${kind}: no problems found`, /no problems found/.test(t));
		await page.screenshot({ path: `/tmp/dbc-j1939-${kind}.png` });
		if (kind === 'desktop') {
			await sleep(200); t = await text(page, '#viewer .dbc-list');
			check('desktop: the viewer pane (under 600 px) lists messages as cards with the PGN', Boolean(await page.$('#viewer .dbc-list.cards')) && /PGN F004/.test(t), t.slice(0, 600));
			await page.click('#viewer .dbc-row:has-text("EEC1")'); await sleep(300);
			t = await text(page);
			check('desktop: the message opens with its J1939 fields', /PGN 61444 \(0xF004\) · priority 3 · SA 0/.test(t) && /Extended 29-bit/.test(t), t.slice(0, 600));
			const cells = await page.$$eval('#viewer .dbc-cell.sig[data-sig="EngineSpeed"]', (e) => e.length);
			check('desktop: the bit layout draws EngineSpeed as blocks (bytes 3 and 4)', cells === 2, String(cells));
			await page.hover('#viewer .dbc-cell.sig[data-sig="EngineSpeed"]'); await sleep(100);
			check('desktop: hovering a block marks its signal row', await page.evaluate(() => document.querySelector('#viewer tr.dbc-sig[data-sig="EngineSpeed"]')?.classList.contains('hov')));
			await page.screenshot({ path: '/tmp/dbc-message-desktop.png' });
			await page.click('#viewer button:has-text("JSON")'); await sleep(100);
			const js = await page.evaluate(() => window.__copied.at(-1) || '');
			let parsed = null; try { parsed = JSON.parse(js); } catch {}
			check('desktop: Copy JSON gives the message with its signals', parsed?.name === 'EEC1' && parsed.signals.length === 2 && parsed.idHex === '0x0CF00400', js.slice(0, 200));
			await page.click('#viewer .dbc-acts button:has-text("CSV")'); await sleep(100);
			const csv = await page.evaluate(() => window.__copied.at(-1) || '');
			check('desktop: Copy CSV gives the signal table', /^Message,ID,Signal,Start bit/.test(csv) && /EEC1,0x0CF00400,EngineSpeed,24,16,Intel,unsigned,0.125,0,0,8031.875,rpm,Dash/.test(csv), csv.slice(0, 300));
			// decode, from the message's button: hex, then a candump line with another source address (found by PGN)
			await page.click('#viewer button:has-text("Decode a frame")'); await sleep(200);
			await page.fill('#viewer .dbc-hex', '00 7D 7D 40 1F 00 FF FF'); await sleep(400);
			t = await text(page);
			check('desktop: Decode: 1000 rpm and 0 % from the hex', /EngineSpeed80001000rpm/.test(t.replace(/\s/g, '')) && /ActualTorque1250%/.test(t.replace(/\s/g, '')), t.slice(0, 500));
			await page.screenshot({ path: '/tmp/dbc-decode-desktop.png' });
			await page.fill('#viewer .dbcin[aria-label="Message name or CAN ID"]', ''); await page.fill('#viewer .dbc-hex', '18F00417#007D7D401F00FFFF'); await sleep(400);
			t = await text(page);
			check('desktop: Decode a candump line: matched by J1939 PGN with another source address', /matched by J1939 PGN 61444/.test(t) && /1000/.test(t), t.slice(0, 500));
			// CAN FD: 64 bytes in the layout, float and double
			await open(page, FILES.fd); await page.click('#viewer .dbc-row'); await sleep(300);
			check('desktop: CAN FD: a 64-byte layout', (await page.$$eval('#viewer .dbc-grid .dbc-gr', (e) => e.length)) === 64);
			t = await text(page); check('desktop: CAN FD: float and double types', /CAN FD/.test(t) && /float/.test(t) && /double/.test(t));
			await page.screenshot({ path: '/tmp/dbc-fd-desktop.png' });
			// problems: the tab lists them, an overlap is hatched
			await open(page, FILES.probs);
			t = await text(page); check('desktop: problems: the summary counts them', /\d+ problems/.test(t), t.slice(0, 300));
			await page.click('#viewer .dbc-tab[data-tab="problems"]'); await sleep(200);
			t = await text(page);
			check('desktop: Problems lists overlap, past the frame, duplicate ID, no sender', /X and Y share 4 bits/.test(t) && /runs past the 8-byte frame/.test(t) && /ID 0x064 is used by One and Two/.test(t) && /Two has no sender/.test(t), t.slice(0, 600));
			await page.screenshot({ path: '/tmp/dbc-problems-desktop.png' });
			await page.click('#viewer .dbc-probs li:has-text("X and Y share") button:has-text("Open")'); await sleep(300);
			check('desktop: Open from a problem shows the message with the overlap hatched', (await page.$$eval('#viewer .dbc-cell.clash', (e) => e.length)) > 0);
			await page.screenshot({ path: '/tmp/dbc-overlap-desktop.png' });
			// the line link opens the Source at that line, and the database view comes back with its place
			await page.click('#viewer .dbc-dh a[data-fp]'); await sleep(500);
			check('desktop: "line N" opens the Source at the message', Boolean(await page.$('#viewer pre.vsrc')) && Boolean(await page.$('#viewer .vhl')));
			// Windows-1252
			await open(page, FILES.cp); t = await text(page);
			check('desktop: Windows-1252 file: read as Windows-1252', /Text Windows-1252/.test(t), t.slice(0, 300));
			await page.click('#viewer .dbc-row'); await sleep(200); t = await text(page);
			check('desktop: Windows-1252 unit and comment read right (°C, ö, µ)', /°C/.test(t) && /Auflösung 1 µs/.test(t), t.slice(0, 600));
			await page.click('#viewer .vsrcbtn'); await sleep(900);
			check('desktop: its Source shows the text in its own encoding', /Auflösung 1 µs/.test(await text(page, '#viewer pre.vsrc')));
			await page.click('#viewer .vsrcbtn'); await ready(page);
			// malformed: the messages that read, the errors with lines
			await open(page, FILES.broken); await page.click('#viewer .dbc-tab[data-tab="problems"]'); await sleep(200); t = await text(page);
			check('desktop: a malformed file shows its errors with line numbers', /expected the start bit but found "zero"/.test(t) && /line 15/.test(t) && /never closed/.test(t), t.slice(0, 500));
			// hostile text stays text
			await open(page, FILES.xss); await page.click('#viewer .dbc-row'); await sleep(300);
			check('desktop: an opened message takes the whole pane (summary and tabs hidden), Back returns', await page.evaluate(() => getComputedStyle(document.querySelector('#viewer .dbc-top')).display === 'none'));
			await page.click('#viewer .dbc-back'); await sleep(200);
			await page.click('#viewer .dbc-tab[data-tab="values"]'); await sleep(200); await page.hover('#viewer .dbc-pane'); await sleep(100);
			const pwn = await page.evaluate(() => [window.__pwn, document.querySelectorAll('#viewer .dbcwrap img, #viewer .dbcwrap script, #viewer .dbcwrap i[onmouseover]').length]);
			t = await text(page);
			check('desktop: HTML in a file is shown as text, never run', pwn[0] === undefined && pwn[1] === 0 && /<i onmouseover=window.__pwn=4>x<\/i>/.test(t), JSON.stringify(pwn));
			// other formats
			for (const [k, re] of [['kcd', /\d+ messages/], ['sym', /\d+ messages/], ['arxml', /\d+ messages/], ['mux', /\d+ messages/]]) {
				await open(page, FILES[k]); t = await text(page);
				check(`desktop: ${path.basename(FILES[k])} opens (${k.toUpperCase()})`, re.test(t) && new RegExp(`Format ${k === 'mux' ? 'DBC' : k.toUpperCase()}`).test(t), t.slice(0, 200));
			}
			await page.click('#viewer .dbc-row:has-text("Shared")').catch(() => {}); await sleep(300);
			const chips = await page.$$eval('#viewer .dbc-mux .dbc-chip', (e) => e.map((x) => x.textContent));
			check('desktop: a multiplexed message has multiplex value chips', chips.length >= 2 && chips.includes('All'), JSON.stringify(chips));
			await page.screenshot({ path: '/tmp/dbc-mux-desktop.png' });
			await open(page, FILES.notcan); t = await text(page);
			check('desktop: a .sym that is not a CAN database says so', /does not read as a CAN database|No CAN messages/.test(t), t.slice(0, 200));
			await open(page, FILES.huge); t = await text(page);
			check('desktop: a 130 MB file is too big to read here', /Too big to read here \(130 MB\)/.test(t), t.slice(0, 200));
			// the big one: drawn fast, only the rows on screen, search, sort, keys, Esc
			const t0 = Date.now(); await open(page, FILES.big); const ms = Date.now() - t0;
			t = await text(page);
			check(`desktop: 3,000 messages read and drawn (${ms} ms)`, /3,000 messages · 24,000 signals/.test(t) && ms < 6000, t.slice(0, 200));
			const n = (await rows(page)).length; check('desktop: only the rows in view are in the page', n > 5 && n < 80, String(n));
			await page.fill('#viewer .dbcq', 'Sig_2999_3'); await sleep(500);
			let r = await rows(page); t = await text(page, '#viewer .dbc-list');
			check('desktop: search finds a message by one of its signals, and says so', r.length === 1 && r[0] === 'Msg_2999' && /Sig_2999_3/.test(t), JSON.stringify(r));
			await page.fill('#viewer .dbcq', 'Error'); await sleep(500);
			check('desktop: search finds value texts', (await page.evaluate(() => document.querySelector('#viewer .dbc-tab[data-tab="messages"] .n').textContent)) === '3,000');
			await page.focus('#viewer .dbcq'); await page.keyboard.press('Escape'); await sleep(300);
			check('desktop: Esc in the search clears it and keeps the viewer open', (await page.inputValue('#viewer .dbcq')) === '' && await page.evaluate(() => !document.getElementById('viewer').hidden));
			await page.selectOption('#viewer .dbc-sel[aria-label^="Only messages"]', 'ECU3'); await sleep(300);
			check('desktop: the node filter keeps the messages ECU3 sends', (await page.evaluate(() => document.querySelector('#viewer .dbc-tab[data-tab="messages"] .n').textContent)) === '1,000');
			await page.selectOption('#viewer .dbc-sel[aria-label^="Only messages"]', '');
			await page.focus('#viewer .dbc-list'); await page.keyboard.press('Home'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await sleep(200);
			const sel = await page.evaluate(() => document.querySelector('#viewer .dbc-row.on b')?.textContent);
			check('desktop: ↓ moves the selection in the list (ID order: standard IDs first)', sel === 'Msg_3', String(sel));
			await page.click('#viewer .dbc-tab[data-tab="nodes"]'); await sleep(200); t = await text(page);
			check('desktop: Nodes says what each sends and receives', /ECU1/.test(t) && /Sends 1,000/.test(t) && /Receives 3,000/.test(t), t.slice(0, 400));
			await page.screenshot({ path: '/tmp/dbc-nodes-desktop.png' });
			// the New tab view: wide, list and message side by side; its place comes from the pane (handoff)
			await page.click('#viewer .dbc-tab[data-tab="messages"]');
			const tab = await (await ctx(browser, 'desktop', { viewport: { width: 1400, height: 900 } })).newPage(); tab.on('pageerror', (e) => errs.push(`tab: ${e.message}`));
			await tab.goto(BASE + `/#/view?p=${encodeURIComponent(FILES.j1939)}`); await ready(tab, 'body');
			check('desktop: the New tab view shows the list and the message side by side', Boolean(await tab.$('.dbc-main.split .dbc-list')) && Boolean(await tab.$('.dbc-main.split .dbc-detail h3')));
			t = await text(tab, '.dbc-list'); check('desktop: wide, the list has a PGN column', /PGN/.test(t) && /F004/.test(t), t.slice(0, 300));
			t = await text(tab, '.dbc-detail'); check('desktop: wide, the message shows its J1939 fields', /PGN 0 \(0x0000\) · priority 3 · SA 3 \(0x03\) · DA 0/.test(t), t.slice(0, 300));
			await tab.screenshot({ path: '/tmp/dbc-tab-wide.png' });
			await tab.goto(BASE + `/#/view?p=${encodeURIComponent(FILES.big)}`); await ready(tab, 'body');
			await tab.click('.dbc-sh:has-text("Message")'); await tab.click('.dbc-sh:has-text("Message")'); await sleep(300); // the list keeps the selected message in view after a sort
			check('desktop: after a sort the selected message is still in view', (await tab.$$eval('.dbc-row.on', (e) => e.length)) === 1);
			await tab.$eval('.dbc-list', (e) => { e.scrollTop = 0; }); await sleep(300);
			const r2 = await tab.$$eval('.dbc-row b', (e) => e.map((x) => x.textContent));
			check('desktop: sorting by name, descending', r2[0] === 'Msg_999' && (await tab.$('.dbc-sh.on[aria-sort="descending"]')) !== null, JSON.stringify(r2.slice(0, 3)));
			await tab.click('.dbc-row:has-text("Msg_998")'); await sleep(200);
			check('desktop: a click shows that message beside the list', (await text(tab, '.dbc-detail h3')) === 'Msg_998');
			await tab.screenshot({ path: '/tmp/dbc-tab-big.png' });
			await tab.close();
		} else {
			// the phone: cards, a tap opens the message over the list, Back and Esc come back
			check('phone: the list is cards', Boolean(await page.$('#viewer .dbc-list.cards')));
			await page.tap('#viewer .dbc-row:has-text("EEC1")'); await sleep(400);
			check('phone: a tap opens the message (drill-in)', Boolean(await page.$('#viewer .dbc-detail .dbc-back')) && !(await page.$('#viewer .dbc-list')));
			await page.screenshot({ path: '/tmp/dbc-message-phone.png' });
			const wide = await page.evaluate(() => { const g = document.querySelector('#viewer .dbc-grid'); return g ? g.getBoundingClientRect().right <= innerWidth + 1 : false; });
			check('phone: the bit layout fits the screen', wide);
			await page.tap('#viewer .dbc-back'); await sleep(300);
			check('phone: Back returns to the list with the message marked', Boolean(await page.$('#viewer .dbc-row.on')));
			await page.tap('#viewer .dbc-row:has-text("TSC1")'); await sleep(300);
			await page.keyboard.press('Escape'); await sleep(300);
			check('phone: Esc goes back from a message, the viewer stays', Boolean(await page.$('#viewer .dbc-list')) && await page.evaluate(() => !document.getElementById('viewer').hidden));
			await page.tap('#viewer .dbc-tab[data-tab="decode"]'); await sleep(200);
			await page.fill('#viewer .dbcin[aria-label="Message name or CAN ID"]', 'EEC1'); await page.fill('#viewer .dbc-hex', '007D7D401F00FFFF'); await sleep(400);
			check('phone: Decode works', /1000/.test(await text(page)));
			await page.screenshot({ path: '/tmp/dbc-decode-phone.png' });
			await open(page, FILES.big);
			await page.fill('#viewer .dbcq', 'Msg_12'); await sleep(500);
			await page.screenshot({ path: '/tmp/dbc-big-phone.png' });
			check('phone: search on the big file', (await rows(page)).every((x) => x.startsWith('Msg_12')));
		}
		// the inline preview of a Markdown link
		await page.keyboard.press('Escape'); await sleep(200); await page.keyboard.press('Escape'); await sleep(200);
		const det = await page.$('#log details.inldoc:has(.fn:text-is("engine j1939.dbc"))');
		if (det) { await det.evaluate((d) => { d.open = true; }); await waitFor(() => page.evaluate(() => document.querySelector('#log .dbcinl') ? true : null), { timeout: 8000 }).catch(() => null); }
		t = await text(page, '#log .dbcinl');
		check(`${kind}: the inline preview of a linked .dbc shows its messages`, /2 messages/.test(t) && /EEC1/.test(t) && /0x0CF00400/.test(t), t.slice(0, 200));
		if (kind === 'desktop') await page.screenshot({ path: '/tmp/dbc-inline-desktop.png' });
		await page.close();
	}
	check('no page errors', errs.length === 0, errs.join(' | '));
} catch (e) { check('ran without throwing', false, e.stack || e.message); }
finally {
	await browser.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { stdio: 'ignore' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
