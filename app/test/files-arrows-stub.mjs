// Stubbed-page check that the arrow keys' highlight follows the selection in the files pane and the viewer's folder lists
// (Ben, 2026-12-02, task board: "the highlighting for item selection in file explorer seems broken when navigating with arrows"), no
// server: node test/files-arrows-stub.mjs. Desktop only (phones have no arrow keys). What it guards:
// - exactly one row is lit at every step, the one with focus, even with the mouse resting over another row (its hover look used to
//   stay, a second "selection" that also jumped as the list scrolled under the pointer); moving the mouse brings hover back;
// - the selected row is never under the pane's sticky filter bar (going up it scrolled in behind it);
// - a redraw of the pane's chat sections (a reply or tool step arriving, the meetings list loading) keeps the selected row selected
//   (it was redrawn away, so the highlight vanished and the next arrow started over at the top);
// - from a row's own pin button the arrow goes to the next row, not the first;
// - Back (Alt+←) lights the row the folder or file was opened from, in the pane and in a folder view.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const ID = 'aaaaaaaa-3333-4333-8444-000000000001', CWD = '/tmp/farrows', now = Date.now();
const NAMES = Array.from({ length: 28 }, (_, i) => `file-${String(i + 1).padStart(2, '0')}.txt`);
const SUB = ['one.txt', 'three.txt', 'two.txt']; // in name order: folder lists are sorted on the page (files-sort-stub)
const REPLY = 'Notes: ' + NAMES.slice(0, 5).map((n) => `[${n}](${n})`).join(', ') + '.';
const status = { id: ID, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Arrows', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: ID, cwd: CWD, account: 'personal', project: 'farrows', title: 'Arrows', firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
		const abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs === CWD) return { path: CWD, name: 'farrows', kind: 'dir', entries: [{ name: 'sub', dir: true }, ...NAMES.map((name) => ({ name, dir: false, size: 9 }))] };
		if (abs === `${CWD}/sub`) return { path: abs, name: 'sub', kind: 'dir', entries: SUB.map((name) => ({ name, dir: false, size: 3 })) };
		return { path: abs, name: abs.split('/').pop(), size: 9, kind: 'text', lang: 'text', text: 'some text\n', line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/meetings': { meetings: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${ID}`]: { status }, [`/api/sessions/${ID}/older`]: { events: [], older: 0 }, [`/api/sessions/${ID}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${ID}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'farrows', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] };

// the focused row, every lit row (a background), and whether the focused one is fully in sight (not under the sticky filter bar)
const look = (page) => page.evaluate(() => {
	const a = document.activeElement, name = (e) => e ? (e.dataset.fp || e.textContent || '').split('/').pop().trim().slice(0, 30) : '';
	const lit = [...document.querySelectorAll('#viewer .vrow')].filter((r) => r.offsetParent && getComputedStyle(r).backgroundColor !== 'rgba(0, 0, 0, 0)');
	const row = a?.closest?.('#viewer .vrow'), r = row?.getBoundingClientRect();
	const seen = r ? [r.top + 2, r.bottom - 2].every((y) => row.contains(document.elementFromPoint(r.left + 30, y))) : false;
	return { row: name(row), isRow: Boolean(row), lit: lit.map(name), litOk: lit.length === 1 && lit[0] === row, seen };
});

const browser = await launch();
try {
	const c = await ctx(browser, 'desktop', { serviceWorkers: 'block', viewport: { width: 1280, height: 560 } });
	const page = await c.newPage();
	const stub = await installStub(page, { api, streams });
	await page.goto(stub.url(`#/s/${ID}`));
	await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === 5));
	await page.locator('#files').click();
	await waitFor(() => page.locator('#viewer .vfiles .fdir .vrow').count().then((n) => n > 20));
	const total = await page.evaluate(() => [...document.querySelectorAll('#viewer .vrow')].filter((r) => !r.closest('[hidden]')).length);

	// down the whole list from the filter, the mouse resting over a row in the middle of the pane
	const box = await page.locator('#viewer .view-body').boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await sleep(100);
	await page.locator('.ffilter').focus();
	const bad = [];
	for (let i = 0; i < total; i++) { await page.keyboard.press('ArrowDown'); await sleep(20); const s = await look(page); if (!s.isRow || !s.litOk || !s.seen) bad.push(`↓${i}: ${s.row} lit=${s.lit.join('+')} seen=${s.seen}`); }
	check(`down ${total} rows: only the selected row is lit (the resting pointer's row is not), and it is in sight`, !bad.length, bad.slice(0, 4).join(' | '));
	check('down: ends on the last row', (await look(page)).row === NAMES.at(-1), (await look(page)).row);
	bad.length = 0;
	for (let i = 0; i < total; i++) { await page.keyboard.press('ArrowUp'); await sleep(20); const s = await look(page); if (!s.isRow || !s.litOk || !s.seen) bad.push(`↑${i}: ${s.row} lit=${s.lit.join('+')} seen=${s.seen}`); }
	check('up the whole list: one lit row, never behind the sticky filter bar', !bad.length, bad.slice(0, 4).join(' | '));
	const other = await page.locator('.vfiles .fsec[data-sec="files"] .frow').nth(2).boundingBox();
	await page.mouse.move(other.x + other.width / 2, other.y + other.height / 2, { steps: 3 }); await sleep(100);
	check('moving the mouse brings back its hover look', (await look(page)).lit.length === 2, (await look(page)).lit.join('+'));

	// a redraw of the chat sections (a reply arriving) keeps the selection
	await page.locator('.ffilter').focus();
	for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
	const before = (await look(page)).row;
	await stub.push('/events', { t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: `And [${NAMES[10]}](${NAMES[10]}).` }] });
	await waitFor(() => page.locator('.vfiles .fsec[data-sec="files"] .frow').count().then((n) => n === 6), { timeout: 3000 });
	await sleep(300);
	let s = await look(page);
	check('a reply redraws the pane: the selected row stays selected and lit', s.isRow && s.litOk && s.row === before, `${before} -> ${s.row || 'nothing'} lit=${s.lit.join('+')}`);
	await page.keyboard.press('ArrowDown'); s = await look(page);
	const order = await page.evaluate(() => [...document.querySelectorAll('#viewer .vrow')].filter((r) => !r.closest('[hidden]')).map((r) => (r.dataset.fp || '').split('/').pop()));
	check('and the next ↓ goes on from it, not from the top', s.row === order[order.indexOf(before) + 1], `${before} -> ${s.row}`);

	// from a row's own pin button
	await page.locator('.vfiles .fsec[data-sec="files"] .frow').nth(1).locator('.fpin').focus();
	await page.keyboard.press('ArrowDown'); s = await look(page);
	check('↓ from a row\'s pin button goes to the next row', s.row === order[2], `${s.row} (want ${order[2]})`);

	// Back lights the row it came from: a folder from the pane, then a file from that folder's view
	await page.evaluate(() => [...document.querySelectorAll('#viewer .fdir .vrow')].find((r) => /\bsub$/.test(r.dataset.fp || ''))?.focus());
	await page.keyboard.press('Enter');
	await waitFor(() => page.locator('#viewer .vpath').innerText().then((t) => t.endsWith('/sub')).catch(() => false));
	await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
	check('in the folder view: the arrows walk its rows', (await look(page)).row === 'three.txt', (await look(page)).row);
	await page.keyboard.press('Enter');
	await waitFor(() => page.locator('#viewer .vpath').innerText().then((t) => t.endsWith('three.txt')).catch(() => false));
	await page.keyboard.press('Alt+ArrowLeft');
	await waitFor(() => page.locator('#viewer .vpath').innerText().then((t) => t.endsWith('/sub')).catch(() => false)); await sleep(100);
	s = await look(page);
	check('Back to the folder view: the file it was opened from is lit', s.row === 'three.txt' && s.litOk, `${s.row} lit=${s.lit.join('+')}`);
	await page.keyboard.press('Alt+ArrowLeft');
	await waitFor(() => page.locator('#viewer .vfiles .fdir .vrow').count().then((n) => n > 20)); await sleep(200);
	s = await look(page);
	check('Back to the pane: the folder row it was opened from is lit and in sight', s.row === 'sub' && s.litOk && s.seen, `${s.row || 'nothing'} lit=${s.lit.join('+')} seen=${s.seen}`);
	await page.keyboard.press('ArrowDown');
	check('and ↓ goes on from it', (await look(page)).row === NAMES[0], (await look(page)).row);
	await page.screenshot({ path: '/tmp/files-arrows-desktop.png' });
	check('no page errors', stub.errors.length === 0, stub.errors.join(' | '));
	await c.close();
} finally { await browser.close(); }
summary();
