// Stubbed-page check of the one-time gesture hints (js/hints.js; Ben 2026-12-02, design review P4-2): no server. node test/hints-stub.mjs
// Phone only: the pull-to-search pill when the sidebar first opens, the swipe-left pill in a chat that touched a file, the hold-a-message pill
// after the 3rd send, the hold-send-arrow pill after the 6th; each once, one at a time, not with a sheet or the keyboard up, gone when tapped
// or when the gesture is done; "Show gesture hints again" in App Settings brings them back; a desktop never shows them.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-bbbbbbbbbbbb', CWD = '/tmp/hstub', now = Date.now();
const status = (state) => ({ id: A, cwd: CWD, epoch: 'ep1', awake: true, state, bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Hint chat', account: 'personal' });
const row = { id: A, cwd: CWD, account: 'personal', project: 'hstub', title: 'Hint chat', firstPrompt: 'hi', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const HELLO = (state) => ({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(state), partial: null, project: 'hstub', models: [] });
const EVENTS = (state) => [HELLO(state), { t: 'user', uuid: 'u1', text: 'read it' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: `${CWD}/a.txt` } }] }, { t: 'assistant', uuid: 'a2', blocks: [{ type: 'text', text: 'Done.' }] }, { t: 'caughtup' }];

const browser = await launch();
try {
	for (const kind of ['phone', 'desktop']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		let state = 'idle';
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row] }, [`/api/sessions/${A}`]: { status: status(state) }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, [`/api/sessions/${A}/seen`]: {},
				[`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 }, 'GET /api/prefs': {}, 'GET /api/usage': { rows: [] }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] },
				'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null }, '/api/accounts': { accounts: ['personal'], default: 'personal' },
				'POST /api/previews': () => ({ previews: {} }), 'GET /api/claude-login': { accounts: [{ account: 'personal', loggedIn: true, email: 'a@example.com', plan: 'max' }] }, 'GET /api/spares': { on: true, spares: [], limits: {} },
				'GET /api/shared-prompt': { text: 'hello', max: 20000, editable: true, path: '/x', profiles: [] }, 'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [], kinds: [{ id: 'chat', name: 'Normal chats', desc: 'x', segments: [], lead: 'Hi' }] }, 'GET /api/tools': { editable: true, running: { personal: 0 }, accounts: [{ name: 'personal', settingsFile: '/x/settings.json', servers: [], plugins: [], connectors: [] }] }, 'GET /api/voice/state': { voice: 'af_heart', voices: ['af_heart'], speed: 1, engines: true },
				'GET /api/share': { enabled: false, links: [] }, 'GET /api/push/state': { devices: [] }, 'GET /api/restart': { pending: false },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: EVENTS('idle') },
		});
		page.on('pageerror', (e) => process.env.DBG && console.log(e.stack.split('\n').slice(0,4).join(' / ')));
		const pill = () => page.evaluate(() => { const p = document.querySelector('.hint-pill'); return p ? { cls: p.className, text: p.textContent, n: document.querySelectorAll('.hint-pill').length } : null; });
		const seen = () => page.evaluate(() => JSON.parse(localStorage.getItem('hints-seen') || '[]'));
		const appears = (name, ms = 9000) => waitFor(async () => (await pill())?.cls.includes('h-' + name), ms).then(() => true, () => false);
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
		await page.goto(stub.url('#/'));
		await page.waitForSelector('#sessions .srow'); await sleep(300);
		if (kind === 'desktop') {
			await sleep(5500);
			check('desktop: no hint pill, nothing stored', !(await pill()) && (await seen()).length === 0, JSON.stringify(await pill()));
			await page.context().close(); continue;
		}
		// 1 the sidebar: pull to search
		check('phone: the sidebar opening shows the pull-to-search pill', await appears('brody'), JSON.stringify(await pill()));
		const p1 = await pill();
		check('phone: it is short and marked seen at once', p1 && p1.text.split(/\s+/).length <= 8 && (await seen()).includes('brody'), JSON.stringify([p1, await seen()]));
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-brody.png` });
		await page.locator('.hint-pill').tap(); await sleep(200);
		check('phone: a tap on the pill dismisses it', !(await pill()));
		// 2 a chat that touched a file: swipe left
		await page.evaluate((id) => { location.hash = '#/s/' + id; }, A);
		await page.waitForSelector('#log .user'); await sleep(300);
		await page.evaluate(() => document.getElementById('app').classList.remove('drawer-open'));
		check('phone: a chat with files shows the swipe-left pill (never two at once)', (await appears('files')) && (await pill()).n === 1, JSON.stringify(await pill()));
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-files.png` });
		await page.evaluate(() => document.getElementById('files').click()); await sleep(400); // the gesture done another way: the files pane opens
		check('phone: opening the files pane takes the pill away', !(await pill()));
		await page.evaluate(() => document.getElementById('files').click()); await sleep(300);
		// 3 rewind after the 3rd send, not before
		await page.evaluate(() => localStorage.setItem('hints-sends', '2'));
		await sleep(5500);
		check('phone: not before the 3rd send', !(await pill()));
		await page.evaluate(() => localStorage.setItem('hints-sends', '3'));
		// not with the keyboard up or a sheet open
		await page.evaluate(() => document.documentElement.classList.add('kb')); await sleep(5500);
		check('phone: not while the keyboard is up', !(await pill()));
		await page.evaluate(() => document.documentElement.classList.remove('kb'));
		check('phone: the 3rd send brings the hold-a-message pill', await appears('rewind'), JSON.stringify(await pill()));
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-rewind.png` });
		await page.evaluate(() => { document.getElementById('sheet').hidden = false; }); await sleep(200);
		check('phone: a sheet opening takes it away', !(await pill()));
		await page.evaluate(() => { document.getElementById('sheet').hidden = true; });
		// 4 stash: after the 6th send, with text in the box
		await page.evaluate(() => localStorage.setItem('hints-sends', '6'));
		await sleep(5500);
		check('phone: nothing to stash, no stash pill', !(await pill()));
		await page.fill('#input', 'a draft'); await page.evaluate(() => document.getElementById('input').dispatchEvent(new Event('input', { bubbles: true })));
		check('phone: with text in the box the hold-send-arrow pill shows', await appears('stash'), JSON.stringify(await pill()));
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-stash.png` });
		check('phone: all four seen, each once', JSON.stringify((await seen()).sort()) === JSON.stringify(['brody', 'files', 'rewind', 'stash']), JSON.stringify(await seen()));
		await page.locator('.hint-pill').tap(); await sleep(200);
		// 5 settings: show them again
		await page.locator('#menu').tap(); await sleep(400); await page.locator('#open-settings').tap(); await sleep(600);
		if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-settings.png` });
		await page.locator('#app-settings .sgroup > summary', { hasText: 'This device' }).tap(); await sleep(300); // the group starts folded
		await page.getByRole('button', { name: 'Show gesture hints again' }).tap(); await sleep(300);
		check('phone: "Show gesture hints again" clears what was seen', (await seen()).length === 0 && (await page.evaluate(() => localStorage.getItem('hints-sends'))) === null);
		// 6 reduced motion
		check('phone: reduced motion turns the pill animation off', await page.evaluate(() => [...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.conditionText?.includes('prefers-reduced-motion') && [...r.cssRules].some((x) => x.selectorText === '.hint-pill' && x.style.animationName === 'none')); } catch { return false; } })));
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.join('; '));
		await page.context().close();
	}
} finally { await browser.close(); }
summary();
