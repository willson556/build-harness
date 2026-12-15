// Custom sidebar sections (Ben, 2026-12-10; lib/sections.mjs, routes/sections.mjs, js/sections.js), end to end on a THROWAWAY instance:
// the API (create, validation, rename, order, file a chat, one section per chat, delete gives the chats back, Undo restores), then the page at
// desktop and phone widths: headers in order, a filed chat drawn in its section only (also when pinned, first there), collapse by click and
// by ←/→, kept across a reload (per device), filing from the row menu (desktop right-click), ⌃⇧M and the chat settings button, a mouse
// drag onto a header, delete from the header menu with Undo, and a second page following every change through the feed.
// No claude turn runs (chats are made, never sent a message).
// Usage: node app/test/e2e-sections.mjs (starts and stops its own instance; a smoke check), or against one you started:
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-sections.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
// (shots /tmp/e2e-sections-*.png)
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-sections.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: b && JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => null) }; };
const list = async () => (await req('GET', '/api/sessions?scope=main&limit=400')).j;
const secOf = async (id) => (await list()).sessions.find((s) => s.id === id)?.section ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(120); } }

try {
	// ---- fixture chats in two folders (made, never spoken to: listed for two minutes, enough for this test)
	const A = `${D}/sx-alpha`, B = `${D}/sx-beta`; mkdirSync(A, { recursive: true }); mkdirSync(B, { recursive: true });
	const mk = async (cwd) => (await req('POST', '/api/sessions', { cwd, account: 'personal' })).j.status.id;
	const C = [await mk(A), await mk(A), await mk(B), await mk(B), await mk(B)];

	// ---- the API
	let r = await req('GET', '/api/sections');
	check('no sections at first', r.status === 200 && Array.isArray(r.j.sections) && r.j.sections.length === 0, JSON.stringify(r.j));
	r = await req('POST', '/api/sections', { name: '  Ideas  ', hue: 4, icon: 'bubble' }); const IDEAS = r.j?.section?.id;
	check('create', r.status === 201 && r.j.section.name === 'Ideas' && r.j.section.hue === 4 && r.j.section.icon === 'bubble' && r.j.sections.length === 1, JSON.stringify(r.j));
	for (const [b, st] of [[{ name: '' }, 400], [{ name: 'x'.repeat(61) }, 400], [{ name: 'Ok', hue: 99 }, 400], [{ name: 'Ok', icon: 'rocket' }, 400], [{ name: 'ideas' }, 409]]) check(`create ${JSON.stringify(b).slice(0, 30)} refused`, (await req('POST', '/api/sections', b)).status === st);
	const ERR = (await req('POST', '/api/sections', { name: 'Errands' })).j.section.id;
	r = await req('PATCH', `/api/sections/${ERR}`, { name: 'Chores', hue: 1 });
	check('rename and colour', r.status === 200 && r.j.section.name === 'Chores' && r.j.section.hue === 1);
	r = await req('PUT', '/api/sections', { ids: [ERR, IDEAS] });
	check('reorder', r.j?.sections?.map((x) => x.id).join() === [ERR, IDEAS].join());
	await req('PUT', '/api/sections', { id: ERR, index: 1 });
	check('move one by index', (await req('GET', '/api/sections')).j.sections.map((x) => x.id).join() === [IDEAS, ERR].join());
	check('the chat list carries the sections', (await list()).sections?.length === 2);
	r = await req('PATCH', `/api/sessions/${C[0]}`, { section: IDEAS });
	check('file a chat', r.status === 200 && await secOf(C[0]) === IDEAS);
	check('an unknown section is a 404', (await req('PATCH', `/api/sessions/${C[0]}`, { section: 'nosuch123' })).status === 404 && await secOf(C[0]) === IDEAS);
	r = await req('POST', `/api/sections/${IDEAS}/chats`, { ids: [C[1], C[2], 'not-a-chat'] });
	check('file several at once (unknown ids skipped)', r.status === 200 && r.j.moved.length === 2 && await secOf(C[2]) === IDEAS, JSON.stringify(r.j));
	await req('PATCH', `/api/sessions/${C[2]}`, { section: ERR });
	check('one section per chat: filing moves it', await secOf(C[2]) === ERR);
	r = await req('DELETE', `/api/sections/${IDEAS}`);
	const rows = (await list()).sessions;
	check('delete: the chats go back (never deleted)', r.status === 200 && r.j.removed.chats.sort().join() === [C[0], C[1]].sort().join() && rows.some((s) => s.id === C[0] && s.section === null), JSON.stringify(r.j.removed));
	r = await req('POST', '/api/sections', { restore: r.j.removed });
	check('Undo a delete: same id, place and chats', r.status === 201 && r.j.section.id === IDEAS && r.j.sections[0].id === IDEAS && await secOf(C[1]) === IDEAS);
	await req('PATCH', `/api/sessions/${C[1]}`, { section: null });
	check('take a chat out', await secOf(C[1]) === null);

	// ---- the page
	const browser = await launch();
	for (const vp of [{ width: 1300, height: 860, tag: 'desktop', phone: false }, { width: 390, height: 844, tag: 'phone', phone: true }]) {
		// a known start: Ideas holds C0, Chores holds C2, C1 C3 C4 in no section
		for (const id of C) await req('PATCH', `/api/sessions/${id}`, { section: null, pinned: false });
		await req('PATCH', `/api/sessions/${C[0]}`, { section: IDEAS }); await req('PATCH', `/api/sessions/${C[2]}`, { section: ERR });
		const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, ...(vp.phone ? { isMobile: true, hasTouch: true } : {}) });
		const page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); if (!sessionStorage.getItem('sxinit')) { sessionStorage.setItem('sxinit', '1'); localStorage.removeItem('sectFold'); } } catch {} });
		await page.goto(base + '/'); await page.waitForSelector('.secthead', { timeout: 20000 }); await page.waitForTimeout(500);
		const drawer = async () => { if (vp.phone && !(await page.evaluate(() => document.querySelector('.drawer-open') !== null))) { await page.tap('#menu'); await page.waitForTimeout(450); } };
		await drawer();
		const T = vp.tag;
		const heads = () => page.evaluate(() => [...document.querySelectorAll('#sessions .secthead')].map((x) => x.dataset.section));
		const where = (id) => page.evaluate((i) => [...document.querySelectorAll(`#sessions .srow-wrap[data-id="${i}"]:not(.fold-leaving)`)].map((w) => w.classList.contains('sectrun') ? 'sect:' + w.dataset.section : w.classList.contains('pin') ? 'pinned' : 'list'), id);
		check(`${T}: section headers in order`, (await heads()).slice(0, 2).join() === [IDEAS, ERR].join(), (await heads()).join());
		check(`${T}: a filed chat is drawn once, in its section`, (await where(C[0])).join() === 'sect:' + IDEAS, (await where(C[0])).join());
		check(`${T}: an unfiled chat stays in the list`, (await where(C[3])).join() === 'list');
		await page.screenshot({ path: `/tmp/e2e-sections-${T}-1.png` });

		// pinned inside a section: still there, first
		await req('PATCH', `/api/sessions/${C[2]}`, { section: IDEAS }); await req('PATCH', `/api/sessions/${C[2]}`, { pinned: true });
		const pinOk = await until(async () => (await where(C[2])).join() === 'sect:' + IDEAS); // in his own order there, not pulled first (2026-12-11)
		check(`${T}: a pinned chat in a section stays there (not in Pinned)`, pinOk, (await where(C[2])).join());
		await req('PATCH', `/api/sessions/${C[2]}`, { pinned: false }); await req('PATCH', `/api/sessions/${C[2]}`, { section: ERR });
		await until(async () => (await where(C[2])).join() === 'sect:' + ERR);

		// collapse by click; the count shows; kept across a reload; ← / → by keyboard
		await page.click(`.secthead[data-section="${IDEAS}"]`); await page.waitForTimeout(500);
		check(`${T}: collapsed, its chats leave the list`, (await where(C[0])).length === 0 && await page.getAttribute(`.secthead[data-section="${IDEAS}"]`, 'aria-expanded') === 'false');
		check(`${T}: a shut section shows its count`, (await page.textContent(`.secthead[data-section="${IDEAS}"] .sc-n`)) === '1');
		await page.reload(); await page.waitForSelector('.secthead'); await page.waitForTimeout(400); await drawer();
		check(`${T}: still collapsed after a reload (per device)`, await page.getAttribute(`.secthead[data-section="${IDEAS}"]`, 'aria-expanded') === 'false' && (await where(C[0])).length === 0);
		await page.focus(`.secthead[data-section="${IDEAS}"]`); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(450);
		check(`${T}: → opens it`, (await where(C[0])).join() === 'sect:' + IDEAS);
		await page.keyboard.press('ArrowRight'); await page.waitForTimeout(450);
		check(`${T}: → on the open header folds it again (Ben, 2026-12-11), focus stays`, await page.getAttribute(`.secthead[data-section="${IDEAS}"]`, 'aria-expanded') === 'false' && await page.evaluate(() => document.activeElement?.classList.contains('secthead')));
		await page.keyboard.press('ArrowRight'); await page.waitForTimeout(450); // open again for what follows
		await page.focus(`.sectrun[data-section="${IDEAS}"][data-id="${C[0]}"] .srow`); await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(450);
		check(`${T}: ← on a chat in a section folds that section, focus on its header (Ben, 2026-12-14)`, await page.getAttribute(`.secthead[data-section="${IDEAS}"]`, 'aria-expanded') === 'false' && (await where(C[0])).length === 0 && await page.evaluate((id) => document.activeElement?.matches(`.secthead[data-section="${id}"]`), IDEAS));
		await page.keyboard.press('ArrowRight'); await page.waitForTimeout(450); // open again
		await page.goto(base + `/#/s/${C[0]}`); await page.waitForTimeout(900); await drawer(); // the open chat is in the section too
		await page.focus(`.sectrun[data-section="${IDEAS}"][data-id="${C[0]}"] .srow`); await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(450);
		check(`${T}: ← on the open chat folds the section and hides it too, the header marked current (Ben, 2026-12-14)`, await page.getAttribute(`.secthead[data-section="${IDEAS}"]`, 'aria-expanded') === 'false' && (await where(C[0])).length === 0 && await page.evaluate((id) => document.activeElement?.matches(`.secthead.current[data-section="${id}"]`), IDEAS));
		const after = await page.evaluate((id) => { const w = document.querySelector(`.secthead-wrap[data-section="${id}"]`); return [...document.querySelectorAll('#sessions .srow')].find((r) => w.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING)?.dataset.id; }, IDEAS);
		await page.keyboard.press('Alt+ArrowDown'); await page.waitForTimeout(600);
		check(`${T}: ⌥↓ from the hidden open chat steps to the chat after its section's header`, Boolean(after) && (await page.evaluate(() => location.hash)).includes(after), after);
		await drawer(); await page.evaluate((id) => { const b = document.querySelector(`.secthead[data-section="${id}"]`); if (b.getAttribute('aria-expanded') === 'false') b.click(); }, IDEAS); await page.waitForTimeout(450); // open again

		// ⌃⇧M on the open chat: the list, then pick a section
		await page.goto(base + `/#/s/${C[3]}`); await page.waitForTimeout(900);
		await page.keyboard.press('Control+Shift+KeyM'); await page.waitForSelector('#sheet .optc', { timeout: 4000 });
		const names = await page.evaluate(() => [...document.querySelectorAll('#sheet .optc b')].map((b) => b.textContent));
		check(`${T}: ⌃⇧M lists the sections, New and Manage`, names.some((n) => n.startsWith('Ideas')) && names.includes('Chores') && names.includes('New section…') && names.includes('Manage sections…'), names.join('|'));
		await page.click('#sheet .optc:has(b:text-is("Chores"))'); await page.waitForTimeout(600);
		check(`${T}: ⌃⇧M files the open chat`, await until(async () => await secOf(C[3]) === ERR));
		await page.click('#toast button').catch(() => {}); // Undo
		check(`${T}: Undo in the toast takes it back out`, await until(async () => await secOf(C[3]) === null));

		if (!vp.phone) {
			// the row menu (right-click), then New section from what is typed
			await page.click(`.srow[data-id="${C[4]}"]`, { button: 'right' }); await page.waitForSelector('#sheet .optc');
			await page.click('#sheet .optc:has(b:text-is("Move to section…"))'); await page.waitForSelector('#sheet .kfilter');
			await page.fill('#sheet .kfilter', 'Reading list'); await page.keyboard.press('Enter'); await page.waitForTimeout(800);
			const made = (await req('GET', '/api/sections')).j.sections.find((x) => x.name === 'Reading list');
			check('desktop: a new section from the typed name, the chat filed in it', made && await secOf(C[4]) === made.id);
			// the chat settings sheet's button
			await page.goto(base + `/#/s/${C[1]}`); await page.waitForTimeout(900); await page.keyboard.press('Control+KeyM'); await page.waitForSelector('#sheet button[title^="File it in one of your sidebar sections"]', { timeout: 4000 });
			await page.click('#sheet button[title^="File it in one of your sidebar sections"]'); await page.waitForSelector('#sheet .optc:has(b:text-is("Ideas"))');
			await page.click('#sheet .optc:has(b:text-is("Ideas"))');
			check('desktop: chat settings → Section files it', await until(async () => await secOf(C[1]) === IDEAS));
			// a mouse drag of a chat onto a header
			await page.goto(base + '/'); await page.waitForSelector('.secthead'); await page.waitForTimeout(600);
			await req('PATCH', `/api/sessions/${C[1]}`, { section: null }); await until(async () => (await where(C[1])).join() === 'list'); await page.waitForFunction(() => !document.querySelector('#sessions .fold-leaving')); await page.waitForTimeout(400); // the fold's ghosts gone: nothing moves under the pointer
			const src = await page.locator(`.srow[data-id="${C[1]}"]`).boundingBox(), dst = await page.locator(`.secthead[data-section="${ERR}"]`).boundingBox();
			await page.mouse.move(src.x + 60, src.y + 20); await page.mouse.down();
			for (let i = 1; i <= 12; i++) { await page.mouse.move(src.x + 60, src.y + 20 + (dst.y + dst.height / 2 - src.y - 20) * i / 12); await page.waitForTimeout(30); }
			await page.waitForTimeout(150); await page.screenshot({ path: '/tmp/e2e-sections-drag.png' }); await page.mouse.up();
			check('desktop: a chat dragged onto a header is filed there', await until(async () => await secOf(C[1]) === ERR), String(await secOf(C[1])));
			// delete from the header menu, Undo
			await page.waitForTimeout(400);
			await page.click(`.secthead[data-section="${ERR}"]`, { button: 'right' }); await page.waitForSelector('#sheet .optc:has(b:text-is("Delete section"))');
			await page.click('#sheet .optc:has(b:text-is("Delete section"))'); await page.waitForTimeout(600);
			check('desktop: delete from the header menu; its chats go back to the list', (await heads()).indexOf(ERR) < 0 && await secOf(C[2]) === null && (await where(C[2])).join() === 'list');
			await page.click('#toast button');
			check('desktop: Undo brings the section and its chats back', await until(async () => (await heads()).includes(ERR) && await secOf(C[2]) === ERR));
			// a second page follows through the feed
			const p2 = await ctx.newPage(); await p2.goto(base + '/'); await p2.waitForSelector('.secthead'); await p2.waitForTimeout(500);
			await req('PATCH', `/api/sections/${IDEAS}`, { name: 'Ideas two' });
			await until(() => page.evaluate((s) => document.querySelector(`.secthead[data-section="${s}"] .name`)?.textContent === 'Ideas two', IDEAS)); // this page learns the new name from the feed too
			await page.click(`.srow[data-id="${C[3]}"]`, { button: 'right' }); await page.waitForSelector('#sheet .optc');
			await page.click('#sheet .optc:has(b:text-is("Move to section…"))'); await page.waitForSelector('#sheet .optc:has(b:text-is("Ideas two"))');
			await page.click('#sheet .optc:has(b:text-is("Ideas two"))');
			const synced = await until(() => p2.evaluate(([s, c]) => document.querySelector(`.secthead[data-section="${s}"] .name`)?.textContent === 'Ideas two' && Boolean(document.querySelector(`.sectrun[data-section="${s}"][data-id="${c}"]`)), [IDEAS, C[3]]), 8000);
			check('desktop: a second page follows a rename and a filing (feed sync)', synced);
			await page.screenshot({ path: `/tmp/e2e-sections-${T}-2.png` });
		} else await page.screenshot({ path: `/tmp/e2e-sections-${T}-2.png` });
		check(`${T}: no page errors`, errs.length === 0, errs.join(' | '));
		await ctx.close();
	}

	// ---- order inside a section, and sections among the pinned projects' groups (Ben, 2026-12-11)
	{
		for (const id of C) await req('PATCH', `/api/sessions/${id}`, { section: null, pinned: false });
		const O = (await req('POST', '/api/sections', { name: 'Ordered' })).j.section.id;
		for (const id of [C[0], C[1], C[2]]) await req('PATCH', `/api/sessions/${id}`, { section: O });
		const ord = async () => (await list()).sessions.filter((s) => s.section === O).sort((a, b) => a.sectOrder - b.sectOrder).map((s) => s.id);
		check('order: filings go to the bottom in turn', (await ord()).join() === [C[0], C[1], C[2]].join(), (await ord()).join());
		let r2 = await req('PUT', `/api/sections/${O}/order`, { ids: [C[2], C[0]] });
		check('order: PUT /api/sections/:id/order (the rest keep their order after)', r2.status === 200 && (await ord()).join() === [C[2], C[0], C[1]].join());
		check('order: an unknown section is a 404', (await req('PUT', '/api/sections/nosuch123/order', { ids: [] })).status === 404);
		await req('PUT', '/api/prefs', { pinnedProjects: ['sx-beta'], tab: 't' }); // C3, C4 (sx-beta, unfiled) make a pinned project group
		for (const bad of [{ keys: 'x' }, { keys: ['q:1'] }]) check(`layout ${JSON.stringify(bad)} is refused`, (await req('PUT', '/api/sections/layout', bad)).status === 400);
		r2 = await req('PUT', '/api/sections/layout', { keys: ['s:' + O, 'p:sx-beta'] });
		check('layout: saved, on GET /api/sections and the chat list', r2.status === 200 && (await req('GET', '/api/sections')).j.layout.join() === ['s:' + O, 'p:sx-beta'].join() && (await list()).sectionLayout?.[0] === 's:' + O);
		const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 } }), page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); localStorage.removeItem('sectFold'); localStorage.removeItem('projFold'); } catch {} });
		await page.goto(base + '/'); await page.waitForSelector(`.secthead[data-section="${O}"]`, { timeout: 20000 }); await page.waitForTimeout(500);
		const groupOrder = () => page.evaluate(() => [...document.querySelectorAll('#sessions .secthead, #sessions .projhead')].map((h) => (h.dataset.section ? 's:' + h.dataset.section : 'p:' + h.dataset.project)));
		const rowsOf = () => page.evaluate((o) => [...document.querySelectorAll(`#sessions .sectrun[data-section="${o}"]:not(.fold-leaving)`)].map((w) => w.dataset.id), O);
		check('page: the section sits above the pinned project, as the layout says', (await groupOrder()).filter((k) => k === 's:' + O || k === 'p:sx-beta').join() === ['s:' + O, 'p:sx-beta'].join(), (await groupOrder()).join());
		check('page: its chats in their order', (await rowsOf()).join() === [C[2], C[0], C[1]].join(), (await rowsOf()).join());
		// the row menu's Move down in the section
		await page.click(`.srow[data-id="${C[2]}"]`, { button: 'right' }); await page.waitForSelector('#sheet .optc');
		await page.click('#sheet .optc:has(b:text-is("Move down in Ordered"))'); await page.waitForTimeout(500);
		check('page: Move down in the section', (await rowsOf()).join() === [C[0], C[2], C[1]].join() && await until(async () => (await ord()).join() === [C[0], C[2], C[1]].join()), (await rowsOf()).join());
		// a mouse drag inside the section: the last row to the top
		await page.waitForFunction(() => !document.querySelector('#sessions .fold-leaving')); await page.waitForTimeout(300);
		const a = await page.locator(`.srow[data-id="${C[1]}"]`).boundingBox(), t = await page.locator(`.srow[data-id="${C[0]}"]`).boundingBox();
		await page.mouse.move(a.x + 60, a.y + a.height / 2); await page.mouse.down();
		for (let i = 1; i <= 12; i++) { await page.mouse.move(a.x + 60, a.y + a.height / 2 + (t.y + 8 - a.y - a.height / 2) * i / 12); await page.waitForTimeout(30); }
		await page.waitForTimeout(150); await page.mouse.up();
		check('page: a drag inside the section reorders it', await until(async () => (await ord()).join() === [C[1], C[0], C[2]].join()), (await ord()).join());
		check('page: and stays in the section', await secOf(C[1]) === O);
		// the project header's menu moves it among the sections (Move up: above "Ordered")
		await page.waitForTimeout(400);
		const lay0 = await groupOrder(), gi0 = lay0.indexOf('p:sx-beta'); // as drawn (the page fills in sections the saved layout does not name)
		await page.click('.projhead[data-project="sx-beta"]', { button: 'right' }); await page.waitForSelector('#sheet .optc');
		const pm = await page.evaluate(() => [...document.querySelectorAll('#sheet .optc b')].map((b) => b.textContent));
		await page.click('#sheet .optc:has(b:text-is("Move up"))').catch(() => {}); await page.waitForTimeout(600);
		const lay = await groupOrder(), gi = lay.indexOf('p:sx-beta'), si = 0, saved = (await req('GET', '/api/sections')).j.layout;
		check('page: a project header\'s Move up passes the section above it', pm.includes('Move up') && gi0 > 0 && gi === gi0 - 1 && lay[gi + 1] === lay0[gi0 - 1] && lay0[gi0 - 1].startsWith('s:'), `${pm.join('|')} / ${lay0.join()} -> ${lay.join()}`); void si;
		check('page: the move is saved as the layout', saved.join() === lay.join(), saved.join());
		// a section header dragged back above the project
		const g = await groupOrder(), sh = await page.locator(`.secthead[data-section="${O}"]`).boundingBox(), ph = await page.locator('.projhead[data-project="sx-beta"]').boundingBox();
		await page.mouse.move(sh.x + 80, sh.y + sh.height / 2); await page.mouse.down();
		for (let i = 1; i <= 12; i++) { await page.mouse.move(sh.x + 80, sh.y + sh.height / 2 + (ph.y + 4 - sh.y - sh.height / 2) * i / 12); await page.waitForTimeout(30); }
		await page.waitForTimeout(200); await page.mouse.up(); await page.waitForTimeout(600);
		const lay2 = (await req('GET', '/api/sections')).j.layout;
		check('page: a section header dragged above a project header (the one order)', lay2.indexOf('s:' + O) >= 0 && lay2.indexOf('s:' + O) < lay2.indexOf('p:sx-beta'), `${g.join()} -> ${lay2.join()}`);
		await page.screenshot({ path: '/tmp/e2e-sections-order.png' });
		check('order block: no page errors', errs.length === 0, errs.join(' | '));
		await req('PUT', '/api/prefs', { pinnedProjects: [], tab: 't' });
		await ctx.close();
	}
	await browser.close();
} catch (e) { failed++; console.log('FAIL threw', e.stack || e); }
finally { if (own) try { execFileSync('bash', [INST, 'stop', D]); } catch {} }
console.log(failed ? `${failed} failed` : 'all ok'); process.exitCode = failed ? 1 : 0;
