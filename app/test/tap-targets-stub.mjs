// Tap targets on a phone (dr-controls, P2-6): at 390x844 with touch, every visible button outside the sidebar has a hit box of at least
// 44x44: real size, or an invisible ::after that makes up the rest (probed with elementFromPoint at the edges of the 44 px square round
// its centre). Icon buttons that sit in rows (ICON_ROW) only need 44 px of height and at least 32 px of width: Ben 2026-12-02, "icon buttons on
// mobile are all too spaced out", so they keep their desktop widths and rows of icons stay tight. Walks the chat, the chat sheet, App Settings, the board, the files pane and the find bar. No server: node test/tap-targets-stub.mjs
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';
const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now();
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Smoke chat', since: null, activity: null, account: 'personal' };
const row = (id, title, last, extra = {}) => ({ id, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: 'the last thing said in this chat', ...extra });
const sessions = [row(A, 'Smoke chat', now, { state: 'idle', pinned: true }), row('11111111-2222-4333-8444-bbbbbbbbbbbb', 'Another chat', now - 3600e3, { unread: true }), row('11111111-2222-4333-8444-cccccccccccc', 'Waiting one', now - 7200e3, { state: 'requires_action', asks: [{}] }), row('11111111-2222-4333-8444-dddddddddddd', 'Work chat', now - 9e6, { account: 'work', state: 'running' })];
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [{ value: 'default', name: 'Default' }, { value: 'opus', name: 'Opus' }] };
const LOREM = 'Lorem ipsum dolor sit amet, `inline code` consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.';
const tu = (id, name, input) => ({ t: 'assistant', uuid: 'tu-' + id, blocks: [{ type: 'tool_use', id, name, input }] });
const evs = [HELLO,
 { t: 'user', uuid: 'u1', ts: now - 9e5, text: 'Please run the tests and fix any failure' },
 { t: 'assistant', uuid: 'a1', ts: now - 8e5, blocks: [{ type: 'thinking', text: 'hmm' }, { type: 'text', text: '## Plan\n\n' + LOREM + '\n\n- one\n- two\n\n```js\nconst x = 1; // code\n```' }] },
 tu('t1', 'Bash', { command: 'npm test', description: 'Run the tests' }), { t: 'tool_result', id: 't1', text: 'ok 12 tests' },
 tu('t2', 'Read', { file_path: '/tmp/smoke/a.mjs' }), { t: 'tool_result', id: 't2', text: 'boom', isError: true },
 tu('t3', 'Edit', { file_path: '/tmp/smoke/a.mjs', old_string: 'a', new_string: 'b' }), { t: 'tool_result', id: 't3', text: 'done' },
 { t: 'assistant', uuid: 'a2', ts: now - 7e5, blocks: [{ type: 'text', text: LOREM }] }, { t: 'result', ts: now - 6e5 },
 { t: 'caughtup' },
 { t: 'question', reqId: 'q1', questions: [{ question: 'Which database?', header: 'Database', options: [{ label: 'Postgres', description: 'big' }, { label: 'SQLite', description: 'small' }], multiSelect: false }] },
];
const card = (id, col, extra = {}) => ({ id, col, title: `card ${id}`, text: `card ${id}`, state: col === 'inbox' ? 'note' : 'x', source: 'thought', account: 'personal', updated: now - Number(id.slice(1)) * 1000, ...extra });
const BOARD = { now, mode: 'ask', accounts: ['personal'], cards: [card('i1', 'inbox'), card('i2', 'inbox'), card('n1', 'need', { ask: { type: 'ok', q: 'Go?', opts: ['Go ahead', 'Not now'] } }), card('r1', 'review', { session: A, result: 'Finished.' })] };
const api = {
  'GET /api/sessions': { sessions }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 },
  [`/api/sessions/${A}/refs`]: { files: [{ path: '/tmp/smoke/a.mjs', at: now }], links: [], media: [], older: 0 },
  '/api/accounts': { accounts: ['personal', 'work'], default: 'personal' }, 'GET /api/prefs': {}, 'GET /api/board': BOARD, 'GET /api/jobs': { jobs: [], week: {} },
  'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }] }, 'GET /api/spares': { on: true, spares: [], limits: {} },
  'GET /api/usage': { rows: [{ label: 'Current week (all models)', percent: 42, resetsAt: now + 3 * 864e5 }] },
  'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/x', profiles: [], linked: true }, 'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [], kinds: [] },
  'GET /api/tools': { editable: true, running: {}, accounts: [] }, 'GET /api/voice/state': { voice: 'af_heart', voices: ['af_heart'], speed: 1, engines: true }, 'GET /api/share': { enabled: false, links: [] },
  'GET /api/push/state': { devices: [] }, 'GET /api/restart': { pending: false }, 'GET /api/host': { cpu: 12, ram: { percent: 30, used: 2 ** 31, total: 2 ** 33 }, gpu: null },
  '/api/file': (r) => ({ kind: 'text', text: 'hello', path: '/tmp/smoke/a.mjs', size: 5 }), 'POST /api/files/check': { states: {} },
};
// Controls allowed to stay under 44 px, each with its reason (keep this list short).
const EXCEPT = [
	['.meetpill, .deskpill', 'header pills (shown only while a meeting or desktop runs) are 32 px labelled chips; the title row has no room'],
];
// Icon buttons in rows: 44 px tall, their own width (>= 32 px) wide (see the header comment).
const ICON_ROW = '.icon, .btn-icon, .vbtn.vicon, .sheet-close, .nbar .nend, .findbar .icon, .box .convo-btn, .box #attach, .qitem button, .wrow .wx, .nclose, .fhide, .fpin, .fcopy';
const probe = ([EXC, ICON]) => {
	const out = [];
	for (const b of document.querySelectorAll('button, [role="button"], a.btn, summary')) {
		if (b.closest('#drawer') || b.closest('[hidden]') || b.closest('[inert]')) continue;
		const r = b.getBoundingClientRect(), cs = getComputedStyle(b);
		if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
		if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
		if (EXC.some((s) => b.matches(s))) continue;
		const row = b.matches(ICON);
		if (row && r.width < 32) { out.push(`${b.id ? '#' + b.id : b.tagName.toLowerCase() + '.' + [...b.classList].join('.')} ${Math.round(r.width)} px wide (icon buttons keep at least 32)`); continue; }
		const cx = r.left + r.width / 2, cy = r.top + r.height / 2, hw = (row ? r.width : Math.max(r.width, 44)) / 2 - 2, hh = Math.max(r.height, 44) / 2 - 2;
		const mid = document.elementFromPoint(Math.round(cx), Math.round(cy)); if (!mid || !(mid === b || b.contains(mid))) continue; // covered by something else (a sheet, a scrim)
		const bad = [];
		for (const [dx, dy, n] of [[-hw, 0, 'left'], [hw, 0, 'right'], [0, -hh, 'top'], [0, hh, 'bottom']]) {
			const x = Math.round(cx + dx), y = Math.round(cy + dy);
			if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue; // off the screen: the edge cannot be probed
			const e = document.elementFromPoint(x, y);
			if (!e || !(e === b || b.contains(e))) bad.push(n);
		}
		if (bad.length) out.push(`${b.id ? '#' + b.id : b.tagName.toLowerCase() + '.' + [...b.classList].join('.')} ${Math.round(r.width)}x${Math.round(r.height)} misses ${bad.join('/')}`);
	}
	return out;
};
const browser = await launch();
try {
	const context = await ctx(browser, 'phone', { serviceWorkers: 'block', reducedMotion: 'reduce' });
	const page = await context.newPage();
	const stub = await installStub(page, { api, streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: evs } });
	const scan = async (name) => { await sleep(500); const bad = await page.evaluate(probe, [EXCEPT.map((e) => e[0]), ICON_ROW]); check(`${name}: every button has a 44 px hit box`, bad.length === 0, bad.join('; ')); };
	check('the emulated phone is a coarse pointer', await (async () => { await page.goto(`http://build.test/#/`); return page.evaluate(() => matchMedia('(pointer: coarse)').matches); })());
	await page.goto(`http://build.test/#/s/${A}`); await sleep(1500);
	await scan('chat');
	await page.evaluate(() => { const f = document.getElementById('findbar'); f.hidden = false; }); await scan('find bar'); await page.evaluate(() => { document.getElementById('findbar').hidden = true; });
	await page.locator('#titlebox').click(); await sleep(300); await scan('chat sheet'); await page.keyboard.press('Escape'); await sleep(300);
	await page.locator('#menu').click(); await sleep(300); await page.locator('#open-settings').click(); await sleep(600);
	await page.evaluate(() => document.querySelectorAll('#app-settings details').forEach((d) => { d.open = true; })); await scan('App Settings'); await page.keyboard.press('Escape'); await sleep(300);
	await page.goto(`http://build.test/#/board`); await sleep(1000); await scan('board');
	await page.goto(`http://build.test/#/s/${A}`); await sleep(1000);
	await page.evaluate(() => document.getElementById('files')?.click()); await sleep(800); await scan('files pane');
	console.log('exceptions: ' + EXCEPT.map((e) => `${e[0]} (${e[1]})`).join('; '));
} finally { await browser.close(); }
summary();
