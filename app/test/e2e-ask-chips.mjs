// node test/e2e-ask-chips.mjs [port] — the "A question is waiting" / "Claude is waiting for a secret" chips above the message box
// (Ben, 2026-11-27: "clicking the pinned bar for an answer above or a secret entry above should scroll up to it, not only when
// clicking the arrow"; "sometimes it doesn't scroll up because the chat keeps locking to the bottom"). Against a SCRIPTED backend
// (the harness of e2e-questions.mjs): the real public/ files, a fake API and an event stream this script writes, which keeps adding
// messages while the jump runs, as a working chat does. Phone and desktop. A tap on the chip's text (not its ↑) must bring the card
// on screen and leave it there while the chat goes on; a question card in a stretch of history not drawn yet is fetched first.
// The approval chip ("Claude is asking permission", 2026-12-01) is checked the same way.
// PUBLIC_DIR=<other tree>/app/public runs it against another page (master's, to see the old behaviour). Costs no tokens.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { launch, ctx, end } from './lib/browser.mjs';

const PUBLIC = process.env.PUBLIC_DIR ? path.resolve(process.env.PUBLIC_DIR) : path.join(import.meta.dirname, '..', 'public'); // PUBLIC_DIR: run against another tree's page (e.g. master's, to see the old behaviour)
// the NAS checkout's node_modules can lack the runtime's vendor files: VENDOR_MODULES=~/.local/opt/build/app/node_modules
const MODULES = process.env.VENDOR_MODULES || path.join(PUBLIC, '..', 'node_modules');
const PORT = Number(process.argv[2]) || 3993;
const SID = '11111111-2222-4333-8444-555555555555';
const t0 = Date.now(); const ms = () => `${String(Math.round((Date.now() - t0) / 100) / 10).padStart(6)}s`;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ms()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const status = (over = {}) => ({ id: SID, cwd: '/tmp/render-test', epoch: 'ep1', awake: true, state: 'idle', bgTasks: [], pending: [], queued: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context: null, title: 'Render test', since: null, activity: null, ...over });
let onConnect = { status: status(), partial: null }; // what `hello` says to a page that (re)connects
const responses = [];
let seq = 0; const subs = new Set();
const push = (ev, { store = true } = {}) => { const line = store ? `id: ${++seq}\ndata: ${JSON.stringify({ ...ev, seq })}\n\n` : `data: ${JSON.stringify(ev)}\n\n`; for (const res of subs) res.write(line); };
const pushStatus = (over) => push({ t: 'status', status: status(over) }, { store: false });

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://x'); const p = url.pathname;
	const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (p === `/api/sessions/${SID}/events`) {
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(`data: ${JSON.stringify({ t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: onConnect.older || 0, status: onConnect.status, partial: onConnect.partial, project: 'Render', models: [] })}\n\n`);
		for (const ev of onConnect.history || []) res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`); // the newest stretch of the history
		res.write('data: {"t":"caughtup"}\n\n');
		subs.add(res); req.on('close', () => subs.delete(res)); return;
	}
	if (p === '/api/feed') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"t":"version","version":"test"}\n\n'); return; }
	if (p === '/api/me') return json(200, { ip: '127.0.0.1', hasPasskeys: false, sleepAfterMin: 30 });
	if (p === '/api/auth/state') return json(200, { hasPasskeys: false, unlocked: true, passkeys: [] });
	if (p === '/api/sessions' && req.method === 'GET') return json(200, { sessions: [] });
	if (p === `/api/sessions/${SID}` && req.method === 'GET') return json(200, { status: onConnect.status });
	if (p === `/api/sessions/${SID}/older`) { const b = Number(url.searchParams.get('before')) || 0; if (onConnect.pages) return json(200, { events: onConnect.pages[b - 1] || [], older: Math.max(0, b - 1) }); return json(200, { events: onConnect.olderEvents || [], older: 0 }); } // the stretch before it (pages: several, newest last)
	if (p === '/api/projects') return json(200, { projects: [] });
	if (p === `/api/sessions/${SID}/respond`) { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { responses.push(JSON.parse(b)); json(200, {}); }); return; }
	if (p === '/api/accounts') return json(200, { accounts: [{ name: 'personal' }], default: 'personal' });
	if (p === '/api/prefs') return json(200, {});
	if (p.startsWith('/api/')) return json(404, { error: 'not in this test' });
	const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css' }; // as server.mjs serves them
	const vendor = /^\/vendor\/([\w.]+)$/.exec(p);
	const file = vendor && VENDOR[vendor[1]] ? path.join(MODULES, VENDOR[vendor[1]]) : path.join(PUBLIC, p === '/' ? 'index.html' : p);
	if (!(vendor || file.startsWith(PUBLIC)) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); } // a folder (/viz/, prefetched by the page) is not a file
	res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));


const browser = await launch();
const errors = [];
const long = (k) => ({ t: 'assistant', uuid: 'm' + k, blocks: [{ type: 'text', text: `Message ${k}: ` + 'words that fill the chat so the card scrolls well out of view. '.repeat(10) }] });
let hs = 0; const H = (ev) => ({ ...ev, seq: ++hs });
const Q = (question, labels) => ({ question, header: 'Q', multiSelect: false, options: labels.map((label) => ({ label, description: 'why ' + label })) });
// the chat keeps working: a new message every 120 ms, as a streaming turn changes the transcript all the time
let churnT = null, churnN = 0;
const churn = (on) => { clearInterval(churnT); churnT = on ? setInterval(() => push({ t: 'assistant', uuid: 'c' + (++churnN), blocks: [{ type: 'text', text: `Working ${churnN}: still going.` }] }), 120) : null; };
const geom = (pg, sel) => pg.evaluate((sel) => { const lg = document.querySelector('#log'), c = document.querySelector(sel), l = lg.getBoundingClientRect(); if (!c) return { none: true }; const r = c.getBoundingClientRect(); const seen = Math.min(r.bottom, l.bottom) - Math.max(r.top, l.top); return { seen: Math.round(seen), h: Math.round(r.height), fromEnd: Math.round(lg.scrollHeight - lg.scrollTop - lg.clientHeight), st: Math.round(lg.scrollTop) }; }, sel);
const inView = (g) => !g.none && g.seen >= Math.min(120, g.h * 0.6);

async function open(kind) {
	const pg = await (await ctx(browser, kind)).newPage();
	pg.on('pageerror', (e) => errors.push(`${kind} pageerror: ` + e.message));
	if (process.env.DEBUG) pg.on('console', (m) => { if (/DBG/.test(m.text())) console.log('   page:', m.text()); });
	await pg.goto(`http://127.0.0.1:${PORT}/#/s/${SID}`);
	for (let i = 0; i < 100 && !subs.size; i++) await sleep(100);
	await sleep(1200);
	return pg;
}
const tapText = async (pg, kind, loc) => { if (kind === 'phone') await loc.tap(); else await loc.click(); };

