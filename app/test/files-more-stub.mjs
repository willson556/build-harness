// Stubbed-page check that the files pane's "Show N more" is a stop for the arrow keys (Ben, 2026-12-03: "make the show more selectable
// via keys ... in file explorer"), no server: node test/files-more-stub.mjs. Desktop only. The chat links 10 files, so "In this chat"
// shows 6 and "Show 4 more": ↓ from the 6th row lands on the button (lit like a row), Enter reveals the rest and the focus goes on to
// the 7th row, ↓ to the 8th; a mouse click on "Show fewer"/"Show more" does not move the focus. Setup shared with files-arrows-stub.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const ID = 'aaaaaaaa-3333-4333-8444-000000000002', CWD = '/tmp/fmore', now = Date.now();
const NAMES = Array.from({ length: 28 }, (_, i) => `file-${String(i + 1).padStart(2, '0')}.txt`);
const SUB = ['one.txt', 'two.txt', 'three.txt'];
const REPLY = 'Notes: ' + NAMES.slice(0, 10).map((n) => `[${n}](${n})`).join(', ') + '.';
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
	const c = await ctx(browser, 'desktop', { serviceWorkers: 'block', viewport: { width: 1280, height: 720 } });
	const page = await c.newPage();
	const stub = await installStub(page, { api, streams });
	await page.goto(stub.url(`#/s/${ID}`));
	await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n === 10));
	await page.locator('#files').click();
	await waitFor(() => page.locator('#viewer .fsec[data-sec="files"] .fmore').count().then((n) => n === 1));
	const sec = '#viewer .fsec[data-sec="files"]';
	const focus = () => page.evaluate((s) => { const a = document.activeElement, sec = document.querySelector(s); const rows = [...sec.querySelectorAll('.vrow')].filter((r) => !r.hidden); return { more: a?.classList.contains('fmore') ? a.textContent : null, idx: rows.indexOf(a?.closest?.('.vrow')), lit: a ? getComputedStyle(a).backgroundColor : '', shown: rows.length }; }, sec);
	check('"In this chat" shows 6 of 10 and a "Show 4 more" button', (await focus()).shown === 6 && (await page.locator(`${sec} .fmore`).textContent()) === 'Show 4 more');
	await page.locator(`${sec} .vrow`).first().focus();
	for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
	check('↓ to the 6th row', (await focus()).idx === 5, JSON.stringify(await focus()));
	await page.keyboard.press('ArrowDown');
	let f = await focus();
	check('↓ once more selects "Show 4 more", lit like a row', f.more === 'Show 4 more' && f.lit !== 'rgba(0, 0, 0, 0)', JSON.stringify(f));
	await page.keyboard.press('ArrowUp');
	check('↑ goes back to the 6th row', (await focus()).idx === 5);
	await page.keyboard.press('ArrowDown');
	// a reply redraws the pane (it links an 11th file): the button stays selected
	await stub.push('/events', { t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: `And [${NAMES[12]}](${NAMES[12]}).` }] });
	await waitFor(() => page.locator(`${sec} .fmore`).textContent().then((t) => t === 'Show 5 more'));
	f = await focus();
	check('a reply redraws the pane: "Show 5 more" is still the selection', f.more === 'Show 5 more', JSON.stringify(f));
	await page.keyboard.press('Enter'); await sleep(150);
	f = await focus();
	check('Enter shows all 11 and the focus goes on to the 7th row', f.shown === 11 && f.idx === 6, JSON.stringify(f));
	await page.keyboard.press('ArrowDown');
	check('↓ goes on to the 8th', (await focus()).idx === 7, JSON.stringify(await focus()));
	await page.locator(`${sec} .fmore`).click(); await sleep(150);
	f = await focus();
	check('a mouse click on "Show fewer" folds them and leaves the focus on the button', f.shown === 6 && f.more === 'Show 5 more', JSON.stringify(f));
	await page.locator(`${sec} .fmore`).click(); await sleep(150);
	check('a mouse click on "Show 5 more" does not move the focus into the rows', (await focus()).more === 'Show fewer', JSON.stringify(await focus()));
	await page.locator('.ffilter').fill('file-0'); await sleep(200);
	check('while filtering the button is not an arrow stop', !(await page.evaluate(() => { const b = document.querySelector('#viewer .fmore'); return b && b.getClientRects().length > 0; })));
	await page.screenshot({ path: '/tmp/files-more-desktop.png' });
	check('no page errors', stub.errors.length === 0, stub.errors.join(' | '));
	await c.close();
} finally { await browser.close(); }
summary();
