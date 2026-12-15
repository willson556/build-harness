// Stubbed-page check, no server: node test/thought-fly-stub.mjs
// (Ben's task board, 2026-12-03: "Make a satisfying animation every time a quick thought is fired off ... under about 600 ms, don't
// block the next quick thought, and respect Reduce Motion (a simple fade instead). Works on desktop and phone.")
// The Quick thought sheet closes the moment it is sent, before the server answers; js/thought-fly.js draws the send-off on a layer
// that takes no clicks: the text glides to the ☰ button (phone) or the Concierge row (desktop sidebar), which rings; all of it ends
// within ~650 ms and the layer goes. The next thought opens and types at once. Reduce Motion: fades only. A failed send reopens
// the sheet with the text.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const now = Date.now();
const CON = { id: 'c0ncierge-0000-4000-8000-000000000001', cwd: '/tmp/con', account: 'personal', project: null, title: 'Concierge', concierge: true, firstPrompt: 'a', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: true };
const CH = { id: 'c4a70000-0000-4000-8000-000000000002', cwd: '/tmp/chat', account: 'personal', project: 'chat', title: 'A chat', firstPrompt: 'a', last: now - 1000, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false };
const status = { id: CH.id, cwd: CH.cwd, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: CH.title, account: 'personal' };
const browser = await launch();
let errors = [];
async function setup(kind, extra = {}) {
	const c = await ctx(browser, kind, { serviceWorkers: 'block', ...extra });
	const page = await c.newPage();
	const st = { delay: 0, fail: false };
	const stub = await installStub(page, {
		api: {
			'GET /api/sessions': { sessions: [CON, CH] }, 'GET /api/meetings': { meetings: [] },
			[`/api/sessions/${CH.id}`]: { status }, [`/api/sessions/${CH.id}/older`]: { events: [], older: 0 }, [`/api/sessions/${CH.id}/refs`]: { files: [], links: [], media: [], older: 0 },
			'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, 'GET /api/share': { enabled: false, links: [] },
			'/api/accounts': { accounts: ['personal'], default: 'personal' },
			'GET /api/prefs': { drafts: {} }, 'PUT /api/prefs': { at: now + 1000 },
			'POST /api/concierge/thought': async (req) => { const slow = /\[slow\]/.test(req.body || ''); await sleep(slow ? 600 : st.delay); return st.fail || /\[fail\]/.test(req.body || '') ? { status: 503, body: { error: 'concierge down' } } : { to: 'concierge', session: CON.id, queued: false }; },
			'GET /api/usage': { rows: [] }, 'GET /api/host': { cpu: 1, ram: { percent: 1, used: 1, total: 2 }, gpu: null },
		},
		streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${CH.id}/events`]: [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'chat', models: [] }, { t: 'user', uuid: 'u1', text: 'hi' }] },
	});
	await page.goto(stub.url(kind === 'phone' ? `#/s/${CH.id}` : '#/')); await page.waitForSelector('#input'); await sleep(800);
	return { page, stub, st, close: () => c.close() };
}
const openThought = async (page) => { await page.keyboard.press('Control+Shift+N'); await page.waitForSelector('#sheet:not([hidden]) textarea.thought', { timeout: 5000 }); await sleep(350); }; // ⌃⇧N: from anywhere, over a sheet too
// what the layer is doing right now: the ghost's text, the ring's box, every animation's end, any transform keyframes
const layer = (page) => page.evaluate(() => {
	const L = document.querySelector('.tfly'); if (!L) return null;
	const anims = L.getAnimations({ subtree: true });
	const ring = [...L.querySelectorAll('div')].find((d) => d.style.border.startsWith('2px')), r = ring?.getBoundingClientRect();
	return {
		pe: getComputedStyle(L).pointerEvents, text: L.textContent,
		ring: r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null,
		end: Math.max(0, ...anims.map((a) => { const t = a.effect.getTiming(); return (t.delay || 0) + t.duration; })),
		moves: anims.some((a) => a.effect.getKeyframes().some((k) => k.transform && k.transform !== 'none')),
		n: anims.length,
	};
});
const mid = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, sel);
const near = (a, b, px = 6) => a && b && Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px;
try {
	// phone: to the ☰ button
	{
		const { page, stub, st, close } = await setup('phone');
		check('phone: a chat is open, the list closed', await page.evaluate(() => !document.getElementById('app').classList.contains('drawer-open')));
		await openThought(page);
		await sleep(400); // the module loads when the sheet opens
		st.delay = 700; // the server is slow: the sheet must not wait for it
		await page.fill('#sheet textarea.thought', 'fly me to the menu');
		await page.keyboard.press('Enter');
		const L = await layer(page);
		check('phone: the sheet closes at once, before the server answers', await page.evaluate(() => document.getElementById('sheet').hidden));
		check('phone: a send-off layer carries the text', L && L.text.includes('fly me to the menu'), JSON.stringify(L));
		check('phone: the layer takes no clicks', L?.pe === 'none');
		check('phone: it moves (Reduce Motion off)', L?.moves === true);
		check('phone: it all ends within 650 ms', L && L.end > 300 && L.end <= 650, `end ${L?.end} ms`);
		check('phone: the ring lands on the ☰ button', near(L?.ring, await mid(page, '#menu')), JSON.stringify([L?.ring, await mid(page, '#menu')]));
		// the next thought straight away, while the first is still flying and unanswered
		await openThought(page).catch(() => {});
		const typed = await page.evaluate(() => { const t = document.querySelector('#sheet:not([hidden]) textarea.thought'); return Boolean(t) && document.activeElement === t; });
		check('phone: the next Quick thought opens and has focus at once', typed);
		await page.keyboard.type('second');
		check('phone: and takes typing', (await page.inputValue('#sheet textarea.thought')) === 'second');
		check('phone: the layer is gone after its run', await waitFor(() => page.evaluate(() => !document.querySelector('.tfly')), { timeout: 2000 }));
		await sleep(800);
		const sent = stub.calls.filter((x) => x.method === 'POST' && x.path === '/api/concierge/thought');
		check('phone: the first thought was posted', sent.length === 1 && JSON.parse(sent[0].body).text === 'fly me to the menu');
		// a failed send gives the text back
		await page.keyboard.press('Escape'); await sleep(400);
		st.delay = 100; st.fail = true;
		await openThought(page);
		await page.fill('#sheet textarea.thought', 'do not lose me');
		await page.keyboard.press('Enter');
		check('phone: a failed send reopens the sheet with the text', await waitFor(() => page.evaluate(() => !document.getElementById('sheet').hidden && document.querySelector('#sheet textarea.thought')?.value === 'do not lose me'), { timeout: 3000 }));
		check('phone: and says why', await page.evaluate(() => /concierge down/.test(document.getElementById('toast').textContent)));
		// a failure that comes while he types somewhere else: no sheet over his typing; the next Quick thought opens with it
		await page.keyboard.press('Escape'); await sleep(400);
		await openThought(page);
		check('phone: an empty Quick thought opens with the unsent thought', (await page.inputValue('#sheet textarea.thought')) === 'do not lose me');
		st.delay = 500;
		await page.keyboard.press('Enter'); await sleep(50);
		await page.click('#input'); await page.keyboard.type('chat words');
		await sleep(800);
		check('phone: a late failure while typing elsewhere does not open the sheet', await page.evaluate(() => document.getElementById('sheet').hidden));
		check('phone: his typing stays where it was', (await page.inputValue('#input')) === 'chat words');
		check('phone: the toast says where the thought went', await page.evaluate(() => /next Quick thought/.test(document.getElementById('toast').textContent)));
		await page.fill('#input', '');
		st.fail = false; st.delay = 0;
		await openThought(page);
		check('phone: and it does', (await page.inputValue('#sheet textarea.thought')) === 'do not lose me');
		await page.keyboard.press('Enter'); await sleep(700);
		await openThought(page);
		check('phone: once sent, the next one opens empty', (await page.inputValue('#sheet textarea.thought')) === '');
		// a slow failing thought, then a quick good one: the good one's success must not wipe the failed one
		await page.fill('#sheet textarea.thought', 'A [slow] [fail]'); await page.keyboard.press('Enter'); await sleep(60);
		await openThought(page); await page.fill('#sheet textarea.thought', 'B fine'); await page.keyboard.press('Enter');
		await sleep(900); await page.keyboard.press('Escape').catch(() => {}); await sleep(300);
		await page.evaluate(() => document.activeElement?.blur?.());
		await openThought(page);
		check('phone: another thought sent meanwhile does not wipe a failed one', (await page.inputValue('#sheet textarea.thought')) === 'A [slow] [fail]', await page.inputValue('#sheet textarea.thought'));
		// editing the kept thought and failing again keeps the edit
		await page.fill('#sheet textarea.thought', 'C [fail]'); await page.keyboard.press('Enter');
		check('phone: an edited kept thought that fails again is kept as edited', await waitFor(async () => (await page.inputValue('#sheet:not([hidden]) textarea.thought').catch(() => '')) === 'C [fail]', { timeout: 2000 }));
		// two separate failures: the second joins the first
		await page.fill('#sheet textarea.thought', ''); await page.keyboard.press('Escape'); await sleep(400); // (clearing lets C go)
		await openThought(page); await page.fill('#sheet textarea.thought', 'D [slow] [fail]'); await page.keyboard.press('Enter'); await sleep(60);
		await openThought(page); await page.fill('#sheet textarea.thought', 'E [fail]');
		await sleep(700); // D has failed by now (the open sheet kept it from reopening)
		await page.keyboard.press('Enter');
		check('phone: a second failure joins the first', await waitFor(async () => (await page.inputValue('#sheet:not([hidden]) textarea.thought').catch(() => '')) === 'D [slow] [fail]\n\nE [fail]', { timeout: 2000 }), await page.inputValue('#sheet textarea.thought').catch(() => '?'));
		// clearing the prefilled box lets it go
		await page.fill('#sheet textarea.thought', ''); await page.keyboard.press('Escape'); await sleep(400);
		await openThought(page);
		check('phone: clearing it lets it go', (await page.inputValue('#sheet textarea.thought')) === '');
		// with the list open (the phone's home), it goes to the Concierge row instead
		await page.keyboard.press('Escape'); await sleep(400);
		await page.evaluate(() => { if (!document.getElementById('app').classList.contains('drawer-open')) document.getElementById('menu').click(); }); await sleep(450);
		await openThought(page);
		await page.fill('#sheet textarea.thought', 'list open');
		await page.keyboard.press('Enter');
		const L2 = await layer(page), row = await mid(page, `#sessions .srow[data-id="${CON.id}"]`);
		check('phone, list open: the ring lands on the Concierge row', near(L2?.ring, row), JSON.stringify([L2?.ring, row]));
		errors.push(...stub.errors); await close();
	}
	// desktop: to the Concierge row in the sidebar
	{
		const { page, stub, close } = await setup('desktop');
		await openThought(page); await sleep(300);
		await page.fill('#sheet textarea.thought', 'to the concierge row');
		await page.keyboard.press('Enter');
		const L = await layer(page), row = await mid(page, `#sessions .srow[data-id="${CON.id}"]`);
		check('desktop: the ring lands on the Concierge row', near(L?.ring, row), JSON.stringify([L?.ring, row]));
		check('desktop: within 650 ms', L && L.end <= 650, `end ${L?.end} ms`);
		check('desktop: the toast still confirms it', await waitFor(() => page.evaluate(() => /Sent to the concierge/.test(document.getElementById('toast').textContent)), { timeout: 2000 }));
		errors.push(...stub.errors); await close();
	}
	// Reduce Motion: fades only, short
	for (const kind of ['phone', 'desktop']) {
		const { page, stub, close } = await setup(kind, { reducedMotion: 'reduce' });
		await openThought(page); await sleep(300);
		await page.fill('#sheet textarea.thought', 'quietly');
		await page.keyboard.press('Enter');
		const L = await layer(page);
		check(`${kind}, Reduce Motion: a fade, nothing moves`, L && L.n > 0 && L.moves === false, JSON.stringify(L));
		check(`${kind}, Reduce Motion: over within 300 ms`, L && L.end <= 300, `end ${L?.end} ms`);
		errors.push(...stub.errors); await close();
	}
} finally { await browser.close(); }
check('no page errors', errors.length === 0, errors.join(' | '));
summary();
