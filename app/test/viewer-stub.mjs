// Stubbed-page check of the file viewer, files pane and pins, no server: node test/viewer-stub.mjs
// A chat whose reply links a text file, a Markdown file and a picture. Opens the viewer from the links (text, markdown, picture), checks
// the source/rendered switch, back and close, the inline preview rows, the files pane (button and ⌃E: Files section, Links, the folder
// listing), and pins one file from the viewer's header; records every request the three of them send. Written against the single-file
// app.js and kept as the characterisation test while the viewer moves out of it (public/js/viewer.js).
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const CWD = '/tmp/vstub';
const now = Date.now();
const status = { id: A, cwd: CWD, epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Viewer chat', account: 'personal', pins: [], hides: [] };
const row = (id, title, last) => ({ id, cwd: CWD, account: 'personal', project: 'vstub', title, firstPrompt: title, last, createdAt: last, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false });
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'vstub', models: [] };
const REPLY = ['The code is in [thing.mjs](app/thing.mjs), the plan in [plan.md](notes/plan.md) and the shot `shots/a.png`.', '', 'Docs: [the docs](https://example.com/docs).'].join('\n');
const SRC = Array.from({ length: 30 }, (_, i) => `const v${i + 1} = ${i + 1};`).join('\n') + '\n';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const FILES = { [`${CWD}/app/thing.mjs`]: { kind: 'text', lang: 'javascript', text: SRC }, [`${CWD}/notes/plan.md`]: { kind: 'markdown', lang: 'markdown', text: '# The plan\n\nstep one\n\n- a\n- b\n' } };

