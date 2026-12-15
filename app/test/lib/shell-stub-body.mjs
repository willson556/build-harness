// Stubbed-page check of find in the chat, self-update, the Face ID lock, the restart pill and the pop-out windows, no server:
// node test/shell-<kind>-stub.mjs [--record] (the two entry files set the viewport; this is their shared body)
// Characterisation test while these move out of app.js into js/find.js and js/shell.js (the app.js split, wave 3). It records the DOM
// and the requests each one makes, on a phone and a desktop viewport, and compares them with shell-stub.golden.json, written with
// --record against the single-file app.js. Find: Ctrl+F opens the bar and loads the older stretches, typing marks and counts the hits,
// Enter / Shift+Enter / arrows / buttons step and wrap, a hit inside a folded tool step opens it (and is measured by its fold when the
// first hit in view is picked), a changed transcript is re-found, Esc closes and clears. Self-update: a hello or feed version that
// differs reloads when nothing would be lost, else shows the pill (a draft, another box with text, an open sheet), the pill's tap
// reloads and keeps the draft, the 5 s interval reloads once the hold ends, becoming visible and a page restored from the cache ask
// /healthz. Lock: a dead stream or feed whose auth state says locked shows the lock screen, Unlock (failing, then passing), a 401
// "locked" from any call (which also closes the chat's stream). Restart pill: GET /api/restart paints it with busy lines, Restart now
// asks first, App Settings has the same button. Pop-out: the top bar's button and App Settings open windows with the right URLs.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { launch, ctx, check, summary, waitFor, sleep } from './browser.mjs';
import { installStub } from '../page-stub.mjs';
import { openAllSettings } from './settings.mjs';

