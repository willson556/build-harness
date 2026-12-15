// Stubbed-page check of the sidebar and the chat marks, no server: node test/sidebar-stub.mjs [--record]
// Characterisation test while the sidebar (paintSessions, reconcile, FLIP, previews, living marks, row gestures, pin drag, row menu,
// search, list focus, chips, Brody's pocket, the keyboard's openById / stepSession / archiveCurrent / toggleSidebar) and the chat marks
// (identicon, hues, mark box) move out of app.js into js/sidebar.js and js/marks.js. About 30 stub rows (pinned, archived, working,
// waiting, unread, peer marks, two accounts); it records the DOM the list draws, the keyboard places, and every request, and compares
// them with sidebar-stub.golden.json, written with --record against the single-file app.js. (2026-12-14: searchAll's key hint is "Ctrl+R": the stub runs as Linux, where labels say Ctrl+ since js/keys.js.)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const GOLDEN = new URL('./sidebar-stub.golden.json', import.meta.url).pathname;
const RECORD = process.argv.includes('--record');
const golden = !RECORD && existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
const got = {};
const rec = (name, value) => {
	got[name] = value;
	if (RECORD) return check(`recorded ${name}`, true);
	check(`${name} matches the recorded run`, JSON.stringify(value) === JSON.stringify(golden[name]), `${JSON.stringify(value).slice(0, 700)}\n   != ${JSON.stringify(golden[name]).slice(0, 700)}`);
};

const id = (n) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const short = (s) => String(s ?? '').replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1');
const now = Date.now(), H = 3600e3;
const mk = (n, o = {}) => ({ id: id(n), cwd: '/tmp/smoke', account: 'personal', project: 'alpha', title: `Chat ${n}`, firstPrompt: `first prompt ${n}`, last: now - n * H, createdAt: now - 99 * H, state: 'asleep', bg: 0, asks: 0, queued: 0, unread: false, pinned: false, ...o });
const rows = () => {
	const r = [];
	r.push(mk(1, { pinned: true, pinOrder: 0, title: 'Pinned one', project: 'alpha' }), mk(2, { pinned: true, pinOrder: 1, title: 'Pinned two', mark: { seed: 'zz', hue: 140 } }), mk(3, { pinned: true, pinOrder: 2, title: 'Pinned three', account: 'work', project: 'beta' }));
	for (let n = 4; n <= 30; n++) r.push(mk(n));
	const by = (n, o) => Object.assign(r.find((x) => x.id === id(n)), o);
	by(4, { state: 'running', title: 'Working chat', preview: 'doing the thing', bg: 2, mark: { hue: 300 } });
	by(5, { state: 'requires_action', title: 'Waiting chat', preview: 'Claude: pick one' });
	by(6, { unread: true, title: 'Unread chat', preview: 'new words', queued: 1, queuedWhy: 'held' });
	by(7, { account: 'work', project: 'beta', title: 'Work chat' });
	by(8, { account: 'work', project: 'delta', title: 'Work chat two', payer: 'spare1', payerKind: 'spare' });
	by(9, { meeting: true, title: 'Meeting chat' });
	by(10, { project: 'Scratch', title: 'Scratch ten' }); by(11, { project: 'Scratch', title: 'Scratch eleven' });
	by(12, { app: true, title: 'Phone app chat', project: 'gamma' });
	by(13, { project: 'gamma', mark: { seed: 'abc' } });
	return r;
};
const ARCH = [mk(40, { title: 'Old archived', archivedRow: true, preview: 'long ago' }), mk(41, { title: 'Alpha archived', archivedRow: true })];
const statusFor = (sid, extra = {}) => ({ id: sid, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Chat', account: 'personal', ...extra });
const helloFor = (sid) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: statusFor(sid), partial: null, project: 'alpha', models: [] });

