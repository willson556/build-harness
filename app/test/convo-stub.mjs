// Stubbed-page check of conversation mode, meeting mode, the iPhone app bridge and the sign-in cards, no server: node test/convo-stub.mjs
// Conversation mode and meeting mode are switched on and off for a chat (frames created and dropped, the PATCH sent), frame messages
// (convo-swipe-down, voice-command, meeting-*) are delivered with the right and a wrong origin / source, the iPhone bridge is driven through a
// fake webkit handler, and every sign-in card is shown (the "signed out" card, Sign in, Add a spare login, Add an API key). Written on the
// single-file app.js and kept as the characterisation test while these move out into public/js/convo.js and public/js/signin.js.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';
import { openAllSettings } from './lib/settings.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '22222222-3333-4444-8555-bbbbbbbbbbbb';
const now = Date.now();
const status = (id) => ({ id, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: id === A ? 'Smoke chat' : 'Other chat', since: null, activity: null, account: 'personal' });
const row = (id, title, last) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' });
const hello = (id) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(id), partial: null, project: 'smoke', models: [] });
const EV = (id) => `/api/sessions/${id}/events`;
const sessions = { sessions: [row(A, 'Smoke chat', now), row(B, 'Other chat', now - 1000)] };
const API = (extra = {}) => ({
	'GET /api/sessions': sessions, [`/api/sessions/${A}`]: { status: status(A) }, [`/api/sessions/${B}`]: { status: status(B) },
	[`/api/sessions/${A}/older`]: { events: [], older: 0 }, [`/api/sessions/${B}/older`]: { events: [], older: 0 },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' },
	'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }, { account: 'work', loggedIn: false }] },
	'GET /api/spares': { on: true, spares: [], limits: {} },
	'POST /api/claude-login/start': { url: 'https://claude.test/login' }, 'POST /api/claude-login/code': { email: 'a@example.com' },
	'POST /api/spares/start': { url: 'https://claude.test/spare' }, 'POST /api/spares/code': { ok: true }, 'POST /api/spares/key': { checked: true, name: 'api' },
	'GET /api/usage': { rows: [] }, 'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/home/x/shared.md', profiles: [{ name: 'personal', imports: true }], linked: true },
	'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [], kinds: [{ id: 'chat', name: 'Normal chats', segments: [] }] }, 'GET /api/tools': { editable: true, running: { personal: 0 }, accounts: [] },
	'GET /api/voice/state': { engine: 'local', voice: 'af_heart', voices: ['af_heart'], speed: 1, engines: true, openai: false, openaiVoices: [], openaiTones: [] },
	'GET /api/share': { enabled: false, links: [] }, 'GET /api/push/state': { devices: [] }, 'GET /api/restart': { pending: false }, 'GET /api/host': { cpu: 12, ram: { percent: 30, used: 2 ** 31, total: 2 ** 33 }, gpu: null },
	...extra,
});
const STREAMS = { '/api/feed': [{ t: 'version', version: 'test' }], [EV(A)]: [hello(A), { t: 'caughtup' }], [EV(B)]: [hello(B), { t: 'caughtup' }] };

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, { api: API(), streams: STREAMS });
		const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET' && !/\/seen$/.test(c.path)).map((c) => `${c.method} ${c.path} ${c.body || ''}`.trim());
		const mark = () => stub.calls.length;
		const n = (sel) => page.locator(sel).count();
		const same = (name, from, want) => { const got = sent(from); check(`${kind}: ${name} sends ${JSON.stringify(want)}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got)); };
		// a message as the page receives it from a frame: source is that frame's window, origin as given
		const post = (sel, data, origin) => page.evaluate(([sel, data, origin]) => {
			const f = document.querySelector(sel); const src = f ? f.contentWindow : null;
			window.dispatchEvent(new MessageEvent('message', { data, origin: origin || location.origin, source: src }));
		}, [sel, data, origin || null]);
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((c) => c >= 1));
		await sleep(300);

		// ---- conversation mode on and off
		check(`${kind}: no voice bar before conversation mode`, (await n('#convo iframe')) === 0 && await page.locator('#convo').isHidden());
		let m = mark(); await page.locator('#convo-btn').click(); await sleep(400);
		same('the conversation button', m, [`PATCH /api/sessions/${A} {"convo":true}`]);
		check(`${kind}: the voice bar frame is created for this chat`, (await page.locator('#convo iframe').getAttribute('src')) === `/voice/?embed=1&session=${A}` && await page.locator('#convo-btn').getAttribute('aria-pressed') === 'true');
		// swipe down: wrong origin, then a window that is not the frame, then the frame
		m = mark(); await post('#convo iframe', { t: 'convo-swipe-down' }, 'http://evil.test'); await sleep(200);
		check(`${kind}: a swipe from a wrong origin is ignored`, sent(m).length === 0 && (await n('#convo iframe')) === 1);
		await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { t: 'convo-swipe-down' }, origin: location.origin, source: window })));
		await sleep(200);
		check(`${kind}: a swipe from a window that is not the voice frame is ignored`, sent(m).length === 0);
		await post('#convo iframe', { t: 'convo-swipe-down' }); await sleep(400);
		same('a swipe down in the frame', m, [`PATCH /api/sessions/${A} {"convo":false}`]);
		check(`${kind}: the voice bar is dropped`, (await n('#convo iframe')) === 0 && await page.locator('#convo').isHidden());
		// voice-command open: switches the conversation to the other chat
		m = mark(); await page.locator('#convo-btn').click(); await sleep(400);
		await post('#convo iframe', { t: 'voice-command', action: 'open', id: B }, 'http://evil.test'); await sleep(200);
		check(`${kind}: a voice command from a wrong origin does nothing`, sent(m).join('|') === `PATCH /api/sessions/${A} {"convo":true}` && page.url().includes(A));
		await post('#convo iframe', { t: 'voice-command', action: 'open', id: 'not-an-id' }); await sleep(200);
		check(`${kind}: a voice command with a bad id does nothing`, sent(m).length === 1);
		await post('#convo iframe', { t: 'voice-command', action: 'open', id: B, from: A, fromConvo: true }); await sleep(600);
		same('a spoken switch', m, [`PATCH /api/sessions/${A} {"convo":true}`, `PATCH /api/sessions/${B} {"convo":true}`, `PATCH /api/sessions/${A} {"convo":false}`]);
		check(`${kind}: the page moved to the other chat`, page.url().includes(B));
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(500);
		// opening another chat while the bar listens (2026-12-08): on a desktop the same frame is re-pointed (voiceRetarget) and the mode moves
		// with him; on a phone the frame goes as before. The frame's liveness is faked (no microphone here).
		const patches = (from) => sent(from).filter((c) => c.startsWith('PATCH'));
		m = mark(); await page.locator('#convo-btn').click(); await sleep(400);
		await page.evaluate(() => { const w = document.querySelector('#convo iframe').contentWindow; window.__fr = document.querySelector('#convo iframe'); window.__rt = []; w.voicePhase = () => 'on'; w.voiceRetarget = (id, ready) => { window.__rt.push(id); ready.then((v) => window.__rt.push(v)); }; });
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, B); await sleep(700);
		const rt = await page.evaluate(() => ({ rt: window.__rt, same: document.querySelector('#convo iframe') === window.__fr, id: document.querySelector('#convo iframe')?.dataset.id, hidden: document.getElementById('convo').hidden, pressed: document.getElementById('convo-btn').getAttribute('aria-pressed') }));
		if (kind === 'desktop') {
			check(`${kind}: opening another chat keeps the listening bar's frame and re-points it`, rt.same && rt.id === B && !rt.hidden && rt.pressed === 'true' && JSON.stringify(rt.rt) === JSON.stringify([B, true]), JSON.stringify(rt));
			check(`${kind}: opening another chat while listening turns the mode on there and off here`, JSON.stringify(patches(m)) === JSON.stringify([`PATCH /api/sessions/${A} {"convo":true}`, `PATCH /api/sessions/${B} {"convo":true}`, `PATCH /api/sessions/${A} {"convo":false}`]), JSON.stringify(patches(m)));
			// a bar that is on but not listening stays with its chat (the frame goes, nothing is switched)
			await page.evaluate(() => { document.querySelector('#convo iframe').contentWindow.voicePhase = () => 'off'; });
			m = mark(); await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(600);
			check(`${kind}: a bar that is not listening is not carried`, (await n('#convo iframe')) === 0 && patches(m).length === 0, JSON.stringify(patches(m)));
			await page.evaluate((id) => { location.hash = `#/s/${id}`; }, B); await sleep(500);
			if (await page.locator('#convo-btn').getAttribute('aria-pressed') === 'true') { await page.locator('#convo-btn').click(); await sleep(300); }
			await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(500);
		} else {
			check(`${kind}: on a phone opening another chat drops the bar as before`, !rt.same && (await n('#convo iframe')) === 0 && rt.rt.length === 0, JSON.stringify(rt));
			check(`${kind}: opening another chat on a phone switches nothing`, JSON.stringify(patches(m)) === JSON.stringify([`PATCH /api/sessions/${A} {"convo":true}`]), JSON.stringify(patches(m)));
			await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(500);
			if (await page.locator('#convo-btn').getAttribute('aria-pressed') === 'true') { await page.locator('#convo-btn').click(); await sleep(300); }
		}

		// ---- meeting mode on and off
		const sel = '#meeting iframe';
		const startMeet = async () => { await page.locator('#titlebox').click(); await page.locator('#sheet button', { hasText: /^Meeting$/ }).click(); }; // a phone's top bar has no start icon: the chat's sheet has Meeting (2026-11-30)
		check(`${kind}: no meeting frame at first, no start icon in the top bar (it is in the chat\'s sheet)`, (await n(sel)) === 0 && !(await page.locator('#meetstart').isVisible()) && await page.locator('#meetpill').isHidden());
		m = mark(); await startMeet(); await sleep(500);
		same('the meeting start icon', m, [`PATCH /api/sessions/${A} {"meeting":true}`]);
		check(`${kind}: the meeting frame is created and the pill replaces the start icon`, (await page.locator(sel).getAttribute('src')) === `/meeting/?session=${A}` && await page.locator('#meetpill').isVisible() && await page.locator('#meetstart').isHidden());
		const layout = () => page.locator('#meeting').getAttribute('data-layout');
		check(`${kind}: the panel has a layout`, ['side', 'strip', 'tall'].includes(await layout()), String(await layout()));
		await post(sel, { t: 'meeting-state', on: true, talk: true, err: '', screens: 1 }, 'http://evil.test'); await sleep(100);
		check(`${kind}: a state from a wrong origin is ignored`, !(await page.locator('#meetpill').evaluate((e) => e.classList.contains('rec'))));
		await post(sel, { t: 'meeting-state', on: true, talk: true, err: '', screens: 1 }); await sleep(100);
		check(`${kind}: meeting-state marks the pill recording and talking`, await page.locator('#meetpill').evaluate((e) => e.classList.contains('rec') && e.classList.contains('talk')));
		await post(sel, { t: 'meeting-hide' }); await sleep(100);
		check(`${kind}: meeting-hide clips the panel`, (await layout()) === 'hidden' && (await page.locator('#meetpill').getAttribute('aria-pressed')) === 'false');
		await page.locator('#meetpill').click(); await sleep(100);
		check(`${kind}: the pill brings it back`, (await layout()) !== 'hidden' && (await page.locator('#meetpill').getAttribute('aria-pressed')) === 'true');
		await post(sel, { t: 'meeting-cards', n: 3 }); await sleep(100);
		check(`${kind}: meeting-cards sets the strip's card count (at most 2)`, (await page.locator(sel).getAttribute('data-cards')) === '2');
		await post(sel, { t: 'meeting-cards', n: 0 }); await sleep(100);
		check(`${kind}: and clears it`, (await page.locator(sel).getAttribute('data-cards')) === null);
		await post(sel, { t: 'meeting-ask', text: 'what was decided?', send: false }); await sleep(100);
		check(`${kind}: meeting-ask without send puts the text in the message box`, (await page.locator('#input').inputValue()) === 'what was decided?', await page.locator('#input').inputValue());
		const before = await layout();
		await post(sel, { t: 'meeting-size' }); await sleep(100);
		const after = await layout();
		check(`${kind}: meeting-size changes the layout`, before !== after, `${before} -> ${after}`);
		await page.evaluate(() => localStorage.removeItem('meeting-layout'));
		// leaving the chat keeps its meeting frame in the background; the other chat shows an away pill
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, B); await sleep(600);
		check(`${kind}: the meeting frame stays in the background in another chat, the pill says so`, (await n(sel)) === 1 && /Meeting · /.test(await page.locator('#meetpill .ml').innerText()) && (await layout()) === 'hidden');
		// …in the meeting chat's colour, not the open chat's (Ben, 2026-12-16)
		const pc = await page.evaluate(async ([a, b]) => { const { identColor } = await import('/js/marks.js'), p = document.getElementById('meetpill'), cs = getComputedStyle(p); return { got: cs.getPropertyValue('--accent').trim().toLowerCase(), a: identColor(a).toLowerCase(), b: identColor(b).toLowerCase(), bg: cs.backgroundColor, page: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase() }; }, [A, B]);
		check(`${kind}: the away pill wears the meeting chat's colour, not the open chat's`, pc.got === pc.a && pc.a !== pc.b && pc.page === pc.b, JSON.stringify(pc));
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-away-${kind}.png`, clip: { x: 0, y: 0, width: kind === 'phone' ? 390 : 1280, height: 64 } });
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, A); await sleep(600);
		await stub.push(EV(A), { t: 'status', status: { ...status(A), meeting: true } }); await sleep(200);
		check(`${kind}: back in the meeting chat the pill has no override (the page accent is that chat's already)`, await page.evaluate(() => !document.getElementById('meetpill').style.getPropertyValue('--mc')));
		m = mark(); await post(sel, { t: 'meeting-off' }, 'http://evil.test'); await sleep(200);
		check(`${kind}: meeting-off from a wrong origin does nothing`, sent(m).length === 0 && (await n(sel)) === 1);
		await post(sel, { t: 'meeting-off' }); await sleep(500);
		same('meeting-off', m, [`PATCH /api/sessions/${A} {"meeting":false}`]);
		check(`${kind}: the meeting frame is dropped`, (await n(sel)) === 0 && await page.locator('#meeting').isHidden() && await page.locator('#meetpill').isHidden());

		// ---- the signed-out card, and the sign-in sheets
		await stub.push(EV(A), { t: 'assistant', uuid: 'l1', seq: 5, needsLogin: true, blocks: [{ type: 'text', text: 'Login expired' }] });
		check(`${kind}: the signed-out card is drawn`, Boolean(await waitFor(() => n('.card.needs-login').then((c) => c === 1))) && /signed out/.test(await page.locator('.card.needs-login .ct').innerText()));
		await page.locator('.card.needs-login button:has-text("Sign in")').click(); await sleep(400);
		check(`${kind}: Sign in opens the sign-in sheet and asks for a link`, /Sign in to Claude/.test(await page.locator('#sheet h2').first().innerText()) && stub.calls.some((c) => c.path === '/api/claude-login/start'));
		const startBody = stub.calls.filter((c) => c.path === '/api/claude-login/start').pop()?.body;
		check(`${kind}: the link request names the chat's account`, startBody === '{"account":"personal"}', String(startBody));
		check(`${kind}: the sheet shows the link and Finish is disabled until a code is typed`, (await page.locator('#signin a.btn[href="https://claude.test/login"]').count()) === 1 && await page.locator('#signin button:has-text("Finish signing in")').isDisabled());
		m = mark(); await page.locator('#signin input').fill('abc-123'); await page.locator('#signin button:has-text("Finish signing in")').click(); await sleep(500);
		same('finishing the sign-in', m, ['POST /api/claude-login/code {"code":"abc-123","account":"personal"}']);
		check(`${kind}: the sheet closes after sign-in`, await page.locator('#sheet').isHidden());

		// the spare login and API key sheets, from App Settings
		const openSettings = async () => { if (kind === 'phone') await page.locator('#menu').click().catch(() => {}); await page.evaluate(() => document.getElementById('open-settings').click()); await sleep(1200); await openAllSettings(page); };
		await openSettings();
		await page.locator('#spare-logins button:has-text("Add an API key")').click(); await sleep(300);
		check(`${kind}: Add an API key opens its sheet`, /Add an API key/.test(await page.locator('#sheet h2').first().innerText()));
		m = mark(); await page.locator('input[aria-label="Anthropic API key"]').fill('sk-ant-test'); await page.locator('#sheet button:has-text("Add")').first().click(); await sleep(500);
		same('adding an API key', m, ['POST /api/spares/key {"name":"api","key":"sk-ant-test"}']);
		await openSettings();
		await page.locator('#spare-logins button:has-text("Add a spare login")').click(); await sleep(300);
		check(`${kind}: Add a spare login opens its sheet`, /Add a spare login/.test(await page.locator('#sheet h2').first().innerText()));
		m = mark(); await page.locator('input[aria-label="Spare login name"]').fill('Max2'); await page.locator('#spare-signin button:has-text("Next")').click(); await sleep(500);
		same('starting a spare login', m, ['POST /api/spares/start {"name":"max2","again":false}']);
		check(`${kind}: the spare sheet shows its link`, (await page.locator('#spare-signin a.btn[href="https://claude.test/spare"]').count()) === 1);
		m = mark(); await page.locator('#spare-signin input').fill('code-9'); await page.locator('#spare-signin button:has-text("Finish")').click(); await sleep(500);
		same('finishing a spare login', m, ['POST /api/spares/code {"name":"max2","code":"code-9"}']);
		// Settings' per-account Sign in buttons
		await openSettings();
		m = mark(); await page.locator('#claude-account .acct').nth(1).locator('button:has-text("Sign in")').click(); await sleep(500);
		check(`${kind}: the work account's Sign in asks for its own link`, stub.calls.slice(m).some((c) => c.path === '/api/claude-login/start' && c.body === '{"account":"work"}') && /: work/.test(await page.locator('#sheet h2').first().innerText()));
		await page.keyboard.press('Escape');
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}

	// ---- the iPhone app: the page draws the bar and talks to the app through webkit.messageHandlers.build
	{
		const c = await ctx(browser, 'phone', { serviceWorkers: 'block' });
		const page = await c.newPage();
		await page.addInitScript(() => { window.__native = []; window.webkit = { messageHandlers: { build: { postMessage: (m) => window.__native.push(JSON.stringify(m)) } } }; });
		const stub = await installStub(page, { api: API(), streams: STREAMS });
		const sent = (from) => stub.calls.slice(from).filter((x) => x.method !== 'GET' && !/\/seen$|\/api\/push\/presence$/.test(x.path)).map((x) => `${x.method} ${x.path} ${x.body || ''}`.trim());
		const nat = () => page.evaluate(() => window.__native.splice(0));
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#sessions .srow').count().then((x) => x >= 1)); await sleep(300);
		check('app: the page tells the app it is ready and marks itself native', (await nat()).includes('{"t":"ready"}') && await page.evaluate(() => document.documentElement.classList.contains('native') && typeof window.buildNative.state === 'function'));
		await page.locator('#convo-btn').click(); await sleep(200);
		// the message carries the tap's time (`at`, for the app's timing log, 2026-12-08); the page draws "Starting…" before the app answers
		const startMsg = (await nat()).map((m) => { const o = JSON.parse(m); delete o.at; return JSON.stringify(o); });
		check('app: the conversation button asks the app to start (no PATCH from the page)', JSON.stringify(startMsg) === JSON.stringify([`{"t":"convo","on":true,"id":"${A}","title":"Smoke chat"}`]) && sent(0).length === 0);
		check('app: the bar says "Starting…" before the app answers', /^Starting/.test(await page.locator('#convo .nlabel').innerText()));
		await page.evaluate((id) => window.buildNative.state({ phase: 'listening', id, title: 'Smoke chat', look: 'listening', canStop: true, muted: false, text: '' }), A); await sleep(200);
		check('app: the app\'s state draws the bar with its words', (await page.locator('#convo .nbar').count()) === 1 && /Listening · tap to mute/.test(await page.locator('#convo .nlabel').innerText()) && (await page.locator('#convo .nstop').count()) === 1);
		check('app: the chat row and header carry the conversation mark', (await page.locator('.convomark').count()) >= 1);
		await page.locator('#convo .ntalk').click(); await sleep(100);
		check('app: tapping the mic mutes through the app', JSON.stringify(await nat()) === '["{\\"t\\":\\"mute\\",\\"on\\":true}"]');
		await page.evaluate(() => window.buildNative.state({ muted: true, look: 'muted' })); await sleep(150);
		check('app: muted shows "Muted"', /Muted/.test(await page.locator('#convo .nlabel').innerText()));
		await page.locator('#convo .nstop').click(); await page.locator('#convo .nend').click(); await sleep(100);
		check('app: Stop and the cross post stop and end', JSON.stringify(await nat()) === '["{\\"t\\":\\"stop\\"}","{\\"t\\":\\"end\\"}"]');
		await page.evaluate(() => window.buildNative.state({ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', title: 'Elsewhere', muted: false, look: 'listening' })); await sleep(150);
		check('app: a conversation in another chat names it and offers Open', /in Elsewhere/.test(await page.locator('#convo .nwhere').innerText()) && (await page.locator('#convo .nbar button:has-text("Open")').count()) === 1);
		await page.evaluate(() => window.buildNative.state({ phase: 'off', id: '', look: 'off' })); await sleep(150);
		check('app: with the app idle the bar goes', await page.locator('#convo').isHidden());
		check('app: no console or page errors', stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await c.close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
await browser.close();
summary();
