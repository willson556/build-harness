// New meeting with no chat (Ben, 2026-12-02; lib/meeting-host.mjs, js/meeting-live.js, js/meetings.js, meeting/meeting.js) end to end on a THROWAWAY
// instance this script starts itself (never the live service): New meeting button and N, the live view with the panel, a host that is no chat
// (absent from the sidebar and /api/sessions), rename, New chat on a live host (same session, sidebar row, panel docked, lines intact), End on a host
// (detail page, no chat), New chat on an ended meeting (new chat, composer focused, linked, listed in its files pane), phone and desktop.
//   node app/test/e2e-meeting-host.mjs [outdir]        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';

const OUT = process.argv[2] || '/tmp/e2e-meeting-host';
const HERE = import.meta.dirname;
await fs.mkdir(OUT, { recursive: true });
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-mtghost-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), SCR = path.join(F, 'scratch');
await fs.mkdir(path.join(WS, 'alpha'), { recursive: true }); await fs.mkdir(P, { recursive: true }); await fs.mkdir(W, { recursive: true }); await fs.mkdir(SCR, { recursive: true });
const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', 'MEETING_GAP_MS=60000', 'MEETING_SVC=http://127.0.0.1:9', 'MEETING_MINUTES=0', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `SCRATCH_DIR=${SCR}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const errs = [];
const browser = await launch();
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const line = (s, who, text) => api('POST', `/api/meeting/${s}/line`, { who, text });
try {
	for (const kind of ['desktop', 'phone']) {
		const K = (s) => `${kind}: ${s}`, phone = kind === 'phone';
		const context = await ctx(browser, kind);
		const page = await context.newPage();
		page.on('pageerror', (e) => errs.push(`${kind}: ${e.message}`));
		page.on('dialog', (d) => d.accept());
		const shot = (n) => page.screenshot({ path: path.join(OUT, `${kind}-${n}.png`) });
		await page.goto(BASE + '/#/meetings'); await page.waitForSelector('#mt-new', { timeout: 15000 });
		check(K('the New meeting button is in the top bar'), await page.locator('#mt-new').isVisible());
		await shot('1-list');

		/* ---- start: the button; the live view hosts the panel */
		await page.click('#mt-new');
		await page.waitForURL(new RegExp(`#/meetings/live/${UUID}$`), { timeout: 10000 });
		const host1 = /live\/([0-9a-f-]{36})/.exec(page.url())[1];
		await page.waitForSelector('#mtglive:not([hidden])');
		const fh = await waitFor(async () => { const f = page.frames().find((x) => x.url().includes(`/meeting/?session=${host1}`)); return f && (await f.$('#end')) ? f : null; }, { timeout: 15000 });
		check(K('live view shows the meeting panel for the host'), Boolean(fh) && fh.url().includes('host=1'), page.frames().map((f) => f.url()).join(' '));
		check(K('panel: New chat shown, hide/size buttons gone, End reads End'), Boolean(fh) && await waitFor(() => fh.locator('#newchat').isVisible(), { timeout: 5000 }) && !(await fh.locator('#big').isVisible()) && (await page.locator('#ml-chat, #ml-end').count()) === 0 && /^End$/.test(await fh.locator('#end').textContent()));
		const box = await page.locator('#mtglive-frames').boundingBox();
		check(K('the panel fills the page under the header'), box && box.width >= (phone ? 380 : 900) && box.height > 400, JSON.stringify(box));
		const hs = await api('GET', `/api/meetings/host/${host1}`);
		check(K('host: unfiled, meeting mode on, no record yet'), hs.status === 200 && hs.j.project === 'unfiled' && hs.j.on && !hs.j.mid, JSON.stringify(hs.j));
		check(K('the host is not in /api/sessions'), !(await api('GET', '/api/sessions?limit=2000')).j.sessions.some((s) => s.id === host1) && !(await api('GET', '/api/sessions?scope=archive')).j.sessions.some((s) => s.id === host1));
		await line(host1, 'Ana', 'We should order the hydraulic pumps'); await line(host1, 'Ben', 'Agreed, I will send the quote');
		await waitFor(async () => (await fh.locator('.ln').count()) >= 2, { timeout: 8000 });
		check(K('planted lines show in the panel'), (await fh.locator('.ln').count()) >= 2 && /hydraulic pumps/.test(await fh.locator('#log').textContent()));
		await waitFor(async () => (await api('GET', '/api/meetings?limit=10')).j.meetings.some((m) => m.session === host1), { timeout: 8000 });
		const rec = (await api('GET', '/api/meetings?limit=10')).j.meetings.find((m) => m.session === host1);
		check(K('its record is a host row, live, unfiled'), rec?.host === true && rec.live && rec.project === 'unfiled', JSON.stringify(rec));

		/* ---- rename from the header, Move from the tag */
		await page.click('#ml-title'); await page.waitForSelector('#sheet input.field');
		await page.fill('#sheet input.field', 'Site walk'); await page.click('#ml-save');
		await waitFor(async () => /Site walk/.test(await page.locator('#ml-title').textContent()));
		check(K('rename: the header shows it'), /Site walk/.test(await page.locator('#ml-title').textContent()));
		check(K('rename: the record has it'), await waitFor(async () => (await api('GET', `/api/meetings/${rec.mid}`)).j.title === 'Site walk', { timeout: 5000 }));
		await shot('2-live');
		await page.click('#mtglive .mtg-proj'); await page.waitForSelector('#sheet .optc');
		await page.locator('#sheet input').fill('alpha'); await page.keyboard.press('Enter');
		check(K('Move: the folder tag and the record follow'), await waitFor(async () => /alpha/.test(await page.locator('#mtglive .mtg-proj').textContent()) && (await api('GET', `/api/meetings/${rec.mid}`)).j.project === 'alpha', { timeout: 8000 }), `${await page.locator('#mtglive .mtg-proj').textContent()} / ${(await api('GET', `/api/meetings/${rec.mid}`)).j.project} / sheet ${await page.locator('#sheet').isVisible()}`);

		/* ---- leaving the live view keeps the frame (and listening); a live host row reopens it */
		await page.click('#ml-back'); await page.waitForURL(/#\/meetings$/); await page.waitForSelector('.mtg-row');
		await page.goto(BASE + '/#/'); await sleep(300); // a chat page: nothing listening, no pill
		check(K('no pill while nothing listens'), !(await page.locator('#livepill').isVisible().catch(() => false)));
		await page.goto(BASE + `/#/meetings/live/${host1}`);
		const fp = await waitFor(async () => { const f = page.frames().find((x) => x.url().includes(`/meeting/?session=${host1}`)); return f && (await f.$('#end')) ? f : null; }, { timeout: 15000 });
		await fp.evaluate(() => parent.postMessage({ t: 'meeting-state', on: true, talk: false, screens: 0, err: '' }, location.origin)); // what the panel reports when its mic is on
		await page.click('#ml-back'); await page.waitForURL(/#\/meetings$/);
		await page.evaluate(() => { location.hash = '#/'; }); await sleep(300);
		check(K('parked and listening: a red Listening pill on every page, the Meetings button has a dot'), await waitFor(() => page.locator('#livepill').isVisible(), { timeout: 3000 }) && /Listening: Site walk/.test(await page.locator('#livepill').textContent()) && await page.evaluate(() => document.getElementById('open-mtg').classList.contains('rec')));
		await shot('2b-pill');
		await page.locator('#livepill').click(); await page.waitForURL(new RegExp(`live/${host1}$`));
		check(K('tapping the pill returns to the live view, and the pill goes'), !(await page.locator('#livepill').isVisible()));
		await page.click('#ml-back'); await page.waitForURL(/#\/meetings$/); await page.waitForSelector('.mtg-row');
		await fp.evaluate(() => parent.postMessage({ t: 'meeting-state', on: false, talk: false, screens: 0, err: '' }, location.origin));
		check(K('mic off again: the pill goes'), await waitFor(async () => !(await page.locator('#livepill').isVisible()), { timeout: 3000 }));
		check(K('leaving keeps the panel frame (clipped)'), await page.evaluate(() => document.querySelectorAll('#mtglive-frames iframe').length === 1 && document.getElementById('mtglive-frames').classList.contains('bg')));
		check(K('the list shows the live host row'), (await page.locator('.mtg-row .mtg-live').count()) === 1, `${await page.locator('.mtg-row .mtg-live').count()} live rows`);
		await page.locator('.mtg-row:has(.mtg-live)').click(); await page.waitForURL(new RegExp(`live/${host1}`));
		check(K('the live row reopens the same frame, lines intact'), await page.evaluate(() => document.querySelectorAll('#mtglive-frames iframe').length === 1) && (await fh.locator('.ln').count()) >= 2);

		/* ---- New chat on the live host: it becomes a chat, same session, meeting not interrupted */
		await fh.locator('#newchat').click();
		await page.waitForURL(new RegExp(`#/s/${host1}$`), { timeout: 10000 });
		const row = await waitFor(async () => page.locator(`.srow[data-id="${host1}"]`).count().then((n) => n && page.locator(`.srow[data-id="${host1}"]`)), { timeout: 10000 });
		check(K('New chat: the host is now a sidebar row (same session id)'), Boolean(row));
		const list = (await api('GET', '/api/sessions?limit=2000')).j.sessions.find((s) => s.id === host1);
		check(K('New chat: titled from the meeting, meeting mode on'), list && list.title === 'Site walk' && list.meeting === true, JSON.stringify(list && [list.title, list.meeting, list.project]));
		const dock = await waitFor(async () => { const f = page.frames().find((x) => x.url().includes(`/meeting/?session=${host1}`) && !x.url().includes('host=1')); return f && (await f.$('#log')) ? f : null; }, { timeout: 15000 });
		check(K('New chat: the meeting panel is docked in the chat'), Boolean(dock) && (await page.locator(`#meeting iframe[data-id="${host1}"]`).count()) === 1 && (await page.locator('#mtglive-frames iframe').count()) === 0);
		check(K('New chat: the transcript lines are still there'), Boolean(dock) && await waitFor(async () => (await dock.locator('.ln').count()) >= 2, { timeout: 8000 }));
		check(K('New chat: the record is still the one meeting'), (await api('GET', '/api/meetings?limit=10')).j.meetings.filter((m) => m.session === host1).length === 1);
		await shot('3-chat');
		await api('PATCH', `/api/sessions/${host1}`, { meeting: false });

		/* ---- a second meeting by the N key, ended on a host: detail page, no chat */
		await page.goto(BASE + '/#/meetings'); await page.waitForSelector('#mt-new');
		await page.locator('#mt-q').fill('n'); await sleep(100);
		check(K('N typed in the search box starts nothing'), /#\/meetings$/.test(page.url()));
		await page.locator('#mt-q').fill(''); await page.locator('#mt-body').click({ position: { x: 5, y: 5 } });
		await page.keyboard.press('n');
		await page.waitForURL(new RegExp(`#/meetings/live/${UUID}$`), { timeout: 10000 });
		const host2 = /live\/([0-9a-f-]{36})/.exec(page.url())[1];
		check(K('N starts a meeting'), host2 !== host1);
		const fh2 = await waitFor(async () => { const f = page.frames().find((x) => x.url().includes(`/meeting/?session=${host2}`)); return f && (await f.$('#end')) ? f : null; }, { timeout: 15000 });
		await line(host2, 'Ana', 'Budget review for the quarter'); await line(host2, 'Ben', 'Numbers look fine');
		await waitFor(async () => (await fh2.locator('.ln').count()) >= 2, { timeout: 8000 });
		await shot('4-live2');
		await fh2.click('#end');
		await page.waitForURL(new RegExp(`#/meetings/[0-9a-f]{8}$`), { timeout: 15000 });
		const mid2 = /meetings\/([0-9a-f]{8})$/.exec(page.url())[1];
		await page.waitForSelector('.mtg-h2');
		const d2 = (await api('GET', `/api/meetings/${mid2}`)).j;
		check(K('End on a host: the detail page of its meeting'), d2.session === host2 && d2.host === true && !d2.live && d2.transcript.length === 2, JSON.stringify([d2.session, d2.host, d2.live]));
		check(K('End on a host: no Open chat (no chat yet), New chat offered'), (await page.locator('.mtg-head .bd-btn', { hasText: 'Open chat' }).count()) === 0 && (await page.locator('#mt-newchat').count()) === 1);
		check(K('End: the host is still no chat'), !(await api('GET', '/api/sessions?limit=2000')).j.sessions.some((s) => s.id === host2) && (await api('GET', `/api/sessions/${host2}`)).status === 200);
		check(K('End: the panel frame is gone'), (await page.locator('#mtglive-frames iframe').count()) === 0);

		/* ---- New chat on an ended meeting: a new chat linked to it, composer focused */
		await page.click('#mt-newchat');
		await page.waitForURL(new RegExp(`#/s/${UUID}$`), { timeout: 10000 });
		const chat2 = /#\/s\/([0-9a-f-]{36})/.exec(page.url())[1];
		check(K('ended meeting: a NEW chat, not the host'), chat2 !== host2);
		if (!phone) check(K('the composer is focused, nothing sent'), await waitFor(() => page.evaluate(() => document.activeElement?.id === 'input'), { timeout: 5000 }));
		const dd = (await api('GET', `/api/meetings/${mid2}`)).j;
		check(K('the meeting lists the chat'), dd.chats?.length === 1 && dd.chats[0].id === chat2, JSON.stringify(dd.chats));
		check(K('GET /api/meetings?session=<chat> includes the linked meeting'), (await api('GET', `/api/meetings?session=${chat2}`)).j.meetings.some((m) => m.mid === mid2));
		const chatRow = (await api('GET', '/api/sessions?limit=2000')).j.sessions.find((s) => s.id === chat2);
		check(K('the new chat is an ordinary row (not a meeting host)'), Boolean(chatRow) && chatRow.meeting === false, JSON.stringify(chatRow && [chatRow.title, chatRow.project]));
		await page.goto(BASE + `/#/meetings/${mid2}`); await page.waitForSelector('.mtg-chats a');
		check(K('the detail page lists "Chats:" with a link that opens the chat'), /Chats:/.test(await page.locator('.mtg-chats').textContent()));
		await shot('5-detail');
		await page.locator('.mtg-chats a').first().click(); await page.waitForURL(new RegExp(`#/s/${chat2}$`));
		check(K('tapping the chat link opens it'), true);
		/* the chat's files pane lists the meeting linked to it */
		await page.keyboard.press('Control+e').catch(() => {});
		const fm = await waitFor(async () => page.locator('.fmeet').count().then((n) => n > 0), { timeout: 6000 });
		check(K('the files pane Meetings section lists the linked meeting'), Boolean(fm));
		await page.close(); await context.close();
	}
	check('no page errors', errs.length === 0, errs.join(' | '));
} finally {
	await browser.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { encoding: 'utf8' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