// --- the page side: what the list looks like, as plain data
const SNAP = () => {
	const hash = (s) => { let x = 5381; for (let i = 0; i < s.length; i++) x = (x * 33 + s.charCodeAt(i)) | 0; return (x >>> 0).toString(36); };
	const short = (s) => String(s ?? '').replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1');
	const kids = [...document.getElementById('sessions').children].map((el) => {
		if (!el.classList.contains('srow-wrap')) return { k: 'other', cls: el.className, text: el.textContent.replace(/\s+/g, ' ').trim() };
		const row = el.querySelector('.srow'), l2 = row.querySelector('.l2');
		return { k: 'row', id: short(el.dataset.id), wrap: el.className, row: row.className, dot: row.querySelector('.dot').className, aria: row.querySelector('.dot').getAttribute('aria-label'),
			name: row.querySelector('.name').textContent, ident: hash(row.querySelector('.ident')?.style.backgroundImage || ''), l2: l2 ? l2.className + '|' + l2.textContent : null,
			l3: [...row.querySelectorAll('.l3 > *')].map((x) => x.className + ':' + x.textContent.trim()), marks: [...row.querySelectorAll('.l1 > :not(.dot):not(.name):not(.when)')].map((x) => x.className), under: el.querySelector('.under').textContent };
	});
	const chips = (id) => { const b = document.getElementById(id); return { hidden: b.hidden, chips: [...b.children].map((c) => c.className + ':' + c.textContent + ':' + c.tabIndex) }; };
	return { kids, acct: chips('chips-acct'), proj: chips('chips'), drawer: document.getElementById('drawer').className, menu: document.getElementById('menu').className, active: short(document.activeElement?.dataset?.id || document.activeElement?.id || document.activeElement?.className || ''), hash: short(location.hash) };
};
const BRIEF = () => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id.replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1') + (r.classList.contains('qhit') ? '*' : '') + (r.classList.contains('current') ? '=' : ''));

