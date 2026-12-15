// Stubbed-page check, no server: node test/popout-chat-stub.mjs. Popping a chat out (the top bar's ↗, js/shell.js popOut) while its
// viewer shows a file: the new window opens that file at the same line (Ben, 2026-12-09, task board: "Pop out file view should keep
// scroll pos"). The main window is not hidden by a pop-up, so nothing recorded the chat's viewer before; beforePop (js/viewer.js)
// now records it (viewer-chats2) and hands the file's place over (file-handoff, js/file-places.js). The pop-up itself is a second
// page of the same browser at /?pop=1#/s/<id>, as popOut opens (window.open is stubbed in the first page).
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = 'aaaaaaaa-2222-4333-8444-000000000001', CWD = '/tmp/popchat', now = Date.now();
const SRC = Array.from({ length: 300 }, (_, i) => `const v${i + 1} = ${i + 1}; // line ${i + 1}`).join('\n') + '\n';
const status = { id: A, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Chat A', account: 'personal' };
const api = {
	'GET /api/sessions': { sessions: [{ id: A, cwd: CWD, account: 'personal', project: 'popchat', title: 'Chat A', firstPrompt: 'A', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false }] },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '', abs = p.startsWith('/') ? p : `${CWD}/${p}`;
		if (abs !== `${CWD}/a.mjs`) return { status: 404, body: { error: 'not found' } };
		return { path: abs, name: 'a.mjs', size: SRC.length, kind: 'text', lang: 'javascript', text: SRC, line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
	[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, [`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'popchat', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: 'Code: [a.mjs](a.mjs).' }] }, { t: 'caughtup' }] };
const lineAt = (p) => p.evaluate(() => { const b = document.querySelector('#viewer .view-body'), pre = b?.querySelector('pre.vsrc'); if (!pre) return null; const lh = parseFloat(getComputedStyle(pre).lineHeight), y = b.getBoundingClientRect().top - pre.getBoundingClientRect().top; return pre.textContent.split('\n')[Math.floor(y / lh)]; });

const browser = await launch();
const errs = [];
try {
	const c = await ctx(browser, 'desktop', { serviceWorkers: 'block' });
	const page = await c.newPage();
	const stub = await installStub(page, { api, streams });
	await page.goto(stub.url(`#/s/${A}`));
	await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n > 0));
	await page.locator('#log .prose a[data-fp="a.mjs"]').click();
	await waitFor(() => page.locator('#viewer .vsrc').count().then((n) => n > 0)); await sleep(300);
	await page.locator('#viewer .view-body').evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })); el.scrollTop = 2400; }); await sleep(200);
	const before = await lineAt(page);
	await page.evaluate(() => { window.__opened = []; window.open = (url, name) => { const w = { closed: false, focus() {}, location: { href: 'about:blank', hash: '' } }; window.__opened.push({ url, name, w }); return w; }; });
	await page.locator('#popwin').click(); await sleep(300);
	const st = await page.evaluate((a) => ({ rec: JSON.parse(localStorage.getItem('viewer-chats2') || '{}')[a], hand: JSON.parse(localStorage.getItem('file-handoff') || 'null'), href: window.__opened[0]?.w.location.href }), A);
	check('↗ pops the chat out (window.open, /?pop=1)', /pop=1#\/s\//.test(st.href || ''), JSON.stringify(st.href));
	check("the chat's viewer is recorded for the new window", st.rec?.p === `${CWD}/a.mjs`, JSON.stringify(st.rec));
	check("the file's place is handed over", st.hand?.k === `${CWD}/a.mjs` && st.hand.pl?.src, JSON.stringify(st.hand).slice(0, 160));
	errs.push(...stub.errors);

	const pop = await c.newPage(); const s2 = await installStub(pop, { api, streams });
	await pop.goto(s2.url(`?pop=1#/s/${A}`));
	const shown = await waitFor(() => pop.locator('#viewer:not([hidden]) .vsrc').count().then((n) => n > 0), { timeout: 6000 }); await sleep(500);
	const after = shown ? await lineAt(pop) : null;
	check('the popped-out window opens the same file at the same line', Boolean(shown) && after === before && /line 1\d\d/.test(before || ''), JSON.stringify([before, after]));
	check('the handoff is taken once', (await pop.evaluate(() => localStorage.getItem('file-handoff'))) == null);
	errs.push(...s2.errors);
} catch (e) { check('threw', false, String(e.stack || e)); }
check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
await browser.close();
summary();
