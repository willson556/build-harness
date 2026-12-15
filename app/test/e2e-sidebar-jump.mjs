// The sidebar's jump buttons (js/sidebar-jump.js; Ben, 2026-12-14), end to end on a THROWAWAY instance (started here when no base is
// given): 30 chats, the list the server sends rewritten so three near the end are unread. Desktop and phone (drawer open):
// at the top the round "to the top" button is hidden and the quiet unread pill shows 3; each press brings the next unread row into
// view (focused) and the count drops, then the pill goes; scrolled down, the top button shows, looks like the transcript's .jump
// (38 px circle, accent outline), and takes the list back to the top.
//   node test/e2e-sidebar-jump.mjs [<base> <instance dir>]
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch } from './lib/browser.mjs';
const INST = new URL('./instance.sh', import.meta.url).pathname;
let [base, D] = process.argv.slice(2); const own = !base;
if (own) { const out = execFileSync('bash', [INST, 'start'], { encoding: 'utf8' }); base = /BASE=(\S+)/.exec(out)?.[1]; D = /\bD=(\S+)/.exec(out)?.[1]; }
if (!base || !D) { console.error('usage: e2e-sidebar-jump.mjs [<base> <instance dir>]'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: b && JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => null) }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(100); } }

try {
	const A = `${D}/sj-chats`; mkdirSync(A, { recursive: true });
	const ids = []; for (let i = 0; i < 30; i++) ids.push((await req('POST', '/api/sessions', { cwd: A, account: 'personal' })).j.status.id);
	const T0 = Date.now() - 3600_000, at = new Map(ids.map((id, i) => [id, T0 - i * 60_000])); // the i-th chat i minutes older: a fixed order
	const UNREAD = new Set([ids[22], ids[25], ids[28]]);
	const browser = await launch();
	for (const vp of [{ width: 1300, height: 700, tag: 'desktop', phone: false }, { width: 390, height: 700, tag: 'phone', phone: true }]) {
		const T = vp.tag;
		const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, ...(vp.phone ? { isMobile: true, hasTouch: true } : {}) });
		const page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
		await page.addInitScript(() => { try { localStorage.setItem('prefetch', '0'); } catch {} });
		await page.route(/\/api\/sessions(\?|$)/, async (r) => {
			if (r.request().method() !== 'GET') return r.continue();
			const res = await r.fetch(), d = await res.json();
			d.sessions = d.sessions.filter((s) => at.has(s.id));
			for (const s of d.sessions) Object.assign(s, { last: at.get(s.id), state: 'idle', unread: UNREAD.has(s.id), asks: 0, bg: 0 });
			d.sessions.sort((x, y) => y.last - x.last);
			r.fulfill({ response: res, json: d });
		});
		await page.goto(base + '/'); await page.waitForSelector('#sessions .srow', { timeout: 20000 }); await sleep(600);
		if (vp.phone && !(await page.evaluate(() => document.querySelector('.drawer-open') !== null))) { await page.tap('#menu'); await sleep(500); }
		const st = () => page.evaluate(() => { const t = document.querySelector('.sjump'), u = document.querySelector('.sunread'), l = document.getElementById('sessions'); return { top: t && !t.hidden, un: u && !u.hidden, n: u?.querySelector('.sun-n')?.textContent, y: l.scrollTop, focus: document.activeElement?.closest?.('.srow-wrap')?.dataset.id || null }; });
		const inView = (id) => page.evaluate((id) => { const r = document.querySelector(`#sessions .srow-wrap[data-id="${id}"] .srow`)?.getBoundingClientRect(), b = document.getElementById('sessions').getBoundingClientRect(); return Boolean(r) && r.top >= b.top - 1 && r.bottom <= b.bottom + 1; }, id);
		let s = await st();
		check(`${T}: at the top, no "to the top" button`, s.top === false, JSON.stringify(s));
		check(`${T}: the unread pill shows 3 below`, s.un === true && s.n === '3', JSON.stringify(s));
		const look = await page.evaluate(() => { const b = document.querySelector('.sunread'), c = getComputedStyle(b); return { h: b.getBoundingClientRect().height, label: b.getAttribute('aria-label') }; });
		check(`${T}: the pill is small and says what it does`, look.h <= 30 && /Next unread chat \(3 below\)/.test(look.label || ''), JSON.stringify(look));
		// each press: the first unread row below the view comes into view, focused, and the count drops (near the end of the list the
		// last one may come into view with the one before it: then the pill goes a press early, which is right)
		let presses = 0;
		for (let k = 0; k < 3; k++) {
			const before = await st(); if (!before.un) break;
			const target = await page.evaluate((ids) => { const b = document.getElementById('sessions').getBoundingClientRect(); return ids.find((id) => { const r = document.querySelector(`#sessions .srow-wrap[data-id="${id}"] .srow`)?.getBoundingClientRect(); return r && r.bottom > b.bottom + 1; }); }, [...UNREAD]);
			await page.click('.sunread'); presses++; await until(() => inView(target));
			if (k === 0) await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/sidebar-jump-${T}-both.png` }).catch(() => {});
			s = await until(async () => { const v = await st(); return v.focus === target && (!v.un || Number(v.n) < Number(before.n)) ? v : null; }) || await st();
			check(`${T}: press ${k + 1} brings the next unread chat into view, focused, and the count drops`, await inView(target) && s.focus === target && (!s.un || Number(s.n) < Number(before.n)), JSON.stringify({ ...s, target, before, u: [...UNREAD].map((x) => x.slice(0, 8)), inv: await inView(target) }));
		}
		s = await st();
		check(`${T}: after ${presses} presses every unread chat has been shown and the pill is gone`, !s.un && presses >= 2 && await inView(ids[28]), JSON.stringify(s));
		s = await until(async () => { const v = await st(); return v.top ? v : null; }) || await st();
		check(`${T}: scrolled down, the "to the top" button shows`, s.top === true && s.y > 0, JSON.stringify(s));
		const tl = await page.evaluate(() => { const b = document.querySelector('.sjump'), c = getComputedStyle(b), j = document.getElementById('jump'); const r = b.getBoundingClientRect(), side = document.getElementById('sessions').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), round: c.borderRadius, bc: c.borderTopColor, jc: getComputedStyle(j).borderTopColor, mid: Math.abs((r.left + r.right) / 2 - (side.left + side.right) / 2) < 3 }; });
		check(`${T}: it looks like the transcript's jump button (38 px circle, accent outline, centred)`, tl.w === 38 && tl.h === 38 && tl.round === '50%' && tl.bc === tl.jc && tl.mid, JSON.stringify(tl));
		await page.click('.sjump');
		s = await until(async () => { const v = await st(); return v.y === 0 && !v.top ? v : null; }) || await st();
		check(`${T}: it takes the list back to the top and hides`, s.y === 0 && s.top === false, JSON.stringify(s));
		check(`${T}: back at the top, the pill counts all 3 again`, s.un === true && s.n === '3', JSON.stringify(s));
		check(`${T}: no page errors`, !errs.length, errs.join(' | '));
		await page.screenshot({ path: `${process.env.SMOKE_TMP || '/tmp'}/sidebar-jump-${T}.png` }).catch(() => {});
		await ctx.close();
	}
	await browser.close();
} catch (e) { failed++; console.log('FAIL threw', e.stack || e.message); }
finally { if (own) try { execFileSync('bash', [INST, 'stop', D], { stdio: 'ignore' }); } catch {} }
console.log(failed ? `${failed} failed` : 'all ok'); process.exitCode = failed ? 1 : 0;