const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		page.on('dialog', (d) => d.accept());
		let pins = [];
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Viewer chat', now)] },
				[`/api/sessions/${A}`]: (r) => (r.method === 'PATCH' ? (() => { const b = JSON.parse(r.body); if (b.pin) pins = b.pin.on ? [{ kind: b.pin.kind, ref: b.pin.ref, at: Date.now() }] : []; return { status: { ...status, pins } }; })() : { status: { ...status, pins } }),
				[`/api/sessions/${A}/older`]: { events: [], older: 0 },
				[`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
				'/api/file': (r) => {
					const u = new URL(r.url, 'http://x'), p = u.searchParams.get('path') || '';
					const bare = p.replace(/(?::\d+(?:-\d+)?|#L\d+)$/, '');
					if (bare.endsWith('.png')) return { path: `${CWD}/shots/a.png`, name: 'a.png', size: PNG.length, kind: 'image', mtime: 1 };
					if (bare === CWD) return { path: CWD, name: 'vstub', kind: 'dir', entries: [{ name: 'app', dir: true }, { name: 'notes', dir: true }, { name: 'readme.txt', dir: false, size: 4 }] };
					const abs = bare.startsWith('/') ? bare : `${CWD}/${bare}`, f = FILES[abs];
					if (!f) return { status: 404, body: { error: 'not found' } };
					return { path: abs, name: abs.split('/').pop(), size: f.text.length, kind: f.kind, lang: f.lang, text: f.text, line: 0, end: 0, mtime: 1 };
				},
				'POST /api/files/check': (r) => ({ states: Object.fromEntries((JSON.parse(r.body).paths || []).map((p) => [p, { ok: true }])) }),
				'GET /api/prefs': {}, 'GET /api/usage': { rows: [] },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', text: 'where is it' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] },
		});
		await page.route((u) => u.pathname === '/api/file' && u.searchParams.get('raw') === '1', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG })); // the picture bytes (the stub answers JSON only)
		const mark = () => stub.calls.length;
		const reqs = (from) => stub.calls.slice(from).map((c) => `${c.method} ${c.path}${c.query || ''} ${c.method === 'GET' ? '' : (c.body || '')}`.trim());
		const files = (from) => reqs(from).filter((s) => /\/api\/file|\/refs|files\/check|PATCH/.test(s)).map((s) => s.replace(/&session=[\w-]*/, '').replace(/&v=\d+/, ''));
		const viewerOpen = () => page.locator('#viewer:not([hidden])').count().then((n) => n > 0);
		const viewerText = () => page.locator('#viewer').innerText();
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 2));
		await sleep(300);
		const links = await page.$$eval('#log .prose a[data-fp]', (as) => as.map((a) => [a.dataset.fp, a.getAttribute('href').startsWith('/api/file?raw=1') || a.getAttribute('href').includes('/api/file?path=')]));
		check(`${kind}: file links get data-fp and a real /api/file href`, links.length === 2 && links.every(([, ok]) => ok) && links[0][0] === 'app/thing.mjs', JSON.stringify(links));
		check(`${kind}: the code span path is clickable`, (await page.locator('#log .prose code[data-fp]').count()) === 1);
		check(`${kind}: the external link is untouched`, (await page.locator('#log .prose a[href="https://example.com/docs"]:not([data-fp])').count()) === 1);
		check(`${kind}: the picture shows inline`, Boolean(await waitFor(() => page.locator('#log .inl-image img').count().then((n) => n === 1), { timeout: 4000 })));

		// text file
		let m = mark();
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click();
		check(`${kind}: a file link opens the viewer`, Boolean(await waitFor(viewerOpen)));
		await waitFor(() => page.locator('#viewer .vsrc').count().then((n) => n > 0));
		check(`${kind}: the text file is shown with numbered lines`, /const v30 = 30/.test(await viewerText()) && (await page.locator('#viewer .vgut').count()) === 1);
		check(`${kind}: text opening asked the file API once with the session`, JSON.stringify(files(m)) === JSON.stringify(['GET /api/file?path=app%2Fthing.mjs']), JSON.stringify(files(m)));
		check(`${kind}: the header has path, Raw, Download, close`, (await page.locator('#viewer .vpath').count()) === 1 && (await page.locator('#viewer a.vraw[aria-label="Raw file"]').count()) === 1 && (await page.locator('#viewer a.vdl[aria-label="Download"]').count()) === 1 && (await page.locator('#viewer .vclose').count()) === 1);

		// pin from the header
		m = mark();
		await page.locator('#viewer .vpin').click(); await sleep(300);
		check(`${kind}: the header pin sends the pin`, JSON.stringify(files(m)) === JSON.stringify([`PATCH /api/sessions/${A} {"pin":{"kind":"file","ref":"${CWD}/app/thing.mjs","on":true}}`]), JSON.stringify(files(m)));
		check(`${kind}: the pin button shows pinned`, (await page.locator('#viewer .vpin.on, #viewer .vpin[aria-pressed="true"]').count()) >= 1 || /on/.test((await page.locator('#viewer .vpin').getAttribute('class')) || ''));

		// markdown: rendered, source toggle, back
		await page.locator('#viewer .vclose').click(); await waitFor(() => viewerOpen().then((o) => !o));
		check(`${kind}: the close button hides the viewer`, !(await viewerOpen()));
		await page.locator('#log .prose a[data-fp="notes/plan.md"]').click(); await waitFor(viewerOpen);
		await waitFor(() => page.locator('#viewer h1').count().then((n) => n > 0));
		check(`${kind}: Markdown is rendered`, (await page.locator('#viewer h1').innerText()) === 'The plan' && (await page.locator('#viewer li').count()) === 2);
		await page.locator('#viewer .vsrcbtn[aria-label="Show the source"]').click(); await sleep(100);
		check(`${kind}: Source shows the raw text`, /# The plan/.test(await viewerText()));
		await page.keyboard.press('Escape'); await waitFor(() => viewerOpen().then((o) => !o), { timeout: 2000 });
		check(`${kind}: Esc closes the viewer`, !(await viewerOpen()));

		// picture: the inline image opens the viewer with the picture
		await page.locator('#log .inl-image img').click(); await waitFor(viewerOpen);
		await waitFor(() => page.locator('#viewer img, #viewer .zpic').count().then((n) => n > 0));
		check(`${kind}: the picture opens in the viewer`, (await page.locator('#viewer img').count()) >= 1);
		await page.locator('#viewer .vclose').click(); await waitFor(() => viewerOpen().then((o) => !o));

		// the files pane
		m = mark();
		if (kind === 'desktop') { await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {}); await page.keyboard.press('Control+KeyE'); }
		else { await page.locator('#menu').click().catch(() => {}); await page.evaluate(() => document.getElementById('files').click()); }
		check(`${kind}: the files pane opens`, Boolean(await waitFor(() => viewerOpen().then((o) => o && page.locator('#viewer .vfiles').count().then((n) => n > 0)))));
		await waitFor(() => page.locator('#viewer .fdir .vrow').count().then((n) => n > 0), { timeout: 4000 });
		await waitFor(() => files(m).some((x) => /files\/check/.test(x)), { timeout: 3000 });
		const pane = await viewerText();
		check(`${kind}: the pane lists the chat's files, the pin and the folder`, /thing\.mjs/.test(pane) && /plan\.md/.test(pane) && /pinned/i.test(pane) && /readme\.txt/.test(pane), pane.replace(/\s+/g, ' ').slice(0, 300));
		check(`${kind}: the pane asked the folder and the file check`, files(m).some((s) => /GET \/api\/file\?path=%2Ftmp%2Fvstub$/.test(s)) && files(m).some((s) => /files\/check/.test(s)), JSON.stringify(files(m)));
		await page.locator('#viewer .ffilter').fill('plan'); await sleep(200);
		const vis = await page.$$eval('#viewer .vfiles [data-fp]:not([hidden])', (els) => els.map((e) => e.dataset.fp));
		check(`${kind}: the filter narrows the rows`, vis.some((p) => /plan\.md/.test(p)) && !vis.some((p) => /thing\.mjs/.test(p)), JSON.stringify(vis));
		await page.locator('#viewer .vfiles [data-fp]:not([hidden])').first().click();
		await waitFor(() => page.locator('#viewer h1').count().then((n) => n > 0));
		check(`${kind}: a row opens that file in the viewer`, (await page.locator('#viewer h1').innerText()) === 'The plan');
		await page.locator('#viewer .vbtn[aria-label=Back]').click(); await waitFor(() => page.locator('#viewer .vfiles').count().then((n) => n > 0));
		check(`${kind}: back returns to the files pane`, (await page.locator('#viewer .vfiles').count()) === 1);
		await page.keyboard.press('Escape');
		check(`${kind}: no page errors`, stub.errors.length === 0, stub.errors.join(' | '));
		await page.close();
	}

	// a refused pin: the error toast shows and the page throws nothing (the viewer once lost its `fail` import)
	{
		const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, {
			api: {
				'GET /api/sessions': { sessions: [row(A, 'Viewer chat', now)] },
				[`/api/sessions/${A}`]: (r) => (r.method === 'PATCH' ? { status: 500, body: { error: 'pin store unavailable' } } : { status }),
				[`/api/sessions/${A}/older`]: { events: [], older: 0 }, [`/api/sessions/${A}/refs`]: { files: [], links: [], media: [], older: 0 },
				'/api/file': () => ({ path: `${CWD}/app/thing.mjs`, name: 'thing.mjs', size: SRC.length, kind: 'text', lang: 'javascript', text: SRC, line: 0, end: 0, mtime: 1 }),
				'POST /api/files/check': { states: {} }, 'GET /api/prefs': {}, 'GET /api/usage': { rows: [] },
				'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} },
				'GET /api/host': { cpu: 1, ram: { percent: 3, used: 1, total: 2 }, gpu: null },
			},
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [`/api/sessions/${A}/events`]: [HELLO, { t: 'user', uuid: 'u1', text: 'where' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'text', text: REPLY }] }, { t: 'caughtup' }] },
		});
		await page.goto(stub.url(`#/s/${A}`));
		await waitFor(() => page.locator('#log .prose a[data-fp]').count().then((n) => n >= 2));
		await page.locator('#log .prose a[data-fp="app/thing.mjs"]').click();
		await waitFor(() => page.locator('#viewer .vpin').count().then((n) => n > 0));
		await page.locator('#viewer .vpin').click();
		check('refused pin: the error toast shows', Boolean(await waitFor(() => page.locator('#toast').innerText().then((t) => /pin store unavailable/.test(t)), { timeout: 3000 })));
		check('refused pin: the pin is rolled back', (await page.locator('#viewer .vpin.on').count()) === 0);
		check('refused pin: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await page.close();
	}

	// the viewer in a tab of its own: /#/view?p=<path>, full page, no chat, no close button
	{
		const page = await (await ctx(browser, 'desktop', { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, { api: { '/api/file': () => ({ path: `${CWD}/notes/plan.md`, name: 'plan.md', size: 20, kind: 'markdown', lang: 'markdown', text: '# The plan\n\nstep one\n', line: 0, end: 0, mtime: 1 }) }, streams: { '/api/feed': [{ t: 'version', version: 'test' }] } });
		await page.goto(stub.url(`#/view?p=${encodeURIComponent(CWD + '/notes/plan.md')}`));
		check('standalone: the preview tab shows the file', Boolean(await waitFor(() => page.locator('#viewer:not([hidden]) h1').count().then((n) => n > 0))));
		check('standalone: html.standalone is set and there is no close button', (await page.evaluate(() => document.documentElement.classList.contains('standalone'))) && (await page.locator('#viewer .vclose').count()) === 0);
		check('standalone: no page errors', stub.errors.length === 0, stub.errors.join(' | '));
		await page.close();
	}
} finally { await browser.close(); }
summary();