const GOLDEN = new URL('../shell-stub.golden.json', import.meta.url).pathname;
const RECORD = process.argv.includes('--record');
// the viewports this run covers: set by the entry file (globalThis.STUB_KINDS), both when this file is run on its own
const KINDS = globalThis.STUB_KINDS || ['desktop', 'phone'];
const golden = !RECORD && existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
const got = {};
// --record of one viewport keeps the other viewport's recorded keys (one golden file, shared by both halves)
const mergeGolden = (mine) => { const prev = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {}; for (const k of Object.keys(prev)) if (KINDS.some((x) => k.startsWith(x + '.'))) delete prev[k]; return { ...prev, ...mine }; };
const rec = (name, value) => {
	got[name] = value;
	if (RECORD) return check(`recorded ${name}`, true);
	check(`${name} matches the recorded run`, JSON.stringify(value) === JSON.stringify(golden[name]), `${JSON.stringify(value).slice(0, 700)}\n   != ${JSON.stringify(golden[name]).slice(0, 700)}`);
};

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const FIXED = Date.UTC(2026, 10, 27, 12, 0, 0);
const T = (h) => FIXED - h * 3600e3;
const status = { id: A, cwd: '/tmp/sh', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Shell chat', since: null, activity: null, follows: [] };
const row = (id, title, last) => ({ id, cwd: '/tmp/sh', account: 'personal', project: 'sh', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 2, status, partial: null, project: 'sh', models: [] };
const EV = `/api/sessions/${A}/events`;
const tu = (id, name, input) => ({ t: 'assistant', uuid: 'tu-' + id, blocks: [{ type: 'tool_use', id, name, input }] });
const FILL = Array.from({ length: 60 }, (_, i) => ({ t: 'assistant', uuid: 'f' + i, ts: T(10 - i / 20), blocks: [{ type: 'text', text: 'Filler paragraph number ' + i + ' so the chat is taller than the screen.' }] }));
const HISTORY = [
	...FILL,
	{ t: 'user', uuid: 'u1', ts: T(5), text: 'please find the Needle in this chat' },
	{ t: 'assistant', uuid: 'a1', ts: T(4), blocks: [{ type: 'text', text: 'First needle here, and a second needle in the same paragraph.' }] },
	{ t: 'user', uuid: 'u2', ts: T(3), text: 'now run a command' },
	tu('b1', 'Bash', { command: 'echo hidden-needle-step' }), { t: 'tool_result', id: 'b1', text: 'ok' },
	{ t: 'assistant', uuid: 'a2', ts: T(2), blocks: [{ type: 'text', text: 'All done, nothing more to see.' }] },
	{ t: 'result' },
];
const OLDER = { events: [{ t: 'user', uuid: 'o1', ts: T(60), text: 'An older NEEDLE message' }, { t: 'assistant', uuid: 'o2', ts: T(59), blocks: [{ type: 'text', text: 'older reply' }] }, { t: 'result' }], older: 0 };
const BUSY = { id: 'b0000000-0000-4000-8000-000000000001', title: 'Busy chat', why: 'running a tool' };

// what the page shows of each part, as plain data
const FINDS = () => {
	const bar = document.getElementById('findbar');
	const hl = (n) => { const x = CSS.highlights?.get(n); return x ? x.size : 0; };
	return { hidden: bar.hidden, q: document.getElementById('fq').value, fn: document.getElementById('fn').textContent, none: document.getElementById('fn').classList.contains('none'), prev: document.getElementById('fprev').disabled, next: document.getElementById('fnext').disabled,
		hits: hl('chat-find'), cur: hl('chat-find-cur'), active: document.activeElement?.id || document.activeElement?.tagName, openDetails: [...document.querySelectorAll('#log details')].map((d) => d.open) };
};
const LOCK = () => ({ hidden: document.getElementById('lock').hidden, msg: document.getElementById('lock-msg').textContent, unlockDisabled: document.getElementById('unlock').disabled });
const RESTART = () => ['rsbar', 'rsbar-side'].map((id) => { const b = document.getElementById(id); return { hidden: b.hidden, text: b.textContent, title: b.title, buttons: [...b.querySelectorAll('button')].map((x) => x.className + ':' + x.textContent) }; });
const strip = (s) => String(s).replace(/width=\d+,height=\d+,left=\d+,top=\d+/, 'WxH').replaceAll(A, 'A');

const browser = await launch();
try {
	for (const kind of KINDS) {
		const K = (n) => `${kind}.${n}`;
		let healthVersion = 'test', lockedState = false, optionsFail = true;
		const opts = kind === 'phone' ? { serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' } : { serviceWorkers: 'block' };
		const page = await (await ctx(browser, kind, opts)).newPage();
		page.on('dialog', (d) => { page.__dialogs.push(d.message()); d.accept(); }); page.__dialogs = [];
		page.on('pageerror', (e) => console.log('   stack:', (e.stack || '').split('\n').slice(0, 4).join(' <- ')));
		await page.addInitScript((fixed) => {
			const Real = Date, t0 = Real.now();
			class D extends Real { constructor(...a) { if (a.length) super(...a); else super(fixed + (Real.now() - t0)); } static now() { return fixed + (Real.now() - t0); } }
			window.Date = D;
			// a stand-in for window.open: records the call and hands back a window-like object
			window.__opens = []; window.__wins = [];
			window.open = (...a) => { window.__opens.push(a); const w = { closed: false, location: { hash: '', replace(u) { this.hash = new URL(u, 'http://x/').hash; }, href: a[0] ? new URL(a[0], location.href).pathname + new URL(a[0], location.href).search + new URL(a[0], location.href).hash : 'about:blank' }, focus() { w.focused = (w.focused || 0) + 1; } }; window.__wins.push(w); return w; };
		}, FIXED);
		const lists = { restart: { pending: false } };
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Shell chat', FIXED)] },
				[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: OLDER,
				'GET /api/board': { now: FIXED, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, '/api/accounts': { accounts: ['personal'], default: 'personal' },
				'GET /api/share': { enabled: false, links: [] }, 'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [{ id: 's1', name: 'Be brief', text: 'Short.', builtin: true, edited: false }], kinds: [{ id: 'chat', name: 'Normal chats', desc: 'x', segments: ['s1'], lead: 'Hi' }] },
				'GET /api/restart': () => lists.restart,
				'POST /api/restart-now': { ok: true, how: 'restart' },
				'GET /api/auth/state': () => (lockedState ? { hasPasskeys: true, unlocked: false, passkeys: [] } : { hasPasskeys: false, unlocked: true, passkeys: [] }),
				'POST /api/auth/login/options': () => (optionsFail ? { status: 400, body: { error: 'no passkey here' } } : { challenge: 'c' }),
				'POST /api/auth/login/verify': { ok: true },
				'POST /api/auth/register/options': { challenge: 'r' }, 'POST /api/auth/register/verify': { ok: true },
				'PUT /api/prefs': { at: 1 }, 'GET /api/push/state': { devices: [] }, 'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }] }, 'GET /api/spares': { on: true, spares: [], limits: {} }, 'GET /api/usage': { rows: [] }, 'GET /api/shared-prompt': { text: '', max: 20000, editable: true, path: '/x', profiles: [], linked: true }, 'GET /api/tools': { editable: true, running: {}, accounts: [] }, 'GET /api/voice/state': { voice: 'v', voices: ['v'], speed: 1, engines: true }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [HELLO, ...HISTORY, { t: 'caughtup' }] },
		});
		// the page asks for its own version: __BUILD_VERSION__ stays unreplaced on disk, so serve the index with one that matches the streams
		await page.route('**/', async (r) => { const html = readFileSync(new URL('../../public/index.html', import.meta.url).pathname, 'utf8').replace('__BUILD_VERSION__', 'test'); await r.fulfill({ status: 200, contentType: 'text/html', body: html }); });
		const health = []; await page.route('**/healthz', (r) => { health.push(Date.now()); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, version: healthVersion }) }); });
		const push = (ev) => stub.push(EV, ev), feed = (ev) => stub.push('/api/feed', ev);
		const reqs = (from) => stub.calls.slice(from).filter((c) => !/\/seen$|\/previews$/.test(c.path)).map((c) => `${c.method} ${c.path} ${c.body || ''}`.trim().replaceAll(A, 'A'));
		const mark = () => stub.calls.length;
		const fresh = async (hash = `#/s/${A}`) => { await page.waitForLoadState('load').catch(() => {}); /* a reload the last step caused may still be running */ await page.goto('about:blank'); await page.goto(stub.origin + '/' + hash); await waitFor(() => page.evaluate(() => Boolean(document.querySelector('#log .bubble, #log .user'))), { timeout: 6000 }); await sleep(500); await page.evaluate(() => { window.__marker = 1; }); };
		const finds = () => page.evaluate(FINDS);
		const gone = async () => page.evaluate(() => window.__marker !== 1).catch(() => true);
		const settle = async (ms = 600) => { await sleep(ms); };

		// ================= find in the chat =================
		await fresh();
		check(K('boots without a page error'), stub.errors.length === 0, stub.errors.join('; '));
		let m = mark();
		await page.locator('#input').focus();
		await page.keyboard.press('Control+f'); await settle(300);
		rec(K('find.open'), await finds());
		await waitFor(() => page.evaluate(() => document.getElementById('log').textContent.includes('older reply')), { timeout: 6000 }); await settle(300);
		rec(K('find.olderRequests'), reqs(m).filter((r) => /\/older/.test(r)).length > 0);
		rec(K('find.olderLoaded'), await page.evaluate(() => document.getElementById('log').textContent.includes('An older NEEDLE message')));
		await page.keyboard.type('needle'); await settle(400);
		rec(K('find.typed'), await finds());
		await page.keyboard.press('Enter'); rec(K('find.enter1'), (await finds()).fn);
		await page.keyboard.press('Enter'); rec(K('find.enter2'), (await finds()).fn);
		await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); rec(K('find.enterToFourth'), await finds());
		await page.keyboard.press('Enter'); rec(K('find.wrapForward'), (await finds()).fn);
		await page.keyboard.press('Shift+Enter'); rec(K('find.wrapBack'), (await finds()).fn);
		await page.keyboard.press('ArrowDown'); rec(K('find.arrowDown'), (await finds()).fn);
		await page.keyboard.press('ArrowUp'); rec(K('find.arrowUp'), (await finds()).fn);
		await page.locator('#fnext').click(); rec(K('find.nextButton'), { fn: (await finds()).fn, active: (await finds()).active });
		await page.locator('#fprev').click(); rec(K('find.prevButton'), (await finds()).fn);
		// a hit inside a closed <details> (no box of its own) opens it when stepped onto; one inside a hidden group is not found
		await page.evaluate(() => { const d = document.createElement('details'); d.id = 'fold-test'; d.innerHTML = '<summary>a folded block</summary><p>text with a folded-needle inside</p>'; document.getElementById('log').append(d); const g = document.createElement('div'); g.hidden = true; g.textContent = 'folded-needle in a hidden group'; document.getElementById('log').append(g); });
		await page.locator('#fq').fill('folded-needle'); await settle(500);
		rec(K('find.foldedStep'), { ...(await finds()), open: await page.evaluate(() => document.getElementById('fold-test').open) });
		await page.evaluate(() => { document.getElementById('fold-test').open = false; }); await page.locator('#fq').fill('folded-needle '); await page.locator('#fq').fill('folded-needle'); await settle(400);
		rec(K('find.foldedReopens'), await page.evaluate(() => document.getElementById('fold-test').open));
		// two hits, the first inside a closed <details> whose top is just above the view: the first hit in view is measured by its fold
		// (findRect, the fold's top), so it counts as above and the second is picked; measured by the hidden text's own box (laid out below
		// the summary in Chromium, none in Safari) it would be picked instead and its fold opened
		await page.evaluate(() => { const l = document.getElementById('log'), box = document.createElement('div'); box.id = 'fold-two-box'; box.innerHTML = '<details id="fold-two"><summary>fold two</summary><p>a quokka inside the fold</p></details><p>a quokka after the fold</p><div style="height:1500px"></div>'; l.append(box);
			l.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })); const d = document.getElementById('fold-two'); l.scrollTop += d.getBoundingClientRect().top - l.getBoundingClientRect().top + 10; }); await settle(400);
		await page.locator('#fq').fill('quokka'); await settle(500);
		rec(K('find.foldInView'), { fn: (await finds()).fn, open: await page.evaluate(() => document.getElementById('fold-two').open) });
		await page.evaluate(() => document.getElementById('fold-two-box').remove()); await settle(400);
		await page.locator('#fq').fill('zzzz-no-hit'); await settle(300);
		rec(K('find.noMatches'), await finds());
		await page.keyboard.press('Enter'); rec(K('find.enterNoHit'), (await finds()).fn);
		// the transcript changes while the bar is open: found again after the observer's pause
		await page.locator('#fq').fill('needle'); await settle(300);
		const before = (await finds()).fn;
		await push({ t: 'assistant', uuid: 'a3', ts: T(1), blocks: [{ type: 'text', text: 'A late needle arrived.' }] }); await settle(900);
		rec(K('find.liveChange'), { before, after: (await finds()).fn });
		await page.keyboard.press('Escape'); await settle(300);
		rec(K('find.escape'), await finds());
		// the close button; reopening starts from the kept query
		await page.keyboard.press('Control+f'); await settle(300);
		rec(K('find.reopen'), await finds());
		await page.locator('#fclose').click(); await settle(200);
		rec(K('find.closeButton'), await finds());
		// no chat open: Ctrl+F goes to the sidebar search and no bar shows
		await page.evaluate(() => { location.hash = '#/'; }); await settle(500);
		await page.keyboard.press('Control+f'); await settle(250);
		rec(K('find.noChat'), { find: (await finds()).hidden, active: await page.evaluate(() => document.activeElement?.id) });

		// ================= self-update =================
		// nothing to lose: a newer version in the feed reloads the page
		await fresh(); health.length = 0;
		await feed({ t: 'version', version: 'v2' }); rec(K('update.reloadsWhenIdle'), Boolean(await waitFor(gone, { timeout: 5000 })));
		// a hello of the chat's stream with another version reloads too
		await fresh();
		await push({ t: 'hello', version: 'v3', epoch: 'ep1', reset: false, older: 0, status, partial: null, project: 'sh', models: [] });
		rec(K('update.helloReloads'), Boolean(await waitFor(gone, { timeout: 5000 })));
		// a beat of the same version does nothing
		await fresh(); await feed({ t: 'beat', version: 'test' }); await settle(500);
		rec(K('update.sameVersion'), { gone: await gone(), pill: await page.locator('#update-pill').count() });
		// a draft in the box: the pill shows, nothing reloads
		await page.locator('#input').fill('my unsent draft'); await settle(200);
		await feed({ t: 'version', version: 'v2' }); await settle(700);
		rec(K('update.draftHolds'), { gone: await gone(), pill: await page.locator('#update-pill').allInnerTexts(), draft: await page.evaluate(() => document.getElementById('input').value) });
		await feed({ t: 'version', version: 'v2' }); await settle(300);
		rec(K('update.onePill'), await page.locator('#update-pill').count());
		// the pill's tap reloads and the draft is kept
		await page.locator('#update-pill').click(); rec(K('update.pillReloads'), Boolean(await waitFor(gone, { timeout: 5000 })));
		await waitFor(() => page.evaluate(() => Boolean(document.querySelector('#log .user, #log .bubble'))), { timeout: 6000 }); await settle(500);
		await page.evaluate(() => { window.__marker = 1; }); // the reloaded page: without its marker gone() stays true and the two checks below always pass
		rec(K('update.draftKept'), { stored: await page.evaluate((a) => localStorage.getItem(`draft:${a}`), A), box: await page.evaluate(() => document.getElementById('input').value), pill: await page.locator('#update-pill').count() });
		// another text box with something in it holds the reload; the 5 s interval then reloads once it is empty
		await page.evaluate(() => { document.getElementById('input').value = ''; });
		if (kind === 'phone') { await page.locator('#menu').click(); await settle(400); } // a phone's search box is in the drawer, inert (unfocusable) while it is closed
		await page.locator('#sq').fill('typing in search'); await page.locator('#sq').focus(); await settle(200);
		await feed({ t: 'version', version: 'v2' }); await settle(700);
		rec(K('update.otherBoxHolds'), { gone: await gone(), pill: await page.locator('#update-pill').count() });
		await page.locator('#sq').fill(''); await page.evaluate(() => document.activeElement?.blur());
		rec(K('update.intervalReloads'), Boolean(await waitFor(gone, { timeout: 9000 })));
		// an open sheet holds it
		await fresh(); await page.evaluate(() => document.getElementById('new').click()); await waitFor(() => page.evaluate(() => !document.getElementById('sheet').hidden), { timeout: 3000 });
		await feed({ t: 'version', version: 'v2' }); await settle(700);
		rec(K('update.sheetHolds'), { gone: await gone(), pill: await page.locator('#update-pill').count(), sheet: await page.evaluate(() => !document.getElementById('sheet').hidden) });
		// becoming visible and a page restored from the cache ask /healthz
		await fresh(); health.length = 0;
		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(400);
		const afterVis = health.length;
		await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))); await settle(300);
		const afterPlain = health.length;
		await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))); await settle(400);
		rec(K('update.healthzAsks'), { visible: afterVis, plainPageshow: afterPlain - afterVis, restored: health.length - afterPlain, gone: await gone() });
		await page.locator('#input').fill('keep this'); healthVersion = 'v9';
		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(700);
		rec(K('update.healthzNewer'), { gone: await gone(), pill: await page.locator('#update-pill').count() });
		healthVersion = 'test';
		// Settings' "Reload app" keeps the draft
		await page.evaluate(() => document.getElementById('open-settings').click()); await waitFor(() => page.locator('#app-settings').count(), { timeout: 4000 }); await openAllSettings(page); await waitFor(() => page.locator('.pill-btn', { hasText: 'Reload app' }).count(), { timeout: 4000 });
		await page.locator('.pill-btn', { hasText: 'Reload app' }).click(); rec(K('update.settingsReload'), Boolean(await waitFor(gone, { timeout: 5000 })));
		rec(K('update.settingsReloadDraft'), await page.evaluate((a) => localStorage.getItem(`draft:${a}`), A));
		await page.evaluate((a) => localStorage.removeItem(`draft:${a}`), A);

		// ================= the lock screen =================
		await fresh(); lockedState = false;
		await page.evaluate(() => window.__stubES.find((e) => /\/events/.test(e.url) && e.readyState !== 2).onerror(new Event('error'))); await settle(500);
		rec(K('lock.unlockedStreamError'), await page.evaluate(LOCK));
		lockedState = true; m = mark();
		await fresh(); await page.evaluate(() => window.__stubES.find((e) => /\/events/.test(e.url) && e.readyState !== 2).onerror(new Event('error')));
		await waitFor(() => page.evaluate(() => !document.getElementById('lock').hidden), { timeout: 4000 }); await settle(200);
		rec(K('lock.shown'), { lock: await page.evaluate(LOCK), streamsOpen: (await stub.streams()).filter((u) => /\/events/.test(u)).length, reqs: reqs(m).filter((r) => /auth\/state/.test(r)).length > 0 });
		// Unlock: the options call fails first
		m = mark(); await page.locator('#unlock').click(); await waitFor(() => page.evaluate(() => document.getElementById('lock-msg').textContent !== 'Locked'), { timeout: 4000 }); await settle(200);
		rec(K('lock.unlockFails'), { lock: await page.evaluate(LOCK), reqs: reqs(m).filter((r) => /auth/.test(r)) });
		// then it passes (the browser's Face ID prompt is replaced), the lock goes and the chat loads again
		optionsFail = false; lockedState = false;
		await page.evaluate(() => { window.SimpleWebAuthnBrowser.startAuthentication = async () => ({ id: 'cred' }); });
		m = mark(); await page.locator('#unlock').click(); await waitFor(() => page.evaluate(() => document.getElementById('lock').hidden), { timeout: 4000 }); await settle(700);
		rec(K('lock.unlockPasses'), { lock: await page.evaluate(LOCK), reqs: reqs(m).filter((r) => /auth/.test(r)), reloadedList: reqs(m).some((r) => /^GET \/api\/sessions(\?|$)/.test(r)), reconnected: reqs(m).some((r) => /\/events|\/api\/models/.test(r)) || null, streams: (await stub.streams()).filter((u) => /\/events/.test(u)).length });
		// a cancelled prompt says so
		lockedState = true; await page.evaluate(() => window.__stubES.find((e) => /\/events/.test(e.url) && e.readyState !== 2).onerror(new Event('error'))); await waitFor(() => page.evaluate(() => !document.getElementById('lock').hidden), { timeout: 4000 });
		await page.evaluate(() => { window.SimpleWebAuthnBrowser.startAuthentication = async () => { const e = new Error('x'); e.name = 'NotAllowedError'; throw e; }; });
		await page.locator('#unlock').click(); await waitFor(() => page.evaluate(() => /Cancelled/.test(document.getElementById('lock-msg').textContent)), { timeout: 4000 });
		rec(K('lock.cancelled'), await page.evaluate(LOCK));
		// the feed's own error asks too, and a 401 "locked" from any call shows it
		await fresh(); lockedState = true;
		await page.evaluate(() => window.__stubES.find((e) => /\/api\/feed/.test(e.url) && e.readyState !== 2).onerror(new Event('error')));
		await waitFor(() => page.evaluate(() => !document.getElementById('lock').hidden), { timeout: 4000 });
		rec(K('lock.feedError'), await page.evaluate(LOCK));
		await fresh(); lockedState = false;
		check(K('no page errors before the 401 step'), stub.errors.length === 0, stub.errors.join('; '));
		stub.errors.length = 0;
		let deny401 = false;
		// by path: the list's request has a query (?scope=main&limit=400), which a '**/api/sessions' glob does not match, so no 401 ever came
		await page.route((u) => u.pathname === '/api/sessions', async (r) => { if (deny401 && r.request().method() === 'GET') return r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'locked' }) }); return r.fallback(); });
		deny401 = true; await feed({ t: 'changed' }); await waitFor(() => page.evaluate(() => !document.getElementById('lock').hidden), { timeout: 4000 });
		deny401 = false;
		rec(K('lock.api401'), { lock: await page.evaluate(LOCK), streamsOpen: (await stub.streams()).filter((u) => /\/events/.test(u)).length }); // showLock closes the chat's stream: nothing streams on behind the lock

		// ================= the restart pill =================
		lists.restart = { pending: true, by: 'deploy', hold: true, busy: [{ ...BUSY }, { id: 'c', title: '', why: 'thinking' }, { id: 'me', title: 'Asker', why: 'x' }], from: 'me' };
		await fresh();
		await waitFor(() => page.evaluate(() => !document.getElementById('rsbar').hidden), { timeout: 4000 });
		rec(K('restart.painted'), await page.evaluate(RESTART));
		lists.restart = { pending: true, by: 'deploy', hold: false, busy: [], from: '' };
		await feed({ t: 'restart' }); await waitFor(() => page.evaluate(() => /running work finishes/.test(document.getElementById('rsbar').textContent)), { timeout: 4000 });
		rec(K('restart.feedRestart'), await page.evaluate(RESTART));
		lists.restart = { pending: true, by: '', hold: true, busy: [{ ...BUSY }], from: '' };
		await feed({ t: 'restart' }); await waitFor(() => page.evaluate(() => /1 chat finishes/.test(document.getElementById('rsbar').textContent)), { timeout: 4000 });
		rec(K('restart.oneChat'), await page.evaluate(RESTART));
		// Restart now: the question first, declining sends nothing
		page.__dialogs.length = 0;
		// the question is the in-app askConfirm (js/confirm.js): record its text as the old native message (title, a space, body), then answer it
		const ASK = async (accept) => { if (!await page.waitForSelector('#confirm', { timeout: 3000 }).then(() => true, () => false)) return; page.__dialogs.push(await page.evaluate(() => document.querySelector('#confirm h2').textContent + ' ' + (document.querySelector('#confirm .confirm-body')?.textContent || ''))); await (accept ? page.click('#confirm-ok') : page.keyboard.press('Escape')); };
		m = mark(); await page.locator('#rsbar .rs-go').click(); await ASK(false); await settle(500);
		rec(K('restart.askedDeclined'), { dialogs: page.__dialogs.slice(), reqs: reqs(m).filter((r) => /restart/.test(r)) });
		page.__dialogs.length = 0; m = mark(); await page.locator('#rsbar .rs-go').click(); await ASK(true); await settle(700);
		rec(K('restart.askedAccepted'), { dialogs: page.__dialogs.slice(), reqs: reqs(m).filter((r) => /restart/.test(r)), bars: await page.evaluate(RESTART), toast: await page.evaluate(() => document.getElementById('toast')?.textContent || '') });
		// already restarting: no question
		lists.restart = { pending: true, going: true, busy: [] };
		page.__dialogs.length = 0; await feed({ t: 'restart' }); await settle(400);
		rec(K('restart.going'), await page.evaluate(RESTART));
		// App Settings has the same button
		lists.restart = { pending: true, by: 'deploy', hold: true, busy: [{ ...BUSY }], from: '' };
		await feed({ t: 'restart' }); await settle(300);
		await page.evaluate(() => document.getElementById('open-settings').click()); await waitFor(() => page.locator('#restart-now').count(), { timeout: 4000 }); await settle(300);
		rec(K('restart.settingsSheet'), { button: await page.locator('#restart-now').innerText(), disabled: await page.locator('#restart-now').isDisabled(), sub: await page.locator('#restart-now').locator('xpath=../preceding-sibling::div[1]').innerText() });
		page.__dialogs.length = 0; m = mark(); await page.locator('#restart-now').click(); await ASK(true); await settle(700);
		rec(K('restart.settingsClick'), { dialogs: page.__dialogs.slice(), reqs: reqs(m).filter((r) => /restart/.test(r)), sheetClosed: await page.evaluate(() => document.getElementById('sheet').hidden) });
		// nothing pending: both bars hide
		lists.restart = { pending: false }; await feed({ t: 'restart' }); await settle(500);
		rec(K('restart.none'), await page.evaluate(RESTART));

		// ================= pop-out windows =================
		lists.restart = { pending: false };
		await fresh();
		rec(K('pop.buttonHidden'), await page.evaluate(() => document.getElementById('popwin').hidden));
		if (kind === 'desktop') {
			await page.locator('#popwin').click(); await settle(200);
			rec(K('pop.chat'), { opens: (await page.evaluate(() => window.__opens)).map((a) => a.map(strip)), href: await page.evaluate(() => window.__wins[0]?.location.href), focused: await page.evaluate(() => window.__wins[0]?.focused || 0) });
			await page.locator('#popwin').click(); await settle(200);
			rec(K('pop.chatAgain'), { opens: (await page.evaluate(() => window.__opens)).length, hash: await page.evaluate(() => window.__wins[0].location.hash), focused: await page.evaluate(() => window.__wins[0].focused || 0) });
			await page.evaluate(() => { window.__wins[0].closed = true; }); await page.locator('#popwin').click(); await settle(200);
			rec(K('pop.chatAfterClose'), (await page.evaluate(() => window.__opens)).length);
			await page.evaluate(() => { for (const w of window.__wins) w.closed = true; window.open = (...a) => { window.__opens.push(a); return null; }; });
			await page.evaluate(() => { window.__wins.length = 0; }); await page.evaluate(() => { document.getElementById('popwin').click(); }); await settle(200);
			rec(K('pop.chatBlocked'), { opens: (await page.evaluate(() => window.__opens)).length, toast: await page.evaluate(() => document.getElementById('toast')?.textContent || '') });
			// a sidebar row, middle-click
			await page.evaluate(() => { window.__opens.length = 0; window.open = (...a) => { window.__opens.push(a); const w = { closed: false, location: { hash: '', replace(u) { this.hash = new URL(u, 'http://x/').hash; }, href: 'about:blank' }, focus() { w.focused = (w.focused || 0) + 1; } }; window.__wins.push(w); return w; }; });
			await page.locator('#sessions .srow').first().click({ button: 'middle' }); await settle(200);
			rec(K('pop.rowMiddleClick'), { opens: (await page.evaluate(() => window.__opens)).map((a) => a.map(strip)), href: await page.evaluate(() => window.__wins.at(-1)?.location.href) });
			// the whole app, from App Settings
			await page.evaluate(() => { window.__opens.length = 0; window.__wins.length = 0; });
			await page.evaluate(() => document.getElementById('open-settings').click()); await waitFor(() => page.locator('#popapp').count(), { timeout: 4000 }); await settle(200);
			await page.locator('#popapp').click(); await settle(200);
			rec(K('pop.app'), { opens: (await page.evaluate(() => window.__opens)).map((a) => a.map(strip)), sheetClosed: await page.evaluate(() => document.getElementById('sheet').hidden) });
			await page.evaluate(() => document.getElementById('open-settings').click()); await waitFor(() => page.locator('#popapp').count(), { timeout: 4000 }); await settle(200);
			await page.locator('#popapp').click(); await settle(200);
			rec(K('pop.appAgain'), { opens: (await page.evaluate(() => window.__opens)).length, focused: await page.evaluate(() => window.__wins[0].focused || 0) });
		} else {
			await page.evaluate(() => document.getElementById('open-settings').click()); await waitFor(() => page.evaluate(() => !document.getElementById('sheet').hidden), { timeout: 4000 }); await settle(500);
			rec(K('pop.noAppButton'), await page.locator('#popapp').count());
		}
		// loaded as a pop-out and as the app window
		await page.goto(`${stub.origin}/?pop=1#/s/${A}`); await settle(1200);
		rec(K('pop.popoutPage'), { cls: await page.evaluate(() => [...document.documentElement.classList].sort()), popwin: await page.evaluate(() => document.getElementById('popwin').hidden), hidden: await page.evaluate(() => document.getElementById('app').classList.contains('side-hidden')) });
		await page.goto(`${stub.origin}/?win=1#/s/${A}`); await settle(1200);
		rec(K('pop.appwinPage'), { cls: await page.evaluate(() => [...document.documentElement.classList].sort()), popwin: await page.evaluate(() => document.getElementById('popwin').hidden) });
		await page.evaluate(() => document.getElementById('open-settings').click()); await waitFor(() => page.evaluate(() => !document.getElementById('sheet').hidden), { timeout: 4000 }); await settle(500);
		rec(K('pop.appwinNoButton'), await page.locator('#popapp').count());

		// ================= the device name (Face ID registration sends it) =================
		await fresh(); await page.evaluate(() => { window.SimpleWebAuthnBrowser.startRegistration = async () => ({ id: 'new' }); window.SimpleWebAuthnBrowser.browserSupportsWebAuthn = () => true; });
		await page.evaluate(() => document.getElementById('open-settings').click()); await waitFor(() => page.locator('.btn', { hasText: 'Turn on Face ID' }).count(), { timeout: 4000 }); await settle(300);
		m = mark(); await page.locator('.btn', { hasText: 'Turn on Face ID' }).click(); await settle(700);
		rec(K('device.registration'), reqs(m).filter((r) => /register/.test(r)));

		check(K('no page errors in the whole run'), stub.errors.length === 0, stub.errors.join('; '));
		await page.context().close();
	}
	if (RECORD) { writeFileSync(GOLDEN, JSON.stringify(mergeGolden(got), null, 1) + '\n'); console.log('wrote', GOLDEN); }
} finally { await browser.close(); }
summary();
