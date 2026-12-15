// Stubbed-page check that the file viewer follows each chat (2026-11-30), no server: node test/viewer-follow-stub.mjs
// Three chats: A links a.mjs, B links b.md, C links nothing. Desktop: A's file stays with A (and its scroll), B starts with no
// viewer, B's own file comes back with B, a closed viewer stays closed, the files pane is per chat too (no carry-over; old carried
// records dropped), a Following row keeps the pane for the chat it opens (desktop) or closes it (phone), a reload brings the open chat's viewer back, ⌃← (view history) back to a chat shows its viewer. Phone: A split, B full screen,
// each comes back as it was.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const ids = { A: 'aaaaaaaa-2222-4333-8444-000000000001', B: 'bbbbbbbb-2222-4333-8444-000000000002', C: 'cccccccc-2222-4333-8444-000000000003' };
const CWD = '/tmp/vfollow';
const now = Date.now();
const SRC = Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join('\n') + '\n';
const FILES = { [`${CWD}/a.mjs`]: { kind: 'text', lang: 'javascript', text: SRC }, [`${CWD}/b.md`]: { kind: 'markdown', lang: 'markdown', text: '# Bee\n\nthe b plan\n' } };
const REPLY = { A: 'Code: [a.mjs](a.mjs).', B: 'Plan: [b.md](b.md).', C: 'Nothing to see.' };
const status = (k) => ({ id: ids[k], cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: `Chat ${k}`, account: 'personal', pins: [], hides: [], follows: k === 'B' ? [{ id: 'f1', on: true, ended: false, target: ids.C, tool: 'manual', at: now }] : [] });
const row = (k, i) => ({ id: ids[k], cwd: CWD, account: 'personal', project: 'vfollow', title: `Chat ${k}`, firstPrompt: k, last: now - i * 1000, createdAt: now - i * 1000, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const api = {
	'GET /api/sessions': { sessions: ['A', 'B', 'C'].map(row) },
	'/api/file': (r) => {
		const p = new URL(r.url, 'http://x').searchParams.get('path') || '';
		if (p === CWD) return { path: CWD, name: 'vfollow', kind: 'dir', entries: [{ name: 'a.mjs', dir: false, size: 4 }] };
		const abs = p.startsWith('/') ? p : `${CWD}/${p}`, f = FILES[abs];
		if (!f) return { status: 404, body: { error: 'not found' } };
		return { path: abs, name: abs.split('/').pop(), size: f.text.length, kind: f.kind, lang: f.lang, text: f.text, line: 0, end: 0, mtime: 1 };
	},
	'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
	'GET /api/prefs': {}, 'GET /api/usage': { rows: [] },
	'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
	'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
};
const streams = { '/api/feed': [{ t: 'version', version: 'test' }] };
for (const k of ['A', 'B', 'C']) {
	api[`/api/sessions/${ids[k]}`] = { status: status(k) };
	api[`/api/sessions/${ids[k]}/older`] = { events: [], older: 0 };
	api[`/api/sessions/${ids[k]}/refs`] = { files: [], links: [], media: [], older: 0 };
	streams[`/api/sessions/${ids[k]}/events`] = [{ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status: status(k), partial: null, project: 'vfollow', models: [] }, { t: 'user', uuid: `u${k}`, text: `hi ${k}` }, { t: 'assistant', uuid: `a${k}`, blocks: [{ type: 'text', text: REPLY[k] }] }, { t: 'caughtup' }];
}

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const c = await ctx(browser, kind, { serviceWorkers: 'block' });
		const page = await c.newPage();
		await page.addInitScript(([a, c]) => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('viewer-chats', JSON.stringify({ [c]: { p: '@files', split: false, top: 0, at: 1 } })); } }, [ids.A, ids.C]);
		const stub = await installStub(page, { api, streams });
		const open = () => page.locator('#viewer:not([hidden])').count().then((n) => n > 0);
		const shows = async () => (await open()) ? (await page.locator('#viewer .vfiles').count() ? 'files' : (await page.locator('#viewer .vsrc').count()) ? 'a.mjs' : (await page.locator('#viewer h1').count()) ? 'b.md' : 'other') : 'closed';
		const goChat = async (k) => { await page.evaluate((id) => { location.hash = `#/s/${id}`; }, ids[k]); await waitFor(() => page.locator('#log .prose').innerText().then((t) => t.includes(REPLY[k].slice(0, 5))).catch(() => false), { timeout: 5000 }); await sleep(350); };
		const tap = async (sel) => { if (kind === 'phone' && await open() && !(await page.locator('#app.vsplit').count())) throw new Error('the viewer covers the chat'); await page.locator(sel).click(); };
		await page.goto(stub.url(`#/s/${ids.A}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n > 0));
		await tap('#log .prose a[data-fp="a.mjs"]');
		await waitFor(() => page.locator('#viewer .vsrc').count().then((n) => n > 0));
		if (kind === 'phone') { await page.locator('#viewer .vsplitbtn').click(); await sleep(350); }
		await page.locator('#viewer .view-body').evaluate((el) => { el.scrollTop = 600; }); await sleep(50);

		check(`${kind}: old records of a carried files pane are dropped`, await page.evaluate((c) => localStorage.getItem('viewer-chats') === null && !(JSON.parse(localStorage.getItem('viewer-chats2') || '{}')[c]), ids.C));
		await goChat('B');
		check(`${kind}: a chat that had no viewer opens without one`, (await shows()) === 'closed');
		await tap('#log .prose a[data-fp="b.md"]');
		await waitFor(() => page.locator('#viewer h1').count().then((n) => n > 0));
		if (kind === 'phone') { await page.locator('#viewer .vsfull').click(); await sleep(100); } // B in full screen

		await goChat('A');
		check(`${kind}: back to A shows A's file`, Boolean(await waitFor(() => shows().then((s) => s === 'a.mjs'))), await shows());
		const top = await page.locator('#viewer .view-body').evaluate((el) => el.scrollTop);
		check(`${kind}: at the same scroll`, Math.abs(top - 600) < 30, String(top));
		if (kind === 'phone') check('phone: A comes back split', (await page.locator('#app.vsplit').count()) === 1 && (await page.locator('#viewer').boundingBox()).height < 844 * 0.6);

		await goChat('B');
		check(`${kind}: back to B shows B's file`, Boolean(await waitFor(() => shows().then((s) => s === 'b.md'))), await shows());
		if (kind === 'phone') check('phone: B comes back full screen', (await page.locator('#app.vsplit').count()) === 0 && (await page.locator('#viewer').boundingBox()).height > 834);
		await page.keyboard.press('Escape'); await waitFor(() => open().then((o) => !o));
		await goChat('A'); await waitFor(() => shows().then((s) => s === 'a.mjs'));
		await goChat('B');
		check(`${kind}: a viewer closed in B stays closed when B comes back`, (await shows()) === 'closed');

		// the files pane is per chat too: it does not carry over (it spread to every chat visited: Ben, 12-01)
		await page.evaluate(() => document.getElementById('files').click());
		await waitFor(() => page.locator('#viewer .vfiles').count().then((n) => n > 0));
		await goChat('C');
		check(`${kind}: the files pane does not open in a chat that had no viewer`, (await shows()) === 'closed');
		await goChat('A');
		check(`${kind}: A still gets its file`, Boolean(await waitFor(() => shows().then((s) => s === 'a.mjs'))), await shows());
		await goChat('C');
		check(`${kind}: C is still without a viewer after A`, (await shows()) === 'closed');
		await goChat('B');
		check(`${kind}: B gets its own files pane back`, Boolean(await waitFor(() => shows().then((s) => s === 'files'))), await shows());
		// a Following row in B's pane opens C: the pane stays for C on a wide screen, closes on a phone
		await waitFor(() => page.locator('#viewer .ffollow').count().then((n) => n > 0), { timeout: 3000 });
		const besides = kind === 'desktop' || (await page.locator('#app.vsplit').count()) === 1; // the chat beside the pane: a wide screen or a split shade
		await page.locator('#viewer .ffollow').first().click();
		await waitFor(() => page.locator('#log .prose').innerText().then((t) => t.includes('Nothing')).catch(() => false), { timeout: 5000 }); await sleep(400);
		check(`${kind}: a Following row ${besides ? 'keeps the pane (chat beside it)' : 'closes the pane'} for the chat it opens`, (await shows()) === (besides ? 'files' : 'closed'), await shows());
		// a chat's own viewer wins over the row's pane: C's own record (its pane, now) shows; give C a file of its own first
		await goChat('A'); await waitFor(() => shows().then((x) => x === 'a.mjs'));
		await page.evaluate((c) => { const m = JSON.parse(localStorage.getItem('viewer-chats2')); m[c] = { p: '/tmp/vfollow/b.md', split: false, top: 0, at: Date.now() }; localStorage.setItem('viewer-chats2', JSON.stringify(m)); }, ids.C); // (while on A: leaving C would record C again)
		await goChat('B'); await waitFor(() => shows().then((x) => x === 'files'));
		await page.locator('#viewer .ffollow').first().click();
		check(`${kind}: a Following row to a chat with its own viewer shows that viewer`, Boolean(await waitFor(() => shows().then((x) => x === 'b.md'), { timeout: 3000 })), await shows());
		await goChat('A'); await waitFor(() => shows().then((s) => s === 'a.mjs'));

		// the board and back: the viewer is back with its chat
		await page.evaluate(() => { location.hash = '#/board'; }); await sleep(300);
		await goChat('A');
		check(`${kind}: the board and back keeps A's viewer`, (await shows()) === 'a.mjs');
		// a quick pass through A while its file is still loading does not erase A's scroll
		await page.locator('#viewer .view-body').evaluate((el) => { el.scrollTop = 900; }); await sleep(50);
		await goChat('C'); await goChat('B'); await sleep(200);
		let slow = true;
		await page.route((u) => u.pathname === '/api/file' && (u.searchParams.get('path') || '').endsWith('a.mjs'), async (route) => { if (slow) await sleep(900); await route.fallback(); });
		await page.evaluate((id) => { location.hash = `#/s/${id}`; }, ids.A); await sleep(150);
		await goChat('C');
		slow = false; await sleep(1000);
		await goChat('A'); await waitFor(() => shows().then((s) => s === 'a.mjs'));
		const top2 = await page.locator('#viewer .view-body').evaluate((el) => el.scrollTop);
		check(`${kind}: a quick pass through A while it loaded kept A's scroll`, Math.abs(top2 - 900) < 30, String(top2));

		// a reload keeps the open chat's viewer
		await page.reload();
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n > 0));
		check(`${kind}: a reload brings A's viewer back`, Boolean(await waitFor(() => shows().then((s) => s === 'a.mjs'))), await shows());

		if (kind === 'desktop') { // view history: ⌃← (not a Mac) steps back to the chat before, and its viewer comes with it
			await goChat('C'); await sleep(200);
			await page.locator('#input').focus(); await page.locator('#input').fill('');
			await page.keyboard.press('Control+ArrowLeft');
			check('desktop: ⌃← back to A shows its viewer (a step to a chat does not close it)', Boolean(await waitFor(() => shows().then((s) => s === 'a.mjs'), { timeout: 3000 })), await shows());
			await page.evaluate(() => { location.hash = '#/board'; }); await sleep(300); await page.locator('body').click({ position: { x: 600, y: 5 } }).catch(() => {});
			await page.keyboard.press('Control+ArrowLeft'); await sleep(400);
			check('desktop: ⌃← from the board back to A: its viewer is still there', (await shows()) === 'a.mjs', await shows());
		}
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await c.close();
	}
} finally { await browser.close(); }
summary();
