// node test/e2e-group-more.mjs [<base> <instance dir>]
// One Show more / Show less for every sidebar group (js/group-more.js; Ben, 2026-12-18: "Make it so I can view more or less in a pinned
// section or project. Try to unify the behavior of the sections with projects."), end to end on a THROWAWAY instance (started here when
// no base is given). Twelve pinned chats, a pinned project with twelve chats and a section with twelve, on desktop and phone: each group
// shows 8 and "Show 4 more of 4"; that shows all 12 and only "Show less"; that goes back to 8. The count is kept across a reload (per
// device, localStorage groupShow). The open chat is never hidden by the limit: opening the 12th pinned chat shows the Pinned chats down
// to it, and a chat pinned from its menu past the limit still shows. The three footers are the same element (div.grpmore).
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-group-more.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: b && JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => null) }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(100); } }

try {
	const dir = (n) => { const d = `${D}/${n}`; mkdirSync(d, { recursive: true }); return d; };
	const A = dir('gm-pins'), B = dir('gm-proj'), C = dir('gm-sect');
	const mk = async (cwd) => (await req('POST', '/api/sessions', { cwd, account: 'personal' })).j.status.id;
	const P = [], Q = [], R = [];
	for (let i = 0; i < 12; i++) { P.push(await mk(A)); Q.push(await mk(B)); R.push(await mk(C)); }
	for (const id of P) await req('PATCH', `/api/sessions/${id}`, { pinned: true });
	await req('PUT', '/api/pins', { ids: P }); // a known pinned order: P[0] first, P[11] last
	await req('PUT', '/api/prefs', { pinnedProjects: ['gm-proj'], tab: 't' });
	const X = (await req('POST', '/api/sections', { name: 'Lots' })).j.section.id;
	for (const id of R) await req('PATCH', `/api/sessions/${id}`, { section: X });
	const G = [
		{ name: 'Pinned', rows: '#sessions .srow-wrap.pin:not(.sectrun)', foot: '#sessions .grpmore.pinmore' },
		{ name: 'the project', rows: '#sessions .srow-wrap.projrun[data-project="gm-proj"]', foot: '#sessions .grpmore.projmore[data-project="gm-proj"]:not(.sectmore)' },
		{ name: 'the section', rows: `#sessions .srow-wrap.sectrun[data-section="${X}"]`, foot: `#sessions .grpmore.sectmore[data-section="${X}"]` },
	];
	const browser = await launch();
	for (const vp of [{ width: 1300, height: 900, tag: 'desktop', phone: false }, { width: 390, height: 844, tag: 'phone', phone: true }]) {
		const T = vp.tag;
		const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, ...(vp.phone ? { isMobile: true, hasTouch: true } : {}) });
		const page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); if (!sessionStorage.getItem('gminit')) { sessionStorage.setItem('gminit', '1'); localStorage.removeItem('groupShow'); } } catch {} });
		await page.goto(base + '/'); await page.waitForSelector('#sessions .secthead', { timeout: 20000 }); await sleep(600);
		const drawer = async () => { if (vp.phone && !(await page.evaluate(() => document.querySelector('.drawer-open') !== null))) { await page.tap('#menu'); await sleep(500); } };
		await drawer();
		const state = (g) => page.evaluate(({ rows, foot }) => { const f = document.querySelector(foot); return { n: document.querySelectorAll(`${rows}:not(.fold-leaving)`).length, more: f?.querySelector('.gm-more')?.textContent || null, less: f?.querySelector('.gm-less')?.textContent || null }; }, g);
		const press = async (g, cls) => { await page.evaluate(({ foot, cls }) => document.querySelector(`${foot} .${cls}`).click(), { foot: g.foot, cls }); await sleep(450); };
		for (const g of G) {
			let s = await state(g);
			check(`${T}: ${g.name} shows 8 and "Show 4 more of 4", no Show less`, s.n === 8 && s.more === 'Show 4 more of 4' && s.less === null, JSON.stringify(s));
			await press(g, 'gm-more'); s = await until(async () => { const v = await state(g); return v.n === 12 ? v : null; }) || await state(g);
			check(`${T}: ${g.name}: Show more shows all 12, then only "Show less"`, s.n === 12 && s.more === null && s.less === 'Show less', JSON.stringify(s));
		}
		await page.reload(); await page.waitForSelector('#sessions .secthead', { timeout: 20000 }); await sleep(600); await drawer();
		for (const g of G) { const s = await state(g); check(`${T}: ${g.name} still shows 12 after a reload (per device)`, s.n === 12 && s.less === 'Show less', JSON.stringify(s)); }
		for (const g of G) {
			await press(g, 'gm-less'); const s = await until(async () => { const v = await state(g); return v.n === 8 ? v : null; }) || await state(g);
			check(`${T}: ${g.name}: Show less goes back to 8 with Show more`, s.n === 8 && s.more === 'Show 4 more of 4' && s.less === null, JSON.stringify(s));
		}
		const same = await page.evaluate((fs) => fs.map((f) => { const e = document.querySelector(f); return e && `${e.tagName}.${[...e.classList].filter((c) => c === 'grpmore').join('')}|${e.querySelector('.gm-more')?.className}`; }), G.map((g) => g.foot));
		check(`${T}: the three footers are one kind of element`, same.every((x) => x && x === same[0]), JSON.stringify(same));
		// the open chat past the limit: the Pinned chats show down to it
		await page.goto(base + `/#/s/${P[11]}`); await sleep(1200); await drawer();
		const s = await state(G[0]);
		const cur = await page.evaluate((id) => Boolean(document.querySelector(`#sessions .srow-wrap.pin[data-id="${id}"]`)), P[11]);
		check(`${T}: opening the 12th pinned chat shows the Pinned chats down to it`, cur && s.n === 12, JSON.stringify({ ...s, cur }));
		if (!vp.phone) { // a chat pinned from its menu goes last, past the limit: it still shows (the Pinned count grows to it)
			await page.goto(base + '/'); await sleep(900);
			await page.evaluate(() => { localStorage.removeItem('groupShow'); }); await page.reload(); await page.waitForSelector('#sessions .secthead', { timeout: 20000 }); await sleep(600);
			const before = await state(G[0]), qid = await page.evaluate(() => document.querySelector('#sessions .srow-wrap.projrun[data-project="gm-proj"]')?.dataset.id);
			await page.click(`#sessions .srow[data-id="${qid}"]`, { button: 'right' }); await page.waitForSelector('#sheet .optc');
			await page.click('#sheet .optc:has(b:text-is("Pin"))');
			const shownNew = await until(() => page.evaluate((id) => Boolean(document.querySelector(`#sessions .srow-wrap.pin[data-id="${id}"]`)), qid), 5000);
			const after = await state(G[0]);
			check(`${T}: pinning a 13th chat from its menu shows it under Pinned, not behind Show more`, before.n === 8 && shownNew && after.n === 13 && after.less === 'Show less', JSON.stringify({ before, after, shownNew }));
			await req('PATCH', `/api/sessions/${qid}`, { pinned: false });
		}
		check(`${T}: no page errors`, !errs.length, errs.join(' | '));
		await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/group-more-${T}.png` }).catch(() => {});
		await ctx.close();
	}
	await browser.close();
} catch (e) { failed++; console.log('FAIL threw', e.stack || e.message); }
finally { if (own) try { execFileSync('bash', [INST, 'stop', D], { stdio: 'ignore' }); } catch {} }
console.log(failed ? `${failed} failed` : 'all ok'); process.exitCode = failed ? 1 : 0;
