// The wake-up clock (js/wake-marks.js; task board 2026-12-11, "sidebar should mark when a wake is scheduled"), on the stubbed page
// (no server): node test/e2e-wake-marks.mjs [shotdir]
// - a row with wake-ups shows a muted clock and "2h" last on its status line; an overdue one says "late" in the warn tone
// - rows keep one height with and without it, and the marker appearing does not move the row (the order is the list's)
// - a shut section and a shut pinned project count their chats with wake-ups; open, they do not (the rows show it)
// - live: a feed "changed" with a new list adds or drops the clock without a reload
// - right-click → Wake-ups → the sheet: local time, relative, trigger kind, message; Cancel asks, then DELETEs the right id
// - the chat header's clock after the title, and the chat sheet's Wake-ups cards; both themes; no page errors
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaa1', B = '11111111-2222-4333-8444-aaaaaaaaaaa2', C = '11111111-2222-4333-8444-aaaaaaaaaaa3', D = '11111111-2222-4333-8444-aaaaaaaaaaa4', E = '11111111-2222-4333-8444-aaaaaaaaaaa5';
const shots = process.argv[2];
const now = Date.now();
const wk = (id, next, o = {}) => ({ id, label: o.label || 'in 2 h', kinds: o.kinds || ['time'], at: o.kinds && !o.kinds.includes('time') ? null : next, deadline: next + 3600e3, next, created: now - 60e3, by: 'tool', message: o.message || 'Check that the deploy is live and say which commit.' });
const W1 = [wk('aaaa0001', now + 2 * 3600e3)];
const W2 = [wk('bbbb0001', now - 10 * 60e3, { label: 'after the next restart', kinds: ['restart'], message: 'Overdue one' })];
const row = (id, title, o = {}) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: o.project || 'smoke', title, firstPrompt: 'x', last: o.last || now - 60e3, createdAt: now - 86400e3, state: o.state || 'idle', bg: 0, asks: 0, queued: 0, unread: false, pinned: false, origin: 'build', preview: 'a reply', wakes: o.wakes?.length || 0, ...(o.wakes ? { wakeList: o.wakes } : {}), ...(o.section ? { section: o.section } : {}) });
const SECT = { id: 'sect0001', name: 'Waiting', hue: 4, icon: null };
let list = [
	row(A, 'Has a wake-up', { wakes: W1, last: now - 30e3 }),
	row(B, 'Overdue wake-up', { wakes: W2, last: now - 40e3 }),
	row(C, 'Plain chat', { last: now - 50e3, state: 'running' }),
	row(D, 'In the section', { wakes: W1, section: SECT.id }),
	row(E, 'In a pinned project', { wakes: W1, project: 'grp' }),
];
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Has a wake-up', since: null, activity: null, tasks: [], progress: [], wakes: [{ id: 'aaaa0001', label: 'in 2 h', due: W1[0].next }], wakeList: W1, asks: 0, account: 'personal', project: 'smoke' };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) for (const theme of ['obsidian', 'classic']) {
		if (kind === 'phone' && theme === 'classic') continue;
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, { api: { '/api/board': { cards: [], now }, '/api/jobs': { jobs: [] }, 'GET /api/sessions': () => ({ sessions: list, sections: [SECT] }), '/api/prefs': { pinnedProjects: ['grp'] },
			[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, '/api/prompts': { segments: [], kinds: [{ id: 'chat', segments: [] }] }, [/\/api\/sessions\/[^/]+\/wakes\/[0-9a-f]{8}$/]: { ok: true } },
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'caughtup' }] } });
		await page.addInitScript(([t]) => { localStorage.setItem('sectFold', JSON.stringify({ sect0001: false })); localStorage.setItem('projFold', JSON.stringify({ grp: false })); localStorage.setItem('pinnedProjects', JSON.stringify(['grp'])); }, [theme]);
		await page.goto(stub.url(`#/s/${A}`));
		const tag = `${kind}/${theme}`;
		if (theme === 'classic') await page.evaluate(() => { document.documentElement.dataset.theme = 'classic'; document.documentElement.classList.remove('shine'); }); // as e2e-not-from-ben does
		if (kind === 'phone') { await page.evaluate(() => document.getElementById('menu').click()); await sleep(400); }
		await waitFor(() => page.evaluate(() => document.querySelectorAll('.srow').length >= 3), { timeout: 8000 });
		await sleep(300);
		const rows = await page.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => { const b = r.querySelector('.wakebit'), bits = [...r.querySelectorAll('.l3 .bit')]; return { id: r.dataset.id, h: Math.round(r.getBoundingClientRect().height), bit: b ? { text: b.textContent, late: b.classList.contains('late'), last: bits[bits.length - 1] === b, label: b.getAttribute('aria-label'), tip: b.title, color: getComputedStyle(b).color, icon: Boolean(b.querySelector('svg')) } : null }; }));
		const by = Object.fromEntries(rows.map((r) => [r.id.slice(-1), r]));
		const warn = await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--warn)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; });
		const muted = await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--muted)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; });
		check(`${tag}: a row with a wake-up shows the clock and "2h", last of its status words, muted`, by[1]?.bit && by[1].bit.icon && by[1].bit.text === '2h' && by[1].bit.last && !by[1].bit.late && by[1].bit.color === muted, JSON.stringify(by[1]?.bit));
		check(`${tag}: its tooltip has the local time, the relative time, the kind and the message`, /Wakes .*\(in 2 h\)/.test(by[1]?.bit?.tip || '') && /Time: in 2 h/.test(by[1].bit.tip) && /Check that the deploy/.test(by[1].bit.tip), JSON.stringify(by[1]?.bit?.tip));
		check(`${tag}: an overdue one says "late" in the warn tone`, by[2]?.bit?.late && by[2].bit.text === 'late' && by[2].bit.color === warn && /overdue/.test(by[2].bit.label), JSON.stringify(by[2]?.bit) + ' warn ' + warn);
		check(`${tag}: the plain chat has none`, by[3] && !by[3].bit);
		check(`${tag}: every row the same height`, new Set(rows.map((r) => r.h)).size === 1, JSON.stringify(rows.map((r) => r.h)));
		const heads = await page.evaluate(() => [...document.querySelectorAll('.secthead, .projhead')].map((b) => { const s = b.querySelector('.stn.wake'); return { cls: b.className, open: b.getAttribute('aria-expanded'), shown: s ? !s.hidden : false, n: s?.lastChild.textContent, tip: s?.title, label: b.getAttribute('aria-label') }; }));
		check(`${tag}: a shut section counts its chat with a wake-up`, heads.some((x) => /secthead/.test(x.cls) && x.open === 'false' && x.shown && x.n === '1' && /1 with wake-ups waiting/.test(x.label)), JSON.stringify(heads));
		check(`${tag}: a shut pinned project counts its chat with a wake-up`, heads.some((x) => /projhead/.test(x.cls) && x.open === 'false' && x.shown && x.n === '1' && /in 2 h/.test(x.tip)), JSON.stringify(heads));
		// open the section: its own row shows the clock, the header's goes
		await page.evaluate(() => document.querySelector('.secthead').click()); await sleep(400);
		const open = await page.evaluate(() => ({ head: !document.querySelector('.secthead .stn.wake').hidden, row: Boolean(document.querySelector('.srow[data-id$="4"] .wakebit')) }));
		check(`${tag}: open, the section's header drops the count and its row shows the clock`, !open.head && open.row, JSON.stringify(open));
		await page.evaluate(() => document.querySelector('.secthead').click()); await sleep(300);
		// live: the plain chat gets one, the first loses its own; the order stays
		const order0 = await page.evaluate(() => [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id).join());
		list = list.map((s) => (s.id === C ? { ...s, wakes: 1, wakeList: W1 } : s.id === A ? { ...s, wakes: 0, wakeList: undefined } : s));
		await stub.push('/api/feed', { t: 'changed' });
		await waitFor(() => page.evaluate((c) => Boolean(document.querySelector(`.srow[data-id="${c}"] .wakebit`)), C), { timeout: 5000 }).catch(() => {});
		const live = await page.evaluate(([a, c]) => ({ c: Boolean(document.querySelector(`.srow[data-id="${c}"] .wakebit`)), a: Boolean(document.querySelector(`.srow[data-id="${a}"] .wakebit`)), order: [...document.querySelectorAll('#sessions .srow')].map((r) => r.dataset.id).join() }), [A, C]);
		check(`${tag}: live: the feed adds and drops the clock`, live.c && !live.a, JSON.stringify(live));
		check(`${tag}: live: the order does not move`, live.order === order0, `${order0} -> ${live.order}`);
		list = list.map((s) => (s.id === C ? { ...s, wakes: 0, wakeList: undefined } : s.id === A ? { ...s, wakes: 1, wakeList: W1 } : s));
		await stub.push('/api/feed', { t: 'changed' }); await sleep(500);
		// the chat header
		const hd = await page.evaluate(() => { const t = document.getElementById('twake'); return { shown: t && !t.hidden, label: t?.getAttribute('aria-label'), tip: t?.title }; });
		check(`${tag}: the header's clock after the title`, hd.shown && /wake-up waiting, next in 2 h/.test(hd.label) && /Check that the deploy/.test(hd.tip), JSON.stringify(hd));
		if (shots) await page.screenshot({ path: `${shots}/wake-${kind}-${theme}-sidebar.png` });
		if (kind === 'desktop') {
			// the row menu → Wake-ups → the sheet → Cancel
			await page.click(`.srow[data-id="${B}"]`, { button: 'right' }); await sleep(500);
			const item = page.locator('.rowmenu .opt, .rowmenu [role=option]', { hasText: 'Wake-up' }).first();
			check(`${tag}: the row menu has Wake-up`, await item.count() > 0, await page.evaluate(() => document.getElementById('sheet').innerText.slice(0, 300)));
			await item.click(); await sleep(400);
			const sh = await page.evaluate(() => { const s = document.getElementById('sheet'); return { text: s.innerText, late: Boolean(s.querySelector('.wakecard.late')), open: [...s.querySelectorAll('button')].some((b) => b.textContent === 'Open chat') }; });
			check(`${tag}: no stray null in the sheet`, !/\bnull\b/.test(sh.text));
			check(`${tag}: the sheet: overdue in its tone, kind, message, Open chat`, sh.late && /Overdue: was due/.test(sh.text) && /Restart · after the next restart/.test(sh.text) && /Overdue one/.test(sh.text) && sh.open, JSON.stringify(sh));
			if (shots) await page.screenshot({ path: `${shots}/wake-${kind}-${theme}-sheet.png` });
			await page.click('#sheet .wc-cancel'); await sleep(300);
			check(`${tag}: Cancel asks first`, await page.locator('#confirm').count() === 1);
			await page.click('#confirm-ok'); await sleep(400);
			const del = stub.calls.filter((c) => c.method === 'DELETE' && c.path.includes('/wakes/'));
			check(`${tag}: then DELETEs that wake-up`, del.length === 1 && del[0].path === `/api/sessions/${B}/wakes/bbbb0001`, JSON.stringify(del));
			check(`${tag}: the last one cancelled closes the sheet`, await page.evaluate(() => document.getElementById('sheet').hidden));
			// the chat sheet's cards
			await page.click('#titlebox'); await sleep(500);
			const cs = await page.evaluate(() => { const s = document.getElementById('sheet'); return { cards: s.querySelectorAll('.wakecard').length, text: /wake-ups/i.test(s.innerText) }; });
			check(`${tag}: the chat sheet lists its wake-ups`, cs.cards === 1 && cs.text, JSON.stringify(cs));
			if (shots) await page.screenshot({ path: `${shots}/wake-${kind}-${theme}-chatsheet.png` });
			// a wake-up that ended elsewhere while the sheet was open: the server says 409, the card and the section go quietly
			stub.calls.length = 0;
			await page.route(/\/api\/sessions\/[^/]+\/wakes\/aaaa0001$/, (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'That wake-up already fired (fired).' }) }));
			await page.click('#sheet .wc-cancel'); await sleep(300); await page.click('#confirm-ok'); await sleep(400);
			const gone = await page.evaluate(() => ({ sec: Boolean(document.querySelector('#sheet .wakesec')), toast: document.body.innerText.includes('That wake-up had already ended') }));
			check(`${tag}: one that already ended: its card and the section go, with a note`, !gone.sec && gone.toast, JSON.stringify(gone));
			await page.keyboard.press('Escape');
		}
		check(`${tag}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
await browser.close();
summary();
