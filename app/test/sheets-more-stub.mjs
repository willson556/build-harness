// Stubbed-page check of the sheet paths sheets-stub.mjs does not reach, no server: node test/sheets-more-stub.mjs
// A status with a context and two background tasks (Open, Output, Stop), Terminal, Meeting, the system prompt's Edit (App Settings), two
// accounts (New and Move ask the account first, a letter goes to Quick thought), the exact board-fallback toast and a board reload, and
// a sheet opened during a swipe-close's slide-out (the sheetGen guard).
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa', B = '22222222-3333-4444-8555-bbbbbbbbbbbb';
const now = Date.now();
const MODELS = [{ value: 'default', name: 'Default', efforts: ['low', 'medium', 'high'] }, { value: 'opus', name: 'Opus', efforts: ['low', 'medium', 'high'] }, { value: 'haiku', name: 'Haiku', noEffort: true }];
const context = { percent: 40, used: 80000, max: 200000, categories: [{ id: 'system', name: 'System prompt', tokens: 3000, kind: 'system' }, { id: 'msgs', name: 'Messages', tokens: 77000, kind: 'messages' }, { id: 'free', name: 'Free space', tokens: 120000, kind: 'free' }], memory: [{ path: '/home/x/CLAUDE.md', tokens: 500 }], mcp: [] };
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [{ id: 't1', type: 'local_agent', description: 'agent task' }, { id: 't2', type: 'local_bash', description: 'bash task', hasOutput: true }], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: 'default', mode: 'bypassPermissions', context, title: 'Smoke chat', since: null, activity: null, account: 'personal', meeting: false };
const row = (id, title, last, account = 'personal') => ({ id, cwd: '/tmp/smoke', account, project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'build', preview: '' });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: MODELS };
const PROJECTS = [{ name: 'smoke', path: '/tmp/smoke', hint: 'the smoke folder' }, { name: 'other', path: '/tmp/other', hint: 'another folder' }];
const seg = (id, name, text, extra = {}) => ({ id, name, text, builtin: true, edited: false, ...extra });
const PROMPTS = { max: { name: 80, segment: 20000 }, onLead: "on", segments: [seg("s1", "Seg one", "text of seg one"), seg("s2", "Voice notes", "Speak plainly.")],
	kinds: [{ id: "chat", name: "Normal chats", desc: "Every normal chat.", segments: ["s1"], lead: "Hi" }, { id: "convo", name: "Conversation chats", desc: "Voice.", segments: ["s2"] }] };
