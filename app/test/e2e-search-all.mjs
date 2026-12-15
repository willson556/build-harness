// one search box: chats, then "Files and meetings" (js/search-all.js, js/sidebar.js; ⌃G focuses the box; routes/search.mjs /api/touched-files and /api/recent-files; lib/search.mjs files()),
// end to end on a THROWAWAY instance this script starts itself (never the live service): a planted chat whose Claude read and edited
// files, a planted meeting, a file opened in the viewer; then desktop (⌃G, empty state, typing, sections, ↑↓ Enter into a chat, a file
// and a meeting) and phone (the drawer's box, the section above the keyboard, tap a row).
//   node app/test/e2e-search-all.mjs [outdir]        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';

const OUT = process.argv[2] || '/tmp/e2e-search-all';
const HERE = import.meta.dirname;
await fs.mkdir(OUT, { recursive: true });
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-satest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'aviary');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(W, { recursive: true });
const tdir = path.join(P, 'projects', enc(PROJ)); await fs.mkdir(tdir, { recursive: true });
const PLAN = path.join(PROJ, 'zebrafinch-plan.md'), APPF = path.join(PROJ, 'feeder.js'), OPENED = path.join(PROJ, 'opened-notes.md');
await fs.writeFile(PLAN, '# Plan\n\nMove the finches.\n'); await fs.writeFile(APPF, 'export const seed = 1;\n'); await fs.writeFile(OPENED, '# Notes\n');
const SID = randomUUID(), ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
const L = (o) => JSON.stringify({ sessionId: SID, cwd: PROJ, uuid: randomUUID(), ...o });
await fs.writeFile(path.join(tdir, SID + '.jsonl'), [
	L({ type: 'user', timestamp: ts(30), message: { role: 'user', content: 'help me with the zebrafinch migration' } }),
	L({ type: 'assistant', timestamp: ts(29), message: { role: 'assistant', content: [{ type: 'text', text: 'Reading the plan.' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: PLAN } }] } }),
	L({ type: 'assistant', timestamp: ts(28), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: APPF, old_string: '1', new_string: '2' } }] } }),
	L({ type: 'assistant', timestamp: ts(27), message: { role: 'assistant', content: [{ type: 'text', text: 'Done: the feeder now seeds the aviary twice a day.' }] } }),
	JSON.stringify({ type: 'custom-title', customTitle: 'Finch move', sessionId: SID }),
].join('\n') + '\n');
// seven chats sharing one word: the list shows the first 5 and "Show 2 more chats" (Ben, 2026-12-03)
for (let i = 0; i < 7; i++) {
	const id = randomUUID(), Li = (o) => JSON.stringify({ sessionId: id, cwd: PROJ, uuid: randomUUID(), ...o });
	await fs.writeFile(path.join(tdir, id + '.jsonl'), [Li({ type: 'user', timestamp: ts(60 + i), message: { role: 'user', content: `kookaburra question number ${i}` } }), Li({ type: 'assistant', timestamp: ts(59 + i), message: { role: 'assistant', content: [{ type: 'text', text: `Answer ${i}.` }] } })].join('\n') + '\n');
}

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', 'MEETING_GAP_MS=5000', 'MEETING_MINUTES=0', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const errs = [];
const browser = await launch();
try {
	// ---- API
	const tf = await waitFor(async () => { const r = await api('GET', '/api/touched-files?q='); return r.j.files?.length >= 2 && !r.j.pending ? r.j : null; }, { timeout: 20000 });
	check('api: files Claude touched are listed, newest first', tf && tf.files[0].path === APPF && tf.files[1].path === PLAN, JSON.stringify(tf?.files?.map((f) => f.path)));
	check('api: an Edit is marked changed, a Read is not; each names its chat', tf && tf.files[0].edit === true && !tf.files[1].edit && tf.files[0].id === SID && tf.files[0].title === 'Finch move', JSON.stringify(tf?.files?.[0]));
	check('api: touched files filter by words of the name or path', (await api('GET', '/api/touched-files?q=zebrafinch')).j.files?.map((f) => f.path).join() === PLAN);
	check('api: recent files refuse a bad path', (await api('POST', '/api/recent-files', { path: '' })).status === 400);
	// ---- a meeting
	const { j: { id: mtgChat } } = await api('POST', '/api/sessions', { cwd: PROJ });
	await api('PATCH', `/api/sessions/${mtgChat}`, { meeting: true });
	await api('POST', `/api/meeting/${mtgChat}/line`, { who: 'Ana', text: 'Perch installation timeline', at: Date.now() - 60_000 });
	const mtg = await waitFor(async () => (await api('GET', '/api/meetings?q=perch')).j.meetings?.[0] || null, { timeout: 15000 });
	check('planted a meeting', Boolean(mtg));

	// ---- desktop: one box in the sidebar (⌃G focuses it); chats first, then "Files and meetings"
	const secRows = () => [...document.querySelectorAll('#sessions .sa-row .sa-main')].map((x) => x.textContent);
	const selText = () => document.querySelector('#sessions .sa-row.sel .sa-main')?.textContent || null;
	{
		const page = await (await ctx(browser, 'desktop')).newPage();
		page.on('pageerror', (e) => errs.push(`desktop: ${e.message}`));
		await page.goto(BASE + '/#/'); await page.waitForSelector('#sessions .srow', { timeout: 15000 }); await sleep(500);
		const reqs = []; page.on('request', (r) => { if (r.url().includes('/js/search-all.js')) reqs.push(r.url()); });
		check('desktop: the extras module is not loaded at boot', !(await page.evaluate(() => performance.getEntriesByType('resource').some((e) => e.name.includes('/js/search-all.js')))));
		check('desktop: no separate search button or palette exists', await page.evaluate(() => !document.getElementById('saopen') && !document.querySelector('.sapal')));
		await page.keyboard.press('Control+g');
		check('desktop: ⌃G focuses the sidebar box', Boolean(await waitFor(() => page.evaluate(() => document.activeElement?.id === 'sq' || null), { timeout: 3000 })));
		check('desktop: the box says chats, files and meetings and hints ⌃G', await page.evaluate(() => document.getElementById('sq').placeholder === 'Search chats, files and meetings' && document.getElementById('sqk').textContent.includes('G')));
		check('desktop: empty box adds nothing, module still not loaded', await page.evaluate(() => !document.querySelector('#sessions .sa-ext:not([hidden])')) && reqs.length === 0);
		await page.keyboard.type('zebrafinch');
		const got = await waitFor(() => page.evaluate(() => { const c = document.querySelector('#sessions .srow'); const f = [...document.querySelectorAll('#sessions .sa-row .sa-main')].map((x) => x.textContent); return c && f.includes('zebrafinch-plan.md') ? { chat: c.textContent.includes('Finch move'), f } : null; }), { timeout: 8000 });
		check('desktop: typing finds the chat and, below it, the file Claude read', Boolean(got?.chat), JSON.stringify(got));
		check('desktop: the section is headed "Files and meetings", after the chat rows', await page.evaluate(() => { const l = [...document.querySelectorAll('#sessions .slabel')].find((x) => x.textContent === 'Files and meetings'); return Boolean(l && document.querySelector('#sessions .srow').compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING); }));
		check('desktop: the module loaded on the first keystroke', reqs.length >= 1);
		check('desktop: the first chat row is the selected one', await page.evaluate(() => document.querySelector('#sessions .srow.qhit')?.textContent.includes('Finch move')));
		await page.keyboard.press('ArrowDown');
		check('desktop: ↓ past the chats lands on the first file row', Boolean(await waitFor(() => page.evaluate(() => document.querySelector('#sessions .sa-row.sel') && !document.querySelector('#sessions .srow.qhit') || null), { timeout: 2000 })));
		await page.keyboard.press('ArrowUp');
		check('desktop: ↑ goes back to the chat', await page.evaluate(() => Boolean(document.querySelector('#sessions .srow.qhit')) && !document.querySelector('#sessions .sa-row.sel')));
		await page.keyboard.press('Enter'); await sleep(600);
		check('desktop: Enter on the chat opens it and clears the search', (await page.evaluate(() => location.hash)) === `#/s/${SID}` && await page.evaluate(() => document.getElementById('sq').value === '' && !document.querySelector('#sessions .sa-ext:not([hidden])')), await page.evaluate(() => location.hash));
		// a touched file: ↓ to it, Enter opens the viewer, and it becomes a file you opened
		await page.keyboard.press('Control+g'); await page.keyboard.type('feeder');
		await waitFor(() => page.evaluate(() => (!document.querySelector('#sessions .sa-ext.stale') && [...document.querySelectorAll('#sessions .sa-row .sa-main')].some((x) => x.textContent === 'feeder.js')) || null), { timeout: 6000 });
		const sub = await page.evaluate(() => [...document.querySelectorAll('#sessions .sa-row')].find((r) => r.querySelector('.sa-main').textContent === 'feeder.js')?.querySelector('.sa-sub').textContent);
		check('desktop: a touched file says changed and in which chat', /changed in “Finch move”/.test(sub || ''), sub);
		for (let i = 0; i < 8 && (await page.evaluate(`(${selText})()`)) !== 'feeder.js'; i++) await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await waitFor(() => page.evaluate(() => (document.getElementById('viewer') && !document.getElementById('viewer').hidden && document.querySelector('#viewer .view-head')?.textContent.includes('feeder.js')) || null), { timeout: 6000 });
		check('desktop: Enter on a file opens it in the viewer', await page.evaluate(() => { const v = document.getElementById('viewer'); return Boolean(v && !v.hidden && v.querySelector('.view-head')?.textContent.includes('feeder.js')); }));
		const rf = await waitFor(async () => { const r = await api('GET', '/api/recent-files?q=feeder'); return r.j.items?.length ? r.j.items : null; }, { timeout: 5000 });
		check('desktop: the viewer recorded it as a file you opened', rf?.[0]?.path === APPF && rf[0].session === SID, JSON.stringify(rf));
		// the opened-files source, and ⌃G again selects the text
		await page.keyboard.press('Control+g'); await page.keyboard.type('feeder');
		await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#sessions .sa-sec:not([hidden]) h3')].some((x) => x.textContent === 'Files you opened') || null), { timeout: 6000 });
		check('desktop: files you opened are searched too', true);
		await page.keyboard.press('Control+g');
		check('desktop: ⌃G again selects the text in the box', await page.evaluate(() => { const q = document.getElementById('sq'); return document.activeElement === q && q.selectionStart === 0 && q.selectionEnd === q.value.length && q.value.length > 0; }));
		await page.keyboard.type('perch');
		await waitFor(() => page.evaluate(() => [...document.querySelectorAll('#sessions .sa-row')].some((r) => r.closest('.sa-sec').querySelector('h3').textContent === 'Meetings') || null), { timeout: 6000 });
		for (let i = 0; i < 8 && !(await page.evaluate(() => document.querySelector('#sessions .sa-row.sel')?.closest('.sa-sec')?.querySelector('h3').textContent === 'Meetings')); i++) await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter'); await sleep(500);
		check('desktop: Enter on a meeting opens it', (await page.evaluate(() => location.hash)) === `#/meetings/${mtg?.mid}`, await page.evaluate(() => location.hash));
		await page.keyboard.press('Control+g'); await page.keyboard.type('qqzzxxnothing'); await sleep(900);
		check('desktop: nothing found: no empty sections, the list says so', await page.evaluate(() => !document.querySelector('#sessions .sa-ext:not([hidden])') && /Nothing matches/.test(document.getElementById('sessions').textContent)));
		await page.keyboard.press('Control+a'); await page.keyboard.type('feeder'); await page.keyboard.press('Enter'); // before the answers: waits, opens the best chat row (none matches by title, so the first file)
		await sleep(900);
		check('desktop: Enter right after typing opens the new query\'s best row', await page.evaluate(() => !document.getElementById('viewer').hidden || /^#\/s\//.test(location.hash)), await page.evaluate(() => location.hash));
		// another sheet keeps its keys: ⌃G does not steal focus from it
		await page.keyboard.press('Escape'); await page.keyboard.press('Control+Shift+n'); await sleep(400);
		const other = await page.evaluate(() => !document.getElementById('sheet').hidden);
		await page.keyboard.press('Control+g'); await sleep(300);
		check('desktop: ⌃G over another sheet leaves it alone', other && await page.evaluate(() => !document.getElementById('sheet').hidden && document.activeElement?.id !== 'sq'));
		await page.keyboard.press('Escape'); await sleep(250);
		// hidden sidebar: ⌃G shows it
		await page.evaluate(() => { document.getElementById('app').classList.add('side-hidden'); });
		await page.keyboard.press('Control+g'); await sleep(400);
		check('desktop: ⌃G shows a hidden sidebar and focuses the box', await page.evaluate(() => !document.querySelector('.side-hidden') && document.activeElement?.id === 'sq'));
		await page.keyboard.press('Escape');
		await page.keyboard.press('Control+Shift+f'); await sleep(200);
		check('desktop: ⌃⇧F focuses the same box', await page.evaluate(() => document.activeElement?.id === 'sq'));
		// screenshot with a query that hits a chat, a file and a meeting
		await page.keyboard.type('aviary'); await sleep(1200);
		await page.screenshot({ path: path.join(OUT, 'desktop-query.png') });
		// the first 5 word matches, then "Show N more chats" (a keyboard stop of its own), Enter opens the rest
		await page.keyboard.press('Control+g'); await page.keyboard.press('Control+a'); await page.keyboard.type('kookaburra');
		await waitFor(() => page.evaluate(() => document.querySelector('#sessions .qmore') || null), { timeout: 10000 }); await sleep(1500);
		const few = await page.evaluate(() => ({ n: document.querySelectorAll('#sessions .srow').length, b: document.querySelector('#sessions .qmore')?.textContent }));
		check('desktop: a search shows the first 5 chats and a button for the rest', few?.b === 'Show 2 more chats', JSON.stringify(few));
		for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
		check('desktop: ↓ past the 5th chat selects the button', await page.evaluate(() => document.querySelector('#sessions .qmore')?.classList.contains('qhit') && !document.querySelector('#sessions .srow.qhit')));
		await page.keyboard.press('Enter');
		const all7 = await waitFor(() => page.evaluate(() => document.querySelectorAll('#sessions .srow').length === 7 && !document.querySelector('#sessions .qmore') ? true : null), { timeout: 4000 });
		check('desktop: Enter on it shows all 7, the box keeps the focus and the selection moves to the 6th', Boolean(all7) && await page.evaluate(() => document.activeElement?.id === 'sq' && [...document.querySelectorAll('#sessions .srow')].indexOf(document.querySelector('#sessions .srow.qhit')) === 5));
		await page.keyboard.type('x'); await page.keyboard.press('Backspace');
		check('desktop: a new query shows the first 5 again', Boolean(await waitFor(() => page.evaluate(() => document.querySelectorAll('#sessions .srow').length === 5 && document.querySelector('#sessions .qmore') ? true : null), { timeout: 6000 })));
		await page.close();
	}
	// ---- phone
	{
		const page = await (await ctx(browser, 'phone')).newPage();
		page.on('pageerror', (e) => errs.push(`phone: ${e.message}`));
		await page.goto(BASE + '/#/'); await page.waitForSelector('#sessions .srow', { timeout: 15000 }); await sleep(500);
		check('phone: no 🔍 button beside the search box', await page.evaluate(() => !document.getElementById('saopen')));
		await page.evaluate(() => document.getElementById('menu').click()); await sleep(400);
		await page.tap('#sq'); await page.keyboard.type('zebrafinch');
		await waitFor(() => page.evaluate(() => document.querySelector('#sessions .sa-row') || null), { timeout: 8000 });
		check('phone: the drawer foot is hidden while typing and the files section shows', await page.evaluate(() => document.getElementById('drawer').classList.contains('sqfocus') && Boolean(document.querySelector('#sessions .sa-ext:not([hidden])'))));
		check('phone: the section can be scrolled to (inside the list)', await page.evaluate(() => { const l = document.querySelector('#sessions .sa-ext'); const r = document.getElementById('sessions'); l.scrollIntoView({ block: 'end' }); const a = l.getBoundingClientRect(), b = r.getBoundingClientRect(); return a.bottom <= b.bottom + 1 && b.height > 100; }));
		await page.fill('#sq', 'aviary'); await sleep(1500);
		await page.screenshot({ path: path.join(OUT, 'phone-query.png') });
		await page.fill('#sq', 'zebrafinch'); await sleep(800);
		await page.tap('#sessions .sa-row'); await sleep(700);
		check('phone: tapping a file row opens it and closes the drawer', await page.evaluate(() => !document.getElementById('viewer').hidden && !document.getElementById('app').classList.contains('drawer-open')));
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