try {
	for (const kind of ['phone', 'desktop']) {
		/* 1. a secret form, well above the end of a working chat */
		churn(false); churnN = 0;
		const hist = [H({ t: 'user', uuid: 'u1', text: 'set up the key' }), ...[0, 1, 2].map((k) => H(long('a' + k))), H({ t: 'secret', reqId: 's1', label: 'Test API key', path: '/tmp/never-written', state: 'open' }), ...Array.from({ length: 24 }, (_, k) => H(long(k)))];
		onConnect = { status: status({ asks: 1, secrets: 1, state: 'running', askIds: [] }), partial: null, history: hist };
		let pg = await open(kind);
		const chip = pg.locator('#queue .qasks', { hasText: 'secret' });
		const g0 = await geom(pg, '.scard');
		check(`${kind}: the chat opens at the end, the secret form out of view, the chip shows`, (await chip.count()) === 1 && !inView(g0) && g0.fromEnd < 40, JSON.stringify(g0));
		churn(true); await sleep(500);
		await tapText(pg, kind, chip.locator('span').first()); // the chip's words, not its ↑
		await sleep(1600);
		const g1 = await geom(pg, '.scard');
		check(`${kind}: tapping the chip's text (not the arrow) scrolls up to the secret form`, inView(g1) && g1.fromEnd > 200, JSON.stringify(g1));
		await sleep(2500);
		const g2 = await geom(pg, '.scard');
		check(`${kind}: …and it stays there while the chat keeps adding messages (no lock back to the end)`, inView(g2) && g2.fromEnd > 200, JSON.stringify(g2));
		check(`${kind}: the jump-to-latest button shows`, await pg.locator('#jump').isVisible());
		check(`${kind}: no approval chip without approvals`, (await pg.locator('#queue .qperm').count()) === 0);
		if (kind === 'desktop') check('desktop: the secret field has the focus', await pg.evaluate(() => document.activeElement?.classList.contains('sfield')));
		await pg.screenshot({ path: `/tmp/askchip-${kind}-secret.png` });
		// the ↑ still works, from the end again
		await pg.locator('#jump').click(); await sleep(1200);
		const g3 = await geom(pg, '.scard');
		check(`${kind}: ↓ goes back to the end and follows again`, g3.fromEnd < 150 && !inView(g3), JSON.stringify(g3));
		await tapText(pg, kind, chip.locator('button.qshow')); await sleep(1600); await sleep(1500);
		const g4 = await geom(pg, '.scard');
		check(`${kind}: the ↑ on the chip still works and holds too`, inView(g4) && g4.fromEnd > 200, JSON.stringify(g4));
		churn(false); await pg.context().close();

		/* 2. a question card in a stretch of history the page has not drawn: the chip fetches it, then shows the card */
		hs = 0;
		const older = [H({ t: 'user', uuid: 'ou', text: 'old work' }), H({ t: 'question', reqId: 'qold', async: true, questions: [Q('Which way?', ['Left', 'Right'])] }), H({ t: 'assistant', uuid: 'oa', blocks: [{ type: 'text', text: 'Carrying on meanwhile.' }] })];
		onConnect = { status: status({ asks: 1, askIds: ['qold'], state: 'running' }), partial: null, older: 1, olderEvents: older, history: Array.from({ length: 24 }, (_, k) => H(long('n' + k))) };
		pg = await open(kind);
		const qchip = pg.locator('#queue .qasks', { hasText: 'question' });
		const drawn = await pg.locator('#log .qcard').count();
		check(`${kind}: the question is not drawn yet and the chip shows`, drawn === 0 && (await qchip.count()) === 1, `cards ${drawn}, chips ${await qchip.count()}`);
		if (drawn === 0) {
			churn(true); await sleep(400);
			await tapText(pg, kind, qchip.locator('span').first());
			for (let i = 0; i < 30 && !(await pg.locator('#log .qcard').count()); i++) await sleep(200);
			await sleep(1600);
			const q1 = await geom(pg, '.qcard');
			if (process.env.DEBUG) console.log(await pg.evaluate(() => [...document.querySelector('#log').children].slice(-6).map((k) => k.className + ':' + Math.round(k.getBoundingClientRect().height)).join(' | ')));
			check(`${kind}: tapping the chip fetches the older stretch and brings the question card on screen`, inView(q1), JSON.stringify(q1));
			await sleep(2000);
			const q2 = await geom(pg, '.qcard');
			check(`${kind}: …and it stays on screen as the chat goes on`, inView(q2), JSON.stringify(q2));
			await pg.screenshot({ path: `/tmp/askchip-${kind}-question.png` });
		}
		churn(false); await pg.context().close();

		/* 4. a secret form in an older stretch, with more stretches before it that come in by themselves once the view is near the top:
		   loadOlder keeps the lines under the reader itself, and the anchor must not shift them a second time */
		hs = 0;
		{
			const page = (k) => Array.from({ length: 6 }, (_, j) => H(long(`p${k}-${j}`)));
			const p1 = page(1), p2 = page(2), p3 = [H({ t: 'secret', reqId: 's2', label: 'Old key', path: '/tmp/never-written-2', state: 'open' }), ...page(3)];
			onConnect = { status: status({ asks: 1, secrets: 1, state: 'running', askIds: [] }), partial: null, older: 3, pages: [p1, p2, p3], history: Array.from({ length: 24 }, (_, k) => H(long('q' + k))) };
		}
		pg = await open(kind);
		const ochip = pg.locator('#queue .qasks', { hasText: 'secret' });
		check(`${kind}: an older secret form is not drawn yet`, (await pg.locator('#log .scard').count()) === 0 && (await ochip.count()) === 1);
		churn(true); await sleep(300);
		await tapText(pg, kind, ochip.locator('span').first());
		await sleep(2500);
		const o1 = await geom(pg, '.scard');
		const loaded = await pg.evaluate(() => /p2-0/.test(document.querySelector('#log').textContent));
		check(`${kind}: the chip fetches it and shows it, and the stretches before it come in without moving it`, inView(o1) && loaded, JSON.stringify(o1) + ' a stretch before it came in: ' + loaded);
		await sleep(1500);
		check(`${kind}: …still on screen`, inView(await geom(pg, '.scard')), JSON.stringify(await geom(pg, '.scard')));
		churn(false); await pg.context().close();
		onConnect.pages = null;

		/* 5. an approval card Claude is held on, scrolled out of view (Ben, 2026-12-01: "a jump-to bar when Claude is asking for
		   permission, similar to the existing bars for questions and secrets"): the chip names it, a tap brings it up and stays there,
		   and nothing takes the focus (a stray Enter must not approve) */
		hs = 0;
		onConnect = { status: status({ state: 'requires_action', pending: ['p1'], approvals: [{ id: 'p1', kind: 'permission', danger: false }] }), partial: null,
			history: [...Array.from({ length: 4 }, (_, k) => H(long('r' + k))), H({ t: 'permission', reqId: 'p1', tool: 'Bash', input: { command: 'rm -rf /tmp/some-test-dir' }, canAlways: true }), ...Array.from({ length: 20 }, (_, k) => H(long('s' + k)))] };
		pg = await open(kind);
		const pchip = pg.locator('#queue .qperm');
		const p0 = await geom(pg, '.pcard[data-req="p1"]');
		check(`${kind}: the approval card is out of view and the "asking permission" chip shows`, (await pchip.count()) === 1 && /asking permission/.test(await pchip.innerText()) && !inView(p0), JSON.stringify(p0));
		check(`${kind}: it comes first, before the other chips`, await pg.evaluate(() => document.querySelector('#queue')?.firstElementChild?.classList.contains('qperm')));
		churn(true); await sleep(400);
		await tapText(pg, kind, pchip.locator('span').first());
		await sleep(1600);
		const p1 = await geom(pg, '.pcard[data-req="p1"]');
		check(`${kind}: tapping it brings the approval card on screen`, inView(p1), JSON.stringify(p1));
		check(`${kind}: …without putting the focus on its buttons`, await pg.evaluate(() => !document.activeElement?.closest?.('.pcard')));
		await sleep(2000);
		check(`${kind}: …and it stays there while the chat changes`, inView(await geom(pg, '.pcard[data-req="p1"]')), JSON.stringify(await geom(pg, '.pcard[data-req="p1"]')));
		await pg.screenshot({ path: `/tmp/askchip-${kind}-approval.png` });
		if (kind === 'desktop') { // the keyboard (2026-12-14, js/shortcuts.js): ↑ from the empty box onto its Deny (in a chat that scrolls), Esc back, ⌃D denies
			await pg.locator('#input').fill(''); await pg.locator('#input').focus(); await pg.keyboard.press('ArrowUp'); await sleep(150);
			check(`${kind}: ↑ in the empty message box puts the focus on the card's Deny (a scrolling chat)`, await pg.evaluate(() => document.activeElement?.matches?.('.pcard[data-req="p1"] button.no')));
			await pg.keyboard.press('Escape'); await sleep(150); check(`${kind}: Esc goes back to the message box`, await pg.evaluate(() => document.activeElement?.id === 'input'));
			const n0 = responses.length; await pg.keyboard.press('Control+KeyD'); await sleep(500);
			check(`${kind}: ⌃D in the empty box denies it`, responses.length === n0 + 1 && responses.at(-1)?.decision === 'deny', JSON.stringify(responses.at(-1)));
		}
		churn(false);
		// answered: the status without it takes the chip away
		pushStatus({ state: 'running', pending: [], approvals: [] }); await sleep(400);
		check(`${kind}: once answered the chip goes`, (await pchip.count()) === 0);
		// a danger-list action and a plan: the words say which, and two say how many
		pushStatus({ state: 'requires_action', pending: ['p1'], approvals: [{ id: 'p1', kind: 'permission', danger: true }] }); await sleep(300);
		check(`${kind}: a danger-list action says so and is marked`, /danger list/.test(await pchip.innerText().catch(() => '')) && await pchip.evaluate((e) => e.classList.contains('danger')).catch(() => false));
		pushStatus({ state: 'requires_action', pending: ['p1', 'p2'], approvals: [{ id: 'p1', kind: 'permission', danger: false }, { id: 'p2', kind: 'plan', danger: false }] }); await sleep(300);
		check(`${kind}: two waiting say how many`, /2 approvals/.test(await pchip.innerText().catch(() => '')));
		await pg.context().close();

		/* 3. the Answer bar (#qbar) with two cards in the dock, while the chat goes on: the card it names comes on screen and stays */
		hs = 0;
		onConnect = { status: status({ asks: 2, askIds: ['qd1', 'qd2'], state: 'running' }), partial: null, history: [...Array.from({ length: 6 }, (_, k) => H(long('d' + k))), H({ t: 'question', reqId: 'qd1', async: true, questions: [Q('First one?', ['Yes', 'No'])] }), H({ t: 'question', reqId: 'qd2', async: true, questions: [Q('Second one?', ['Yes', 'No'])] }), ...Array.from({ length: 18 }, (_, k) => H(long('e' + k)))] };
		pg = await open(kind);
		const lb = await pg.locator('#log').boundingBox(); await pg.mouse.move(lb.x + lb.width / 2, lb.y + 100);
		for (let k = 0; k < 6; k++) await pg.mouse.wheel(0, -1500); await sleep(700);
		const barOn = await pg.locator('#qbar').isVisible();
		check(`${kind}: scrolled up, the Answer bar shows for the first card`, barOn && /First one/.test(await pg.locator('#qbar').innerText()), await pg.locator('#qbar').innerText().catch(() => ''));
		if (barOn) {
			churn(true); await sleep(400);
			await tapText(pg, kind, pg.locator('#qbar .qbar .qbt'));
			await sleep(1600);
			const d1 = await geom(pg, '.qdock > .qcard[data-req="qd1"]');
			check(`${kind}: the bar brings the first card on screen`, inView(d1), JSON.stringify(d1));
			await sleep(2000);
			const d2 = await geom(pg, '.qdock > .qcard[data-req="qd1"]');
			check(`${kind}: …and it stays on screen as the chat goes on`, inView(d2), JSON.stringify(d2));
			await pg.screenshot({ path: `/tmp/askchip-${kind}-qbar.png` });
			// his own scroll lets go of the card: the view stays where HE put it (new messages above the dock no longer move it)
			for (let k = 0; k < 2; k++) await pg.mouse.wheel(0, -400); await sleep(500);
			const s0 = await pg.locator('#log').evaluate((l) => l.scrollTop); await sleep(1200);
			const s1 = await pg.locator('#log').evaluate((l) => l.scrollTop);
			check(`${kind}: scrolling by hand afterwards lets go of the card`, Math.abs(s1 - s0) < 4 && (await geom(pg, '.qdock > .qcard[data-req="qd1"]')).fromEnd > 0, `${Math.round(s0)} → ${Math.round(s1)}`);
		}
		churn(false); await pg.context().close();
	}
} catch (e) { failed++; console.log(`${ms()} FAIL threw: ${e.stack || e}`); }
churn(false);
check('no JavaScript errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close(); server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
end(failed ? 1 : 0); /* not process.exit(): see lib/end.mjs */
