// node test/e2e-pin-fold.mjs [<throwaway base>]
// The Pinned fold (Ben, 2026-12-17: "make pinned section collapsible"): the Pinned header folds the pinned chats by click, kept across a
// reload (localStorage pinFold); shut it shows the count and the unread/waiting count; ← on a pinned chat shuts it and focuses the header,
// → on the header opens it; a chat dragged onto the shut header is pinned. Uses the instance's own DATA_DIR only (pins).
import { launch } from './lib/browser.mjs';
import { execFileSync } from 'node:child_process';
// no base: starts and stops its own throwaway instance (a smoke check: it unpins and pins chats, so it must not share one)
const INST = new URL('./instance.sh', import.meta.url).pathname;
let BASE = process.argv[2], OWN = null;
if (!BASE) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); BASE = /BASE=(\S+)/.exec(out)?.[1]; OWN = /\bD=(\S+)/.exec(out)?.[1]; }
process.on('exit', () => { if (OWN) try { execFileSync('bash', [INST, 'stop', OWN]); } catch {} });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
const api = async (method, path, body) => { const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', origin: BASE }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`); return r.json(); };
const list = async () => (await api('GET', '/api/sessions?scope=main&limit=400')).sessions;
const pinned = async () => (await list()).filter((s) => s.pinned).map((s) => s.id);

const all = await list();
const was = all.filter((x) => x.pinned).map((x) => x.id);
for (const id of was) await api('PATCH', `/api/sessions/${id}`, { pinned: false });
const b = await launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.addInitScript(() => localStorage.setItem('prefetch', '0'));
const page = await ctx.newPage();
let unread = null; // mark one pinned chat unread in the list the page gets
await page.route(/\/api\/sessions(\?|$)/, async (r) => { if (r.request().method() !== 'GET') return r.continue(); const res = await r.fetch(), d = await res.json(); for (const s of d.sessions || []) if (s.id === unread) { s.unread = true; s.state = 'idle'; } r.fulfill({ response: res, json: d }); });
await page.goto(BASE + '/#/'); await page.waitForSelector('#sessions .srow'); await sleep(800);
const drawn = await page.evaluate(() => [...document.querySelectorAll('#sessions > .srow-wrap:not(.pin)')].map((w) => w.dataset.id));
const [A, B] = drawn; let X;
for (const id of [A, B]) { await api('PATCH', `/api/sessions/${id}`, { pinned: true }); await sleep(20); }
unread = B;
const SEC = (await api('POST', '/api/sections', { name: 'Pin fold test' })).section.id; // a section below Pinned must still be drawn, open or shut
await page.reload(); await page.waitForSelector('.pinhead'); await sleep(800);
X = await page.evaluate(() => document.querySelector('#sessions > .srow-wrap:not(.pin)')?.dataset.id); // the top unpinned row now (live chats move)
const pinRows = () => page.evaluate(() => [...document.querySelectorAll('#sessions .srow-wrap.pin:not(.fold-leaving)')].map((w) => w.dataset.id));
const head = () => page.evaluate(() => { const b = document.querySelector('.pinhead'); return b && { open: b.getAttribute('aria-expanded'), n: b.querySelector('.sc-n').hidden ? '' : b.querySelector('.sc-n').textContent, attn: b.querySelector('.stn.attn').hidden ? '' : b.querySelector('.stn.attn b').textContent, label: b.getAttribute('aria-label') }; });
ok((await pinRows()).join() === [A, B].join(), 'open: the pinned chats are drawn');
let hd = await head();
ok(hd?.open === 'true' && hd.n === '', `open: header expanded, no count (${JSON.stringify(hd)})`);
ok(hd.attn === '1', 'the unread pinned chat is counted on the header');
const secDrawn = () => page.evaluate((id) => Boolean(document.querySelector(`.secthead[data-section="${id}"]`)), SEC);
ok(await secDrawn(), 'open: the section below Pinned is drawn');

// click: shut
await page.click('.pinhead'); await sleep(700);
ok((await pinRows()).length === 0, 'click: the pinned chats fold away');
hd = await head();
ok(hd.open === 'false' && hd.n === '2' && hd.attn === '1', `shut: count 2 and 1 unread on the header (${JSON.stringify(hd)})`);
ok(/Pinned, 2 chats, 1 unread or waiting/.test(hd.label), 'shut: the header says so to a screen reader');
ok(await secDrawn(), 'shut: the section below Pinned is still drawn');
ok(await page.evaluate(() => localStorage.getItem('pinFold')) === 'shut', 'kept in localStorage');
ok(await page.evaluate((id) => !document.querySelector(`#sessions .srow[data-id="${id}"]`), X) === false, 'the other chats stay');
// reload: still shut
await page.reload(); await page.waitForSelector('.pinhead'); await sleep(800);
ok((await head()).open === 'false' && (await pinRows()).length === 0, 'reload: still shut');
// → on the focused header opens it
await page.focus('.pinhead'); await page.keyboard.press('ArrowRight'); await sleep(700);
ok((await head()).open === 'true' && (await pinRows()).length === 2, '→ on the header opens it');
// ← on a pinned chat shuts it and focuses the header
await page.focus(`.srow[data-id="${B}"]`); await page.keyboard.press('ArrowLeft'); await sleep(700);
ok((await head()).open === 'false' && (await pinRows()).length === 0, '← on a pinned chat shuts Pinned');
ok(await page.evaluate(() => document.activeElement?.classList.contains('pinhead')), '...and the focus is on the header');
// ↓ from the header goes to the next stop, ← on the header keeps it shut
await page.keyboard.press('ArrowLeft'); await sleep(300);
ok((await head()).open === 'false', '← on the shut header keeps it shut');
await page.keyboard.press('ArrowDown');
ok(await page.evaluate(() => Boolean(document.activeElement?.closest('.srow, .secthead'))), '↓ from the header: the next stop (the section header or a chat)');
// ⌃↓ / ⌃↑ from the open chat when it is a pinned one the shut fold hides: the first chat drawn / the search box; ⌃↓ from a drawn chat still steps
{
	await page.evaluate((id) => { location.hash = '#/s/' + id; }, A); await sleep(900);
	ok((await head()).open === 'false' && await page.evaluate(() => document.querySelector('.pinhead').classList.contains('current')), 'shut, a pinned chat open: the header carries its mark');
	await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+ArrowDown'); await sleep(900);
	const first = await page.evaluate(() => document.querySelector('#sessions .srow:not(.fold-leaving *)')?.dataset.id);
	ok(await page.evaluate(() => location.hash) === '#/s/' + first, '⌃↓ from the hidden pinned chat: the first chat drawn');
	await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+ArrowUp'); await sleep(500);
	ok(await page.evaluate(() => document.activeElement?.id) === 'sq', '⌃↑ from the top chat drawn: the search box (unchanged)');
	const second = await page.evaluate(() => document.querySelectorAll('#sessions .srow:not(.fold-leaving *)')[1]?.dataset.id);
	await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+ArrowDown'); await sleep(900);
	ok(await page.evaluate(() => location.hash) === '#/s/' + second, '⌃↓ from a drawn chat: the next one');
	await page.evaluate((id) => { location.hash = '#/s/' + id; }, A); await sleep(900);
	await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+ArrowUp'); await sleep(500);
	ok(await page.evaluate(() => document.activeElement?.id) === 'sq' && await page.evaluate(() => location.hash) === '#/s/' + A, '⌃↑ from the hidden pinned chat: the search box, the chat stays');
	await page.evaluate(() => { location.hash = '#/'; }); await sleep(600);
}
// a chat dragged up onto the shut header is pinned
{
	await page.evaluate(() => { for (let el = document.getElementById('sessions'); el; el = el.parentElement) el.scrollTop = 0; }); await sleep(300);
	const r = await page.evaluate((id) => { const q = document.querySelector(`.srow[data-id="${id}"]`).getBoundingClientRect(), t = document.querySelector('.pinhead').getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2, ty: t.top + t.height / 2 }; }, X);
	await page.mouse.move(r.x, r.y); await page.mouse.down();
	for (let i = 1; i <= 15; i++) { await page.mouse.move(r.x, r.y + (r.ty - r.y) * i / 15); await sleep(20); }
	const zone = await page.evaluate(() => document.querySelector('.pinhead-wrap').classList.contains('dropzone'));
	await page.mouse.up(); await sleep(900);
	ok(zone, 'dragging a chat over the shut header lights it as the drop zone');
	ok((await pinned()).includes(X), 'dropped on the shut header: the chat is pinned');
	ok((await head()).n === '3', 'shut header now counts 3');
}
// click again: open
await page.click('.pinhead'); await sleep(700);
ok((await pinRows()).length === 3 && (await head()).open === 'true', 'click on the shut header opens it');
// no pinned chats: the plain label, no fold header
for (const id of [A, B, X]) await api('PATCH', `/api/sessions/${id}`, { pinned: false });
await page.reload(); await sleep(1200);
ok(await page.evaluate(() => !document.querySelector('.pinhead')), 'no pinned chats: no Pinned header');
await api('DELETE', `/api/sections/${SEC}`);
for (const id of was) await api('PATCH', `/api/sessions/${id}`, { pinned: true });
await b.close();
console.log(fail ? `${fail} FAILED` : 'all ok'); process.exitCode = fail ? 1 : 0;
