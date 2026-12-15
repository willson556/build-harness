// Stubbed-page check that folder listings sort by a click on a column header (Ben, 2026-12-14, task board: "the build harness file
// explorer should let me sort directory listings by most recent or by title by clicking the column header"), no server:
// node test/files-sort-stub.mjs. Desktop: the files pane's Folder section and a folder view in the viewer; Name and Modified headers,
// a second click reverses, folders stay first, the choice is kept (localStorage dir-sort) and reaches the next listing, the arrow keys
// walk the new order and focus stays on its row, a listing the server cut (more than 500) is fetched again with sort=recent.
// Phone: the headers are 44 px tap targets and sort on a tap.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const ID = 'aaaaaaaa-4444-4333-8444-000000000001', CWD = '/tmp/fsort', now = Date.now(), H = 3600_000;
// names and ages chosen so the name order and the age order differ (age in hours)
const FILES = [['apple.txt', 5], ['banana.txt', 1], ['cherry.txt', 9], ['date.txt', 3], ['file-2.txt', 7], ['file-10.txt', 2]];
const DIRS = [['zeta', 4], ['alpha', 8]];
const BIG = Array.from({ length: 12 }, (_, i) => [`big-${String(i).padStart(2, '0')}.txt`, 30 - i]);
const ent = ([name, age], dir) => ({ name, dir: dir || undefined, size: 9, mtime: now - age * H });
const listing = () => [...DIRS.map((d) => ent(d, true)), ...FILES.map((f) => ent(f))]; // in no particular order: the page sorts
const status = { id: ID, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Sort', account: 'personal' };
const asked = [];
const api = {
	'GET /api/sessions': { sessions: [{ id: ID, cwd: CWD, account: 'personal', project: 'fsort', title: 'Sort', firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const u = new URL(r.url, 'http://x'), p = u.searchParams.get('path') || '', abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		asked.push(abs + (u.searchParams.get('sort') ? ' sort=' + u.searchParams.get('sort') : ''));
		if (abs === CWD) return { path: CWD, name: 'fsort', kind: 'dir', mtime: now, entries: listing() };
		if (abs === `${CWD}/zeta`) return { path: abs, name: 'zeta', kind: 'dir', mtime: now, entries: [ent(['b.txt', 1]), ent(['a.txt', 2])] };
		if (abs === `${CWD}/alpha`) { // a listing the server cut: it answers in the order asked for, as routes/files.mjs does
			const so = u.searchParams.get('sort') || 'name', rev = /desc|asc/.test(so) ? -1 : 1, e = BIG.map((b) => ent(b)).sort((a, b) => rev * (so.startsWith('recent') ? b.mtime - a.mtime : a.name.localeCompare(b.name)));
			return { path: abs, name: 'alpha', kind: 'dir', mtime: now, entries: e.slice(0, 5), more: e.length - 5 };
		}
		return { path: abs, name: abs.split('/').pop(), size: 9, kind: 'text', lang: 'text', text: 'some text\n', line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/meetings': { meetings: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${ID}`]: { status }, [`/api/sessions/${ID}/older`]: { events: [], older: 0 }, [`/api/sessions/${ID}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${ID}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'fsort', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'Nothing linked.' }] }, { t: 'caughtup' }] };

const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true }), age = Object.fromEntries([...FILES, ...DIRS]);
const want = {
	name: [...DIRS.map((d) => d[0]).sort(byName), ...FILES.map((f) => f[0]).sort(byName)],
	'name-desc': [...DIRS.map((d) => d[0]).sort(byName).reverse(), ...FILES.map((f) => f[0]).sort(byName).reverse()],
	recent: [...DIRS.map((d) => d[0]).sort((a, b) => age[a] - age[b]), ...FILES.map((f) => f[0]).sort((a, b) => age[a] - age[b])],
	'recent-asc': [...DIRS.map((d) => d[0]).sort((a, b) => age[b] - age[a]), ...FILES.map((f) => f[0]).sort((a, b) => age[b] - age[a])],
};
const LIST = (scope) => scope; // the list element itself: the pane's .fdir, a folder view's .vdir
const order = (page, scope) => page.evaluate((s) => [...document.querySelectorAll(`${s} .vrow`)].filter((r) => !r.textContent.startsWith('▸ ..')).map((r) => (r.dataset.fp || '').split('/').pop()), LIST(scope));
const heads = (page, scope) => page.evaluate((s) => [...document.querySelectorAll(`${s} .vdsort`)].map((b) => `${b.textContent}${b.classList.contains('on') ? '*' : ''}${b.querySelector('svg') ? '^' : ''}`).join(' | '), LIST(scope));
const click = (page, scope, which) => page.locator(`${LIST(scope)} .vdsort[data-sort="${which}"]`).click();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const browser = await launch();
try {
	{ // desktop
		const c = await ctx(browser, 'desktop', { serviceWorkers: 'block' });
		const page = await c.newPage();
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose').count().then((n) => n > 0));
		await page.locator('#files').click();
		const P = '#viewer .vfiles .fdir';
		await waitFor(() => page.locator(`${P} .vrow`).count().then((n) => n >= 8));
		check('pane: a Name | Modified header over the folder', /^Name\*\^? \| Modified$/.test(await heads(page, P)), await heads(page, P));
		check('pane: by name at first, folders first, numbers in order', same(await order(page, P), want.name), (await order(page, P)).join(' '));
		await click(page, P, 'recent'); await sleep(50);
		check('Modified: newest first, folders still first', same(await order(page, P), want.recent), (await order(page, P)).join(' '));
		check('Modified: its header is marked', /Modified\*\^/.test(await heads(page, P)) && !/Name\*/.test(await heads(page, P)), await heads(page, P));
		check('the choice is kept in this browser', await page.evaluate(() => localStorage.getItem('dir-sort')) === 'recent');
		await click(page, P, 'recent'); await sleep(50);
		check('Modified again: oldest first', same(await order(page, P), want['recent-asc']), (await order(page, P)).join(' '));
		await click(page, P, 'name'); await sleep(50);
		check('Name: A to Z again', same(await order(page, P), want.name), (await order(page, P)).join(' '));
		await click(page, P, 'name'); await sleep(50);
		check('Name again: Z to A', same(await order(page, P), want['name-desc']), (await order(page, P)).join(' '));
		check('a sort click asks the server nothing (rows move, no refetch)', !asked.some((a) => /sort=/.test(a)) && asked.filter((a) => a === CWD).length === 1, asked.join(', '));

		// the arrow keys walk the shown order, and a re-sort keeps focus on the same row
		await click(page, P, 'recent'); await sleep(50);
		await page.locator('.ffilter').focus();
		for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown'); // the .. row, then three
		const at = () => page.evaluate(() => (document.activeElement?.dataset?.fp || '').split('/').pop());
		const r3 = await at(), firstRows = await page.evaluate(() => [...document.querySelectorAll('#viewer .vfiles .fdir .vrow')].filter((r) => !r.textContent.startsWith('▸ ..')).slice(0, 3).map((r) => (r.dataset.fp || '').split('/').pop()));
		check('↓ walks the rows in their sorted order', r3 === firstRows[2], `${r3} vs ${firstRows.join(',')}`);
		await page.evaluate(() => document.activeElement?.closest('.vdir')?.querySelector('.vdsort[data-sort="name"]')?.click()); await sleep(50);
		check('focus stays on its row through a re-sort', (await at()) === r3, await at());

		// a folder view in the viewer: the same headers and the kept choice (now name)
		await page.evaluate(() => [...document.querySelectorAll('#viewer .fdir .vrow')].find((r) => /\/zeta$/.test(r.dataset.fp || ''))?.click());
		await waitFor(() => page.locator('#viewer .vpath').innerText().then((t) => t.endsWith('zeta')).catch(() => false));
		const V = '#viewer .view-body > .vdir';
		await waitFor(() => page.locator(`${V} .vdsort`).count().then((n) => n === 2));
		check('folder view: headers too, by the kept choice (name)', /Name\*/.test(await heads(page, V)) && same(await order(page, V), ['a.txt', 'b.txt']), `${await heads(page, V)} · ${(await order(page, V)).join(' ')}`);
		await click(page, V, 'recent'); await sleep(50);
		check('folder view: Modified sorts it', same(await order(page, V), ['b.txt', 'a.txt']), (await order(page, V)).join(' '));
		await page.keyboard.press('Alt+ArrowLeft');
		await waitFor(() => page.locator('#viewer .vfiles .fdir .vrow').count().then((n) => n >= 8));
		check('back in the pane: the folder comes in the new choice (Modified)', same(await order(page, P), want.recent), (await order(page, P)).join(' '));
		check('with Modified chosen, a listing is asked for sort=recent (the server cuts at 500)', asked.at(-1) === `${CWD} sort=recent`, asked.at(-1));

		// a cut listing is fetched again on a switch between name and recent
		await page.evaluate(() => [...document.querySelectorAll('#viewer .fdir .vrow')].find((r) => /\/alpha$/.test(r.dataset.fp || ''))?.click());
		await waitFor(() => page.locator('#viewer .vpath').innerText().then((t) => t.endsWith('alpha')).catch(() => false));
		await waitFor(() => order(page, V).then((o) => o.length === 5));
		check('cut listing: the newest five (asked sorted)', same(await order(page, V), ['big-11.txt', 'big-10.txt', 'big-09.txt', 'big-08.txt', 'big-07.txt']), (await order(page, V)).join(' '));
		const n0 = asked.length;
		await click(page, V, 'name');
		await waitFor(() => order(page, V).then((o) => o[0] === 'big-00.txt'), { timeout: 3000 });
		check('cut listing: Name fetches it again and shows the first five by name', same(await order(page, V), ['big-00.txt', 'big-01.txt', 'big-02.txt', 'big-03.txt', 'big-04.txt']) && asked.slice(n0).includes(`${CWD}/alpha`), `${(await order(page, V)).join(' ')} · ${asked.slice(n0).join(', ')}`);
		check('cut listing: focus is back on the header that was clicked', await page.evaluate(() => document.activeElement?.matches('.vdsort.on[data-sort="name"]')), await page.evaluate(() => document.activeElement?.className));
		await click(page, V, 'name');
		await waitFor(() => order(page, V).then((o) => o[0] === 'big-11.txt'), { timeout: 3000 });
		check('cut listing: Z to A fetches the LAST five names, not the first five reversed', same(await order(page, V), ['big-11.txt', 'big-10.txt', 'big-09.txt', 'big-08.txt', 'big-07.txt']) && asked.at(-1) === `${CWD}/alpha sort=name-desc`, `${(await order(page, V)).join(' ')} · ${asked.at(-1)}`);
		await click(page, V, 'name'); await waitFor(() => order(page, V).then((o) => o[0] === 'big-00.txt'), { timeout: 3000 });
		check('a page or picture URL never carries the sort (its cache stays)', await page.evaluate(() => [...document.querySelectorAll('img[src*="/api/file"], iframe[src*="/api/file"]')].every((e) => !/sort=/.test(e.src))));
		check('cut listing: still says how many are not shown', /7 more not shown/.test(await page.locator('#viewer .view-body').innerText()));
		await page.screenshot({ path: '/tmp/files-sort-desktop.png' });
		check('desktop: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
	{ // phone
		const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
		const page = await c.newPage();
		await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.removeItem('dir-sort'); } });
		const stub = await installStub(page, { api, streams });
		await page.goto(stub.url(`#/s/${ID}`));
		await waitFor(() => page.locator('#log .prose').count().then((n) => n > 0));
		await page.evaluate(() => document.getElementById('files').click());
		const P = '#viewer .vfiles .fdir';
		await waitFor(() => page.locator(`${P} .vrow`).count().then((n) => n >= 8));
		const hgt = await page.locator(`${P} .vdsort`).first().evaluate((b) => b.getBoundingClientRect().height);
		check('phone: the headers are 44 px tap targets', hgt >= 44, String(hgt));
		await page.locator(`${P} .vdsort[data-sort="recent"]`).tap(); await sleep(50);
		check('phone: a tap on Modified sorts', same(await order(page, P), want.recent), (await order(page, P)).join(' '));
		await page.screenshot({ path: '/tmp/files-sort-phone.png' });
		check('phone: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
} finally { await browser.close(); }
summary();