const server = (id, name, on = true) => ({ kind: "server", id, name, on, status: on ? "connected" : "off", type: "stdio", tools: 2, what: "echo" });
const TOOLS = { editable: true, running: { personal: 0, work: 0 }, accounts: [{ name: "personal", settingsFile: "/home/x/.claude/settings.json", servers: [server("echo", "echo-ok")], plugins: [], connectors: [] }, { name: "work", settingsFile: "/home/x/.claude-work/settings.json", servers: [server("wk", "work-srv")], plugins: [], connectors: [] }] };
const VOICE = { voice: "af_heart", voices: ["af_heart", "am_adam"], speed: 1, engines: true };
const USAGE = { rows: [{ label: "Current week (all models)", percent: 42, resetsAt: now + 3 * 864e5 }] };
const browser = await launch();
try {
	await Promise.all(['desktop', 'phone'].map(async (kind) => {
		const context2 = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await context2.newPage();
		page.on('dialog', (d) => d.accept()); page.on('pageerror', (e) => console.log('PAGEERROR ' + kind + ' ' + (e.stack || e.message).split('\n').slice(0, 6).join(' / ')));
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': (r) => (/scope=archive/.test(r.url) ? { sessions: [] } : { sessions: [row(A, 'Smoke chat', now)] }),
				[`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
				'/api/accounts': { accounts: ['personal', 'work'], default: 'personal' }, 'GET /api/push/state': { devices: [] },
				'GET /api/projects': { projects: PROJECTS }, 'GET /api/models': { models: MODELS },
				'GET /api/share': { enabled: true, links: [{ id: A, shared: true, enabled: true, url: 'https://x.test/v/abc', suggest: false }] },
				'GET /api/prompts': PROMPTS, 'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }, { account: 'work', loggedIn: false }] }, 'GET /api/spares': { on: true, spares: [], limits: {} }, 'GET /api/usage': USAGE, 'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/home/x/shared.md', profiles: [{ name: 'personal', imports: true }], linked: true }, 'GET /api/tools': TOOLS, 'GET /api/voice/state': VOICE, 'GET /api/restart': { pending: false }, 'GET /api/host': { cpu: 12, ram: { percent: 30, used: 2 ** 31, total: 2 ** 33 }, gpu: null }, 'GET /api/prefs': {},
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				[`POST /api/sessions/${A}/subagent`]: { running: true, events: [] },
				[`POST /api/sessions/${A}/task-output`]: { text: 'bash output here' },
				[`POST /api/sessions/${A}/share`]: { id: A, shared: true, enabled: true, url: 'https://x.test/v/new', suggest: true },
				[`POST /api/sessions/${A}/move`]: { cwd: '/tmp/other', account: 'work', project: 'other' },
				'POST /api/concierge/thought': { to: 'board' },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u0', text: 'first message' }, { t: 'assistant', uuid: 'a0', blocks: [{ type: 'text', text: 'ok' }] }, { t: 'user', uuid: 'u1', text: '/compact', command: true }, { t: 'caughtup' }] },
		});
		const calls = (from, re) => stub.calls.slice(from).filter((c) => re.test(`${c.method} ${c.path}${c.query || ''}`));
		const isOpen = () => page.locator('#sheet:not([hidden])').count().then((n) => n === 1);
		const opened = async () => { const o = await waitFor(isOpen, { timeout: 3000 }); await sleep(250); return o; };
		const closed = () => waitFor(() => isOpen().then((o) => !o), { timeout: 2000 });
		const text = () => page.locator('#sheet').innerText().catch(() => '');
		const key = async (k) => { await page.keyboard.press(k); await sleep(150); };
		const settings = async () => { if (await isOpen()) { await key('Escape'); await closed(); } await page.keyboard.press('Control+m'); return opened(); };
		const home = async () => { await page.goto(stub.url(`#/s/${A}`)); await waitFor(() => page.locator('#log .user').count().then((c) => c >= 1)); await sleep(400); };
		await home();
		let m;
		// contextView in the settings sheet
		await settings();
		check(`${kind}: the context section is drawn by contextView`, /80k of 200k context \(40%\)/.test(await text()) && (await page.locator('#sheet .ctxbar').count()) === 1, (await text()).slice(-300));
		// shareBox in its shared state: Copy, suggestions, New link, Stop sharing
		await waitFor(() => page.locator('#share-link .mstate').innerText().then((t) => /^On/.test(t)));
		await page.locator('#share-link').click(); await waitFor(() => page.locator('#share-url').count().then((c) => c === 1));
		await page.locator('#share-sug').click(); await waitFor(() => page.locator('#share-suggest').count().then((c) => c === 1));
		m = stub.calls.length; await page.locator('#share-suggest').click(); await sleep(200);
		check(`${kind}: the suggestions switch posts`, calls(m, /POST .*\/share$/).length === 1 && JSON.parse(calls(m, /POST .*\/share$/)[0].body).suggest === true);
		// radioList keys: ArrowDown/End/Home move the focus within the model list
		await page.locator('#sheet [role=radiogroup][aria-label="Model"] .optc[data-value=default]').focus(); await sleep(100);
		await key('ArrowDown'); const a1 = await page.evaluate(() => document.activeElement?.dataset?.value);
		await key('End'); const a2 = await page.evaluate(() => document.activeElement?.dataset?.value);
		await key('Home'); const a3 = await page.evaluate(() => document.activeElement?.dataset?.value);
		check(`${kind}: radioList arrows, End, Home move the focus`, a1 === 'opus' && a2 === 'haiku' && a3 === 'default', `${a1} ${a2} ${a3}`);
		// background tasks: Open (subagentSheet), its polling stops when another sheet replaces it (SH.gen)
		await settings();
		m = stub.calls.length; await page.locator('#sheet .pill-btn', { hasText: 'Open' }).click(); await sleep(300);
		check(`${kind}: Open on a subagent task opens subagentSheet and polls`, /agent task/.test(await text()) && calls(m, /\/subagent$/).length === 1, String(calls(m, /\/subagent$/).length));
		await sleep(3300);
		const polls = calls(m, /\/subagent$/).length;
		check(`${kind}: it polls again while open`, polls >= 2, String(polls));
		await page.keyboard.press('Control+Shift+N'); await sleep(300);
		check(`${kind}: Quick thought replaces it`, (await page.locator('#sheet .thoughtsheet').count()) === 1);
		const n1 = calls(m, /\/subagent$/).length; await sleep(3600);
		check(`${kind}: the replaced subagent sheet stops polling (SH.gen)`, calls(m, /\/subagent$/).length === n1, `${n1} -> ${calls(m, /\/subagent$/).length}`);
		await key('Escape'); await closed();
		// Output (taskOutputSheet) and Stop
		await settings();
		m = stub.calls.length; await page.locator('#sheet .pill-btn', { hasText: 'Output' }).click(); await sleep(300);
		check(`${kind}: Output opens taskOutputSheet`, /bash output here/.test(await text()) && calls(m, /\/task-output$/).length === 1);
		await settings();
		m = stub.calls.length; await page.locator('#sheet .pill-btn', { hasText: 'Stop' }).first().click(); await sleep(300);
		check(`${kind}: Stop posts stop-task and closes`, calls(m, /\/stop-task$/).length === 1 && JSON.parse(calls(m, /\/stop-task$/)[0].body).taskId === 't1' && Boolean(await closed()));
		// Meeting (toggleMeeting) and Terminal (openTermHere)
		await settings();
		m = stub.calls.length; await page.locator('#sheet .chatbtns .btn', { hasText: /^Meeting$/ }).click(); await sleep(300);
		check(`${kind}: Meeting closes the sheet and patches meeting:true`, Boolean(await closed()) && calls(m, /^PATCH /).some((c) => JSON.parse(c.body).meeting === true));
		await home(); await settings();
		await page.locator('#sheet .chatbtns .btn', { hasText: 'Terminal' }).click(); await sleep(400);
		check(`${kind}: Terminal closes the sheet and goes to #/term`, Boolean(await closed()) && (await page.evaluate(() => location.hash)) === '#/term');
		await home();
		// the top bar keeps the essentials on a phone; Notifications, Meeting and Files are one tap away in this sheet (Ben, 2026-11-30)
		const bar = await page.evaluate(() => Object.fromEntries(['menu', 'titlebox', 'bell', 'meetstart', 'files', 'popwin'].map((id) => { const e = document.getElementById(id), r = e?.getBoundingClientRect(); return [id, Boolean(r && r.width && r.height && getComputedStyle(e).display !== 'none')]; })));
		check(`${kind}: top bar ${kind === 'phone' ? 'has only ☰ and the title (no bell, meeting or files)' : 'keeps the files icon, no bell or meeting icon (2026-12-04)'}`, bar.menu === (kind === 'phone') && bar.titlebox && !bar.bell && !bar.meetstart && (kind === 'phone' ? !bar.files && !bar.popwin : bar.files), JSON.stringify(bar)); // (the meeting icon gives way to the pill: Meeting was turned on above)
		if (kind === 'phone') { // what is left on a 390 px bar: ☰, the title filling the rest, and a pill only while a meeting or desktop runs
			// the buttons on the right are in .hacts (2026-12-03); both sides keep the wider side's width so the title is centred (.hcenter), or, too narrow for that, the title takes what the buttons leave
			const tb = await page.evaluate(() => { const top = document.getElementById('top'), w = (e) => e ? e.getBoundingClientRect().width : 0, kids = [...top.querySelectorAll(':scope > button, :scope > .hacts > *')].filter((e) => w(e)), side = Math.max(w(document.getElementById('menu')), w(top.querySelector('.hacts'))); return { ids: kids.map((e) => e.id), t: top.clientWidth, title: Math.round(w(document.getElementById('titlebox'))), centred: top.classList.contains('hcenter'), side: Math.round(side), rest: Math.round(kids.filter((e) => e.id !== 'titlebox').reduce((a, e) => a + w(e), 0)), over: top.scrollWidth > top.clientWidth + 1, whole: [document.getElementById('title'), document.getElementById('sub')].every((e) => e.scrollWidth <= e.clientWidth + 1) }; });
			await page.screenshot({ path: '/tmp/sheets-more-phone-top.png', clip: { x: 0, y: 0, width: 390, height: 70 } });
			check(`${kind}: the bar holds only ☰, the title and running pills, and the title fills the rest (between equal sides when centred) or is not cut`, tb.ids.every((id) => ['menu', 'titlebox', 'meetpill', 'deskpill'].includes(id)) && !tb.over && (tb.whole || tb.title >= tb.t - (tb.centred ? 2 * tb.side : tb.rest) - 30), JSON.stringify(tb)); // whole: the title and the line under it fit, so the box need not be wider
		}
		await settings();
		check(`${kind}: "Pop out into its own window" is ${kind === 'phone' ? 'absent (no second window)' : 'the first item'} in the chat sheet`, await page.evaluate((ph) => { const b = document.getElementById('sheet-popout'); return ph ? !b : Boolean(b) && document.querySelector('#sheet .setsheet').children[1].contains(b); }, kind === 'phone'));
		await page.locator('#sheet .chatbtns .btn', { hasText: /^Notifications/ }).click(); await sleep(400);
		check(`${kind}: Notifications opens the chat's notification sheet in one tap`, Boolean(await isOpen()) && /Notifications for this chat/.test(await text()), (await text()).slice(0, 120));
		await settings();
		await page.locator('#sheet .chatbtns .btn', { hasText: /^Files$/ }).click(); await sleep(500);
		check(`${kind}: Files closes the sheet and opens the files pane in one tap`, Boolean(await closed()) && await page.locator('#viewer:not([hidden]) .vfiles').isVisible());
		await page.keyboard.press('Control+e'); await waitFor(() => page.locator('#viewer').isHidden(), { timeout: 3000 });
		await home();
		// chatPromptBox's Edit: closes, opens App Settings on the segment (PK, appSettingsSheet)
		await settings();
		await waitFor(() => page.locator('#sheet .pseg .pill-btn').count().then((c) => c >= 1));
		await page.locator('#sheet .pseg .pill-btn', { hasText: 'Edit' }).first().click(); await sleep(1200);
		check(`${kind}: the prompt's Edit opens App Settings with the segment open`, (await page.locator('#sheet #prompt-segs').count()) === 1 && (await page.locator('#sheet #prompt-segs .pseg.open').count()) >= 1, (await text()).slice(0, 200));
		await key('Escape'); await closed();
		// a command message: the message sheet's note
		await page.locator('#log .user .bubble').last().dispatchEvent('contextmenu'); await opened();
		check(`${kind}: a command's message sheet says it cannot be rewound to`, /Commands cannot be rewound to/.test(await text()), await text());
		await key('Escape'); await closed();
		// two accounts: New asks the account first; a letter goes to Quick thought; Backspace comes back; 2 picks work; Backspace on the folder list comes back
		if (kind === 'phone') { await page.locator('#menu').click(); await sleep(200); }
		await page.locator('#new').click(); await opened(); m = stub.calls.length; await page.waitForSelector('textarea.thought:focus'); await page.keyboard.press('Control+n'); await opened(); await waitFor(() => text().then((t) => /New chat as/.test(t)), { timeout: 3000 });
		check(`${kind}: New with two accounts and none chosen asks the account`, /New chat as/.test(await text()) && (await page.locator('#sheet .optc').count()) === 3, await text());
		await key('Home'); await key('End');
		check(`${kind}: Home/End on a list without a filter`, /Quick thought/.test(await page.locator('#sheet .optc.hl').innerText()));
		await key('Home');
		await page.keyboard.press('h'); await sleep(200);
		check(`${kind}: a letter on the account list opens Quick thought with it`, (await page.locator('#sheet textarea.thought').inputValue().catch(() => '')) === 'h');
		await key('Backspace'); await key('Backspace');
		check(`${kind}: Backspace in the emptied box goes back to the account list`, /New chat as/.test(await text()));
		await key('2'); await sleep(200);
		check(`${kind}: 2 picks the second account and lists its folders`, /New work chat in/.test(await text()), await text());
		await key('Backspace');
		check(`${kind}: Backspace on the empty filter goes back to the account list`, /New chat as/.test(await text()));
		await key('Escape'); await closed();
		// two accounts: Move is one sheet, a Profile field (chips) above the Project box (2026-12-16); ⇧Tab reaches the chips, → picks work, Enter moves
		await settings();
		await page.locator('#sheet .chatbtns .btn', { hasText: 'Move' }).click(); await opened();
		check(`${kind}: Move with two accounts shows the profile and project fields in one sheet`, /Move chat/.test(await text()) && (await page.locator('#sheet .mv-chips .btn-chip').count()) === 2, await text());
		await key('Shift+Tab'); await key('ArrowRight'); await key('Enter');
		check(`${kind}: → on the profile chips picks work, Enter returns to the project box`, /^work/.test(await page.locator('#sheet .mv-chips .btn-chip.on').innerText()) && await page.evaluate(() => Boolean(document.activeElement?.matches('#sheet input.kfilter'))), await text());
		m = stub.calls.length; await key('Enter'); await sleep(300);
		check(`${kind}: Enter moves the chat to that account and folder`, calls(m, /\/move$/).length === 1 && JSON.parse(calls(m, /\/move$/)[0].body).account === 'work');
		if (await isOpen()) { await key('Escape'); await closed(); }
		// the board fallback of a thought: the exact toast and a board reload (thoughtSent: BD, loadBoard)
		await home();
		m = stub.calls.length; await page.keyboard.press('Control+Shift+N'); await opened(); await page.keyboard.type('to the board'); await key('Enter'); await sleep(400);
		const toast = await page.evaluate(() => document.getElementById('toast')?.textContent || '');
		check(`${kind}: a thought sent to the board says so and reloads the board`, /could not take it, so it went on the board/.test(toast) && calls(m, /^GET \/api\/board/).length >= 1, `${toast} / ${calls(m, /^GET \/api\/board/).length}`);
		// phone: a swipe-close followed at once by a new sheet: the delayed close must not close the new one (sheetGen)
		if (kind === 'phone') {
			const cdp = await context2.newCDPSession(page);
			const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
			await settings(); await sleep(200);
			const box = await page.locator('#sheet').boundingBox();
			await touch('touchStart', 200, box.y + 60); for (let k = 1; k <= 25; k++) { await touch('touchMove', 200, box.y + 60 + k * 8); await sleep(16); } await sleep(60); await touch('touchEnd');
			await page.keyboard.press('Control+Shift+N'); // within the 200 ms of the slide-out
			await sleep(600);
			check(`phone: a sheet opened during a swipe's slide-out stays open`, await isOpen() && (await page.locator('#sheet .thoughtsheet').count()) === 1);
			if (await isOpen()) { await key('Escape'); await closed(); }
		}
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 4).join(' | '));
		await context2.close();
	}));
} finally { await browser.close(); }
summary();