const browser = await launch();
try {
	const mkPage = async (kind) => {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		page.on('dialog', (d) => d.accept()); page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 3).join(' <- ')));
		let list = rows(), searchRows = null, archived = ARCH, patches = [], pulse = true;
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); localStorage.setItem('hideScratch', '1'); } catch {} });
		const one = (r) => {
			const sid = r.path.split('/').pop();
			if (r.method === 'PATCH') { const b = JSON.parse(r.body || '{}'); patches.push(short(sid) + ' ' + r.body); if ('pinned' in b) { const s = list.find((x) => x.id === sid); if (s) { s.pinned = b.pinned; s.pinOrder = 99; } } if (b.archived) list = list.filter((x) => x.id !== sid); return { status: statusFor(sid, b.mark !== undefined ? { mark: b.mark } : {}) }; }
			return { status: statusFor(sid, { title: (list.find((x) => x.id === sid) || {}).title || 'Chat' }) };
		};
		const perId = {};
		for (const sid of [...Array(41).keys()].map((n) => id(n)).concat(id(40), id(41))) { perId['/api/sessions/' + sid] = one; perId['/api/sessions/' + sid + '/older'] = { events: [], older: 0 }; perId['/api/sessions/' + sid + '/seen'] = {}; }
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': (r) => ({ sessions: r.url.searchParams.get('scope') === 'archive' ? archived : list }),
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
				'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null }, 'GET /api/prefs': { hideScratch: true }, 'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [], kinds: [{ id: 'chat', name: 'Normal chats', desc: '', segments: [] }] },
				'POST /api/previews': (r) => ({ previews: Object.fromEntries(JSON.parse(r.body).ids.map((i) => [i, 'preview of ' + short(i)])) }),
				'GET /api/pulse': () => ({ chats: pulse ? [{ id: id(4), working: true, think: true, cpu: 40, ram: 3e8, subs: 1, prog: 0.4, health: { s: 'ok' }, calls: [{ id: 'c1', kind: 'read', age: 1000, open: true }, { id: 'c2', kind: 'edit', age: 9000 }], files: [{ call: 'c1', kind: 'read', age: 2000, d: 0.3, h: 0.5, open: true }] }] : [] }),
				'POST /api/search': (r) => { const b = JSON.parse(r.body); return searchRows ? searchRows(b) : { rows: [], total: 0 }; },
				'PUT /api/pins': { ok: true },
				...perId,
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [/\/api\/sessions\/[^/]+\/events/]: [] },
		});
		// each chat's own stream: its hello (a regexp stream entry cannot know the id, so answer per URL)
		await page.addInitScript(() => { const O = window.EventSource; window.EventSource = class extends O { constructor(u) { super(u); const m = /\/api\/sessions\/([^/]+)\/events/.exec(u); if (m) setTimeout(() => this._emit({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: { id: m[1], cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Chat', account: 'personal' }, partial: null, project: 'alpha', models: [] }), 5); } }; });
		const api = { setRows: (f) => { list = f(list); }, setSearch: (f) => { searchRows = f; }, patches: () => patches.splice(0), pulseOff: () => { pulse = false; } };
		const reqs = (from, f = () => true) => stub.calls.slice(from).filter((c) => c.method !== 'GET' && !/\/seen$|\/previews$/.test(c.path) && f(c)).map((c) => short(`${c.method} ${c.path} ${c.body || ''}`.trim()));
		return { page, stub, api, reqs, mark: () => stub.calls.length, snap: () => page.evaluate(SNAP), brief: () => page.evaluate(BRIEF) };
	};

	// ================= desktop =================
	{
		const { page, stub, api, reqs, mark, snap, brief } = await mkPage('desktop');
		await page.goto(stub.url('#/'));
		await page.waitForSelector('#sessions .srow');
		await sleep(600);
		rec('paint', await snap());
		rec('previewRequests', stub.calls.filter((c) => c.path === '/api/previews').flatMap((c) => JSON.parse(c.body).ids).map(short).sort());
		check('rows drawn without a page error', stub.errors.length === 0, stub.errors.join('; '));

		// the Scratch label: the hidden count and the button to show them
		await page.locator('.morelink').click(); await sleep(200);
		rec('scratchShown', (await snap()).kids.map((k) => k.id || k.text));
		await page.locator('.morelink').click(); await sleep(200);
		rec('scratchHidden', (await snap()).kids.length);

		// living marks: a working chat's mark comes alive (polled from /api/pulse)
		await waitFor(() => page.evaluate(() => Boolean(document.querySelector('.srow .ident svg.lm'))), { timeout: 6000 });
		rec('livingMark', await page.evaluate(() => { const s = document.querySelector('.srow .ident svg.lm'); const d = window.lmDebug(document.querySelector('.srow.lm-on')?.dataset.id); return { svg: Boolean(s), rects: s?.querySelectorAll('rect').length, paths: s?.querySelectorAll('path').length, rowCls: document.querySelector('.srow.lm-on')?.className, word: document.querySelector('.srow.lm-on .bit')?.textContent, dbg: { fx: d.fx, marks: d.marks.map((x) => x.replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1')), shown: d.shown, health: d.health } }; }));
		await sleep(400);
		rec('livingMarkDrawn', await page.evaluate(() => { const s = document.querySelector('.srow .ident svg.lm'); return { cells: [...s.querySelectorAll('g rect')].slice(0, 6).map((r) => r.getAttribute('fill')?.slice(0, 4) + ':' + (r.getAttribute('opacity') != null)), sats: s.querySelectorAll('circle').length > 0 }; }));

		// a feed change that reorders rows: the elements are kept, the list slides (FLIP)
		{ const vp = page.viewportSize(); await page.mouse.move(vp.width - 20, vp.height / 2); await sleep(1700); } // off the list: a mouse resting on it holds moves (js/calm-order.js)
		await page.evaluate(() => { for (const w of document.querySelectorAll('#sessions .srow-wrap')) w.__kept = 1; });
		const before = await brief();
		api.setRows((l) => l.map((s) => (s.id === id(20) ? { ...s, last: now + 5000, title: 'Chat 20 bumped' } : s)).sort((a, b) => (b.pinned - a.pinned) || ((a.pinOrder ?? 0) - (b.pinOrder ?? 0)) || b.last - a.last));
		await stub.push('/api/feed', { t: 'changed' });
		const flip = await waitFor(() => page.evaluate(() => document.getAnimations().some((a) => a.id === 'flip')), { timeout: 3000 });
		await waitFor(async () => (await brief()).indexOf('s20') < 8, { timeout: 4000 });
		await sleep(500);
		const after = await brief();
		rec('reorder', { before: before.slice(0, 8), after: after.slice(0, 8), flip: Boolean(flip), kept: await page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap')].filter((w) => w.__kept).length), total: after.length, rebuilt: await page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap')].filter((w) => !w.__kept).map((w) => w.dataset.id.replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1'))) });
		// a row whose data did not change keeps its element; the one that did is rebuilt
		await page.evaluate(() => { for (const w of document.querySelectorAll('#sessions .srow-wrap')) w.__kept = 1; });
		api.setRows((l) => l.map((s) => (s.id === id(21) ? { ...s, title: 'Chat 21 renamed' } : s)));
		await stub.push('/api/feed', { t: 'changed' });
		await waitFor(async () => (await page.locator('#sessions .srow .name', { hasText: 'Chat 21 renamed' }).count()) > 0, { timeout: 3000 });
		rec('rowRebuilt', await page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap')].filter((w) => !w.__kept).map((w) => w.dataset.id.replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1'))));

		// chips: account row, project row, and the keyboard on them
		await page.locator('.chip-f.acctchip', { hasText: 'work' }).click(); await sleep(150);
		rec('chipWork', { b: await brief(), s: (await snap()).proj });
		await page.locator('#projbtn').click(); await sleep(100); // the folder row is a drop-down since 2026-11-30
		await page.locator('#chips .chip-f', { hasText: 'beta' }).click(); await sleep(150);
		rec('chipBeta', await brief());
		await page.locator('#projbtn').click(); await sleep(100);
		await page.locator('#chips .chip-f.on').focus(); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Enter'); await sleep(150);
		rec('chipKeys', { b: (await brief()).length, active: (await snap()).active, on: await page.evaluate(() => [...document.querySelectorAll('.chip-f.on')].map((c) => c.textContent)) });
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await sleep(100);
		rec('chipDown', (await snap()).active);
		await page.locator('#chips-acct .chip-f').first().click(); await sleep(150);

		// search: typing, the server's answer, arrows, Enter
		api.setSearch(({ q, all }) => ({ rows: [{ id: id(12), hit: { at: 6, len: 3, text: 'found the key in chat' } }, { id: id(7) }, ...(all ? [{ id: id(40), archivedRow: true }] : [])], total: all ? 3 : 2, pending: 0 }));
		let m = mark();
		await page.keyboard.press('Control+Shift+F'); await sleep(200);
		rec('searchFocus', { active: (await snap()).active, drawer: (await snap()).drawer });
		await page.keyboard.type('key'); await sleep(500);
		rec('searchTyped', { s: await brief(), req: stub.calls.slice(m).filter((c) => c.path === '/api/search').map((c) => c.body), snap: (await snap()).kids.map((k) => k.l2 || k.text) });
		await page.keyboard.press('ArrowDown'); rec('searchDown', await brief());
		await page.keyboard.press('ArrowDown'); rec('searchDownWrap', await brief());
		await page.keyboard.press('ArrowUp'); rec('searchUp', await brief());
		await page.keyboard.press('Control+r'); await sleep(500);
		rec('searchAll', { s: await brief(), ph: await page.evaluate(() => document.getElementById('sq').placeholder), k: await page.evaluate(() => document.getElementById('sqk').textContent), arch: stub.calls.some((c) => /scope=archive/.test(c.path)) });
		await page.keyboard.press('Escape'); await sleep(300);
		rec('searchEsc', { q: await page.evaluate(() => document.getElementById('sq').value), n: (await brief()).length, drawer: (await snap()).drawer });
		await page.keyboard.press('Control+Shift+F'); await page.keyboard.type('chat'); await sleep(400);
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await sleep(400);
		rec('searchEnter', { hash: (await snap()).hash, q: await page.evaluate(() => document.getElementById('sq').value), n: (await brief()).length });
		await page.locator('#sq').focus(); await page.keyboard.type('zz'); await page.locator('#sqx').click(); await sleep(300);
		rec('searchClear', await page.evaluate(() => document.getElementById('sq').value));
		await page.keyboard.press('Escape'); await sleep(200);
		// no server result: the page's own filter
		api.setSearch(() => ({ rows: null }));
		await page.locator('#sq').focus(); await page.keyboard.type('scratch'); await sleep(700);
		rec('searchFallback', await brief());
		await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await sleep(200);

		// list focus: ← from the start of the message box, ↑↓ Home End, typing goes to the search box, Enter opens
		await page.goto(stub.url(`#/s/${id(5)}`)); await page.waitForSelector('#input:not([disabled])'); await sleep(500);
		await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await sleep(200);
		rec('listFocus', (await snap()).active);
		await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); rec('listDown', (await snap()).active);
		await page.keyboard.press('End'); rec('listEnd', (await snap()).active);
		await page.keyboard.press('Home'); await page.keyboard.press('ArrowUp'); await sleep(100); rec('listUpTop', (await snap()).active);
		// back onto the first row, then ↓ to the second
		await page.evaluate(() => document.querySelector('#sessions .srow').focus()); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await sleep(400);
		rec('listEnter', { hash: (await snap()).hash, active: (await snap()).active });
		await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await sleep(200);
		await page.keyboard.press('x'); await sleep(200);
		rec('listType', { q: await page.evaluate(() => document.getElementById('sq').value), active: (await snap()).active });
		await page.keyboard.press('Escape'); await sleep(200);
		// focusList() moves to the row in a requestAnimationFrame: wait for it, or → lands in the message box first (a race under load)
		await page.focus('#input'); await page.keyboard.press('ArrowLeft'); await waitFor(() => page.evaluate(() => Boolean(document.activeElement?.closest?.('.srow'))), { timeout: 3000 });
		await page.keyboard.press('ArrowRight'); await sleep(200);
		rec('listRight', (await snap()).active);
		// the keys' own: Alt+arrows, Alt+digit, ctrl+[ , ctrl+p
		await page.keyboard.press('Alt+ArrowDown'); await sleep(300); rec('altDown', (await snap()).hash);
		await page.keyboard.press('Alt+ArrowUp'); await sleep(300); rec('altUp', (await snap()).hash);
		await page.keyboard.press('Alt+3'); await sleep(300); rec('alt3', (await snap()).hash);
		await page.keyboard.press('Control+['); await sleep(200); rec('sideHidden', await page.evaluate(() => [document.getElementById('app').classList.contains('side-hidden'), localStorage.getItem('sidebar-hidden')]));
		await page.keyboard.press('Control+['); await sleep(200);
		m = mark(); await page.keyboard.press('Control+p'); await sleep(500);
		rec('ctrlP', { req: reqs(m), toast: await page.evaluate(() => document.getElementById('toast')?.textContent || document.querySelector('.toast')?.textContent || '') });
		await page.keyboard.press('Control+p'); await sleep(500);
		m = mark(); await page.keyboard.press('Control+x'); await page.keyboard.press('Control+x'); await sleep(600);
		rec('ctrlXX', { req: reqs(m), hash: (await snap()).hash });

		// the row's menu, by right-click; Pin; a pinned row's Move down; Archive
		await page.goto(stub.url('#/')); await page.waitForSelector('#sessions .srow'); await sleep(500);
		const menu = async () => page.evaluate(() => [...document.querySelectorAll('#sheet:not([hidden]) .rowmenu .optc b')].map((b) => b.textContent));
		await page.locator(`.srow[data-id="${id(9)}"]`).click({ button: 'right' }); await sleep(200);
		rec('menuUnpinned', await menu());
		m = mark(); await page.locator('#sheet .optc b', { hasText: /^Pin$/ }).click(); await sleep(600);
		rec('menuPin', { req: reqs(m), patches: api.patches() });
		await page.locator(`.srow[data-id="${id(2)}"]`).click({ button: 'right' }); await sleep(200);
		rec('menuPinned', await menu());
		m = mark(); await page.locator('#sheet .optc b', { hasText: 'Move down' }).click(); await sleep(600);
		rec('menuMoveDown', { req: reqs(m), b: (await brief()).slice(0, 5) });
		await page.locator(`.srow[data-id="${id(6)}"]`).click({ button: 'right' }); await sleep(200);
		rec('menuUnread', await menu());
		m = mark(); await page.locator('#sheet .optc b', { hasText: 'Mark as read' }).click(); await sleep(400);
		rec('menuRead', reqs(m, () => true).concat(stub.calls.slice(m).filter((c) => /seen$/.test(c.path)).map((c) => short(c.method + ' ' + c.path))));
		await page.locator(`.srow[data-id="${id(14)}"]`).click({ button: 'right' }); await sleep(200);
		m = mark(); await page.locator('#sheet .optc b', { hasText: 'Archive' }).click(); await sleep(800);
		rec('menuArchive', { req: reqs(m), gone: (await brief()).includes('s14'), toast: await page.evaluate(() => document.body.innerText.includes('Archived')) });
		// no hover pin or ✕ on rows any more (Taller rows, 2026-12-04): a mouse drag to the right swipes like a finger (the first arms the
		// row, the second archives it), and so does a trackpad's two-finger swipe (horizontal wheel events, js/row-wheel.js)
		const rowAt = async (n) => page.locator(`.srow[data-id="${id(n)}"]`).boundingBox();
		const drag = async (n) => { const b = await rowAt(n), y = b.y + b.height / 2; await page.mouse.move(b.x + 40, y); await page.mouse.down(); for (let i = 1; i <= 8; i++) await page.mouse.move(b.x + 40 + i * 20, y + 1); await page.mouse.up(); await sleep(400); };
		m = mark(); await drag(16);
		rec('mouseSwipeArm', { req: reqs(m), armed: await page.evaluate((i) => Boolean(document.querySelector(`.srow-wrap[data-id="${i}"]`)?.classList.contains('armed')), id(16)), hash: await page.evaluate(() => location.hash) });
		m = mark(); await drag(16); await sleep(500);
		rec('mouseSwipeArchive', reqs(m));
		const wheel = async (n) => { const b = await rowAt(n); await page.mouse.move(b.x + 60, b.y + b.height / 2); for (let i = 0; i < 10; i++) { await page.mouse.wheel(-20, 0); await sleep(16); } await sleep(400); };
		m = mark(); await wheel(15); const armedW = await page.evaluate(() => window.__rwLast && { counted: window.__rwLast.counted, armed: window.__rwLast.armed });
		await wheel(15); await sleep(500);
		rec('wheelSwipe', { first: armedW, second: await page.evaluate(() => window.__rwLast && { counted: window.__rwLast.counted, armed: window.__rwLast.armed }), req: reqs(m) });
		// an archived row (search all): Open, Unarchive
		api.setSearch(() => ({ rows: [{ id: id(40), archivedRow: true }], total: 1, pending: 0 }));
		await page.keyboard.press('Control+r'); await sleep(300); await page.keyboard.type('old'); await sleep(500);
		await page.locator(`.srow[data-id="${id(40)}"]`).click({ button: 'right' }); await sleep(200);
		rec('menuArchived', await menu());
		await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await sleep(300);

		// pin drag with the mouse (pinned rows 1,3,2 or so now): move the first pinned row below the last
		await page.goto(stub.url('#/')); await page.reload(); await page.waitForSelector('#sessions .srow'); await sleep(900);
		await page.waitForSelector('#sessions .srow-wrap.pin'); await sleep(500);
		const pins = await page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap.pin')].map((w) => w.dataset.id.replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1')));
		const bx = (i) => page.evaluate((i) => { const r = document.querySelectorAll('#sessions .srow-wrap.pin')[i].querySelector('.srow').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, i);
		const a = await bx(0), last = await bx(pins.length - 1);
		m = mark();
		await page.mouse.move(a.x, a.y); await page.mouse.down();
		for (let i = 1; i <= 10; i++) { await page.mouse.move(a.x, a.y + (last.y - a.y + 12) * i / 10); await sleep(20); }
		const lifted = await page.evaluate(() => [Boolean(document.querySelector('.srow-wrap.lifted')), document.documentElement.classList.contains('rowdrag')]);
		await page.mouse.up(); await sleep(600);
		rec('pinDrag', { pins, lifted, now: await page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap.pin')].map((w) => w.dataset.id.replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1'))), req: reqs(m), hash: (await snap()).hash });

		// the chat's settings sheet: the mark box (hues, new pattern) and the header mark
		await page.goto(stub.url(`#/s/${id(5)}`)); await page.waitForSelector('#input:not([disabled])'); await sleep(500);
		const head0 = await page.evaluate(() => document.getElementById('tident').style.backgroundImage.length > 20);
		await page.keyboard.press('Control+m'); await page.waitForSelector('#mark-row'); await page.click('#mark-row'); await page.waitForSelector('.markbox'); await sleep(200);
		rec('markBoxOpen', { head0, hues: await page.locator('.markbox .mhue').count(), on: await page.evaluate(() => [...document.querySelectorAll('.markbox .mhue.on')].map((b) => b.textContent || b.getAttribute('aria-label'))), big: await page.evaluate(() => document.querySelector('.markbig').style.backgroundImage.length > 20), pick: await page.evaluate(() => document.querySelector('.markpick').value) });
		const hueBg = () => page.evaluate(() => document.getElementById('tident').style.backgroundImage);
		const bg0 = await hueBg(); m = mark();
		await page.locator('.markbox .mhue[aria-label="Hue 4"]').click(); await sleep(600);
		const bg1 = await hueBg();
		rec('markHue', { req: reqs(m), headChanged: bg0 !== bg1, accent: await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), on: await page.evaluate(() => [...document.querySelectorAll('.markbox .mhue.on')].map((b) => b.getAttribute('aria-label'))) });
		m = mark(); await page.locator('.markbox button', { hasText: 'New pattern' }).click(); await sleep(600);
		rec('markSeed', { req: reqs(m).map((r) => r.replace(/"seed":"[^"]+"/, '"seed":"X"')), headChanged: bg1 !== (await hueBg()), orig: await page.locator('.markbox button', { hasText: 'Original pattern' }).count() });
		m = mark(); await page.locator('.markbox .mhue.auto').click(); await sleep(600);
		rec('markAuto', reqs(m));
		await page.keyboard.press('Escape'); await sleep(200);
		check('no page errors on desktop', stub.errors.length === 0, stub.errors.join('; '));
		await page.context().close();
	}

	// ================= phone =================
	{
		const { page, stub, api, reqs, mark, snap, brief } = await mkPage('phone');
		api.pulseOff();
		await page.goto(stub.url('#/')); await page.waitForSelector('#sessions .srow'); await sleep(700);
		await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(500);
		rec('phonePaint', { drawer: (await snap()).drawer, rows: (await brief()).length, open: await page.evaluate(() => document.getElementById('app').className) });
		const cdp = await page.context().newCDPSession(page);
		const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
		const box = (sid) => page.evaluate(async (sid) => { document.querySelector(`.srow[data-id="${sid}"]`).scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 150)); const r = document.querySelector(`.srow[data-id="${sid}"]`).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, left: r.x + 20 }; }, sid);
		const swipe = async (sid, dx) => { const r = await box(sid); await touch('touchStart', r.left, r.y); for (let i = 1; i <= 8; i++) { await touch('touchMove', r.left + dx * i / 8, r.y); await sleep(16); } await touch('touchEnd'); };
		const wrapOf = (sid) => page.evaluate((sid) => { const w = document.querySelector(`.srow[data-id="${sid}"]`)?.parentElement; return w ? { cls: w.className, under: w.querySelector('.under').textContent, row: w.querySelector('.srow').style.transform } : null; }, sid);

		// swipe right arms, a second archives
		let m = mark();
		await swipe(id(20), 160); await sleep(400);
		rec('swipeArm', { w: await wrapOf(id(20)), toast: await page.evaluate(() => document.body.innerText.includes('Swipe right again')), req: reqs(m), hash: (await snap()).hash });
		await swipe(id(20), 160); await sleep(900);
		rec('swipeArchive', { req: reqs(m), gone: !(await brief()).includes('s20'), last: await page.evaluate(() => { const l = window.__rgLast; return l ? { dx: l.dx, counted: l.counted, armed: l.armed } : null; }) });
		// a short swipe does not count; a vertical stroke scrolls
		await swipe(id(22), 30); await sleep(400);
		rec('swipeShort', { w: await wrapOf(id(22)), last: await page.evaluate(() => { const l = window.__rgLast; return l ? { dx: l.dx, counted: l.counted, armed: l.armed } : null; }) });
		// press and hold: the menu (on release since 2026-12-01: a held unpinned row can be dragged up to pin it), no chat opens
		let r = await box(id(23)); const hash0 = (await snap()).hash;
		await touch('touchStart', r.x, r.y); await sleep(700);
		await touch('touchEnd'); await sleep(300);
		const held = await page.evaluate(() => Boolean(document.querySelector('#sheet:not([hidden]) .rowmenu')));
		rec('holdMenu', { held, same: (await snap()).hash === hash0, names: await page.evaluate(() => [...document.querySelectorAll('.rowmenu .optc b')].map((b) => b.textContent)) });
		await page.evaluate(() => document.getElementById('sheet-scrim').click()); await sleep(300);
		// hold a pinned row and drag it down
		r = await box(id(1)); const r3 = await box(id(3)); m = mark();
		await touch('touchStart', r.x, r.y); await sleep(700);
		const heldPin = await page.evaluate(() => [Boolean(document.querySelector('.srow-wrap.held')), Boolean(document.querySelector('#sheet:not([hidden]) .rowmenu'))]);
		for (let i = 1; i <= 10; i++) { await touch('touchMove', r.x, r.y + (r3.y - r.y + 12) * i / 10); await sleep(20); }
		const lifted = await page.evaluate(() => Boolean(document.querySelector('.srow-wrap.lifted')));
		await touch('touchEnd'); await sleep(700);
		rec('holdDrag', { heldPin, lifted, pins: await page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap.pin')].map((w) => w.dataset.id.replace(/a0000000-0000-4000-8000-0*(\d+)/g, 's$1'))), req: reqs(m) });
		// a repaint mid-stroke waits for the finger
		r = await box(id(24)); await touch('touchStart', r.left, r.y); await touch('touchMove', r.left + 40, r.y); await touch('touchMove', r.left + 60, r.y);
		api.setRows((l) => l.map((s) => (s.id === id(24) ? { ...s, title: 'Chat 24 renamed' } : s)));
		await stub.push('/api/feed', { t: 'changed' }); await sleep(700);
		const midName = await page.evaluate((sid) => document.querySelector(`.srow[data-id="${sid}"] .name`)?.textContent, id(24));
		await touch('touchEnd'); await sleep(500);
		rec('repaintMidStroke', { midName, afterName: await page.evaluate((sid) => document.querySelector(`.srow[data-id="${sid}"] .name`)?.textContent, id(24)) });

		// Brody's pocket: a pull down at the top of the list opens it, an upward drag shuts it
		await page.evaluate(() => { document.getElementById('sessions').scrollTop = 0; }); await sleep(200);
		const lb = await page.evaluate(() => { const r = document.getElementById('sessions').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 40 }; });
		await touch('touchStart', lb.x, lb.y);
		for (let i = 1; i <= 10; i++) { await touch('touchMove', lb.x, lb.y + i * 14); await sleep(16); }
		const pulling = await page.evaluate(() => ({ cls: document.getElementById('sesswrap').className, tf: document.getElementById('sessions').style.transform }));
		await touch('touchEnd'); await sleep(600);
		const opened = await page.evaluate(() => ({ cls: document.getElementById('sesswrap').className, tf: document.getElementById('sessions').style.transform, op: document.getElementById('brody').style.opacity }));
		await touch('touchStart', lb.x, lb.y + 200);
		for (let i = 1; i <= 8; i++) { await touch('touchMove', lb.x, lb.y + 200 - i * 20); await sleep(16); }
		await touch('touchEnd'); await sleep(600);
		const shut = await page.evaluate(() => ({ cls: document.getElementById('sesswrap').className, tf: document.getElementById('sessions').style.transform }));
		rec('brody', { pulling, opened, shut });
		// closing the sidebar closes the pocket
		await touch('touchStart', lb.x, lb.y);
		for (let i = 1; i <= 10; i++) { await touch('touchMove', lb.x, lb.y + i * 14); await sleep(16); }
		await touch('touchEnd'); await sleep(600);
		await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open')); await sleep(400);
		rec('brodyClosedWithSidebar', await page.evaluate(() => ({ cls: document.getElementById('sesswrap').className, tf: document.getElementById('sessions').style.transform, inert: document.getElementById('drawer').inert })));
		// the menu button opens the drawer and loads the list
		m = stub.calls.length; await page.locator('#menu').click(); await sleep(400);
		rec('menuButton', { open: await page.evaluate(() => document.getElementById('app').classList.contains('drawer-open')), listed: stub.calls.slice(m).some((c) => /\/api\/sessions\?/.test(c.path)) });
		// tap on a row opens the chat and closes the drawer when it is the open one
		await page.locator(`.srow[data-id="${id(25)}"]`).tap().catch(() => page.locator(`.srow[data-id="${id(25)}"]`).click()); await sleep(500);
		rec('tapRow', { hash: (await snap()).hash, open: await page.evaluate(() => document.getElementById('app').classList.contains('drawer-open')) });
		check('no page errors on phone', stub.errors.length === 0, stub.errors.join('; '));
		await page.context().close();
	}
} finally { await browser.close(); }
if (RECORD) { writeFileSync(GOLDEN, JSON.stringify(got, null, 1) + '\n'); console.log('wrote', GOLDEN); }
else for (const k of Object.keys(golden)) if (!(k in got)) check(`${k} was recorded and ran`, false);
summary();
