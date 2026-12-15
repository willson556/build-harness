// The swipe that shows the chat list works in every view (Ben, 2026-11-30, task board), on a throwaway instance:
//   node app/test/e2e-swipe-views.mjs <base>
// Phone (393 px, touch): in the chat list (#/), Board, Jobs, Terminal, Agents and Desktops views a swipe in from the left edge
// opens the drawer, and a swipe left on it closes it. In the framed views (Terminal, Agents, Desktops) only a stroke from the edge
// strip counts: a rightward stroke from the middle, a still tap on the edge and a vertical stroke from the edge leave the drawer
// shut, and the terminal still takes typing afterwards. Desktop (1280 px): with the sidebar hidden, a two-finger sideways trackpad
// swipe (wheel deltaX) brings it back from the chat list and from inside the terminal frame; a vertical scroll does not; the leftward
// one over the sidebar hides it; a block scrolled back to its start in the same gesture does not count; a sideways scroll inside the
// remote desktop stays the remote's; a touch screen at desktop width brings it back with the edge swipe and hides it with a swipe left.
// In a frame, a claimed swipe sends the frame a touchcancel and never its touchend (no stray click on a remote desktop). Closes every terminal it made.
import { chromium } from 'playwright';
import os from 'node:os';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2];
if (!BASE) { console.error('usage: e2e-swipe-views.mjs <base>'); process.exit(2); }
const EXE = SHELL_EXE; // lib/chrome-path.mjs: the Playwright cache can be gone
const browser = await chromium.launch({ executablePath: EXE });
let fails = 0;
const ok = (cond, what, d = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${d ? '  · ' + d : ''}`); if (!cond) fails++; };
const api = (m, p) => fetch(BASE + p, { method: m }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const line = (x0, y0, x1, y1, n = 12) => Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]);
const touch = async (cdp, pts) => { const s = (t, p) => cdp.send('Input.dispatchTouchEvent', { type: t, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] }); await s('touchStart', pts[0]); for (const p of pts.slice(1)) { await s('touchMove', p); await sleep(16); } await s('touchEnd', null); };
const frameOf = async (page, part) => { for (let i = 0; i < 80; i++) { const f = page.frames().find((x) => x.url().includes(part)); if (f) return f; await sleep(100); } throw new Error(`no ${part} frame`); };
const before = new Set((await api('GET', '/api/term')).terms.map((t) => t.name));

try {
	// ---------- phone ----------
	{
		const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
		const page = await ctx.newPage(); const cdp = await ctx.newCDPSession(page);
		page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
		const open = () => page.evaluate(() => document.getElementById('app').classList.contains('drawer-open'));
		const shut = async () => { if (await open()) { await touch(cdp, line(300, 400, 20, 400)); await sleep(500); } if (await open()) await page.evaluate(() => { document.getElementById('app').classList.remove('drawer-open'); }); await sleep(250); };
		const edge = async (y = 420) => { await touch(cdp, line(8, y, 300, y)); await sleep(600); return open(); };
		await page.goto(`${BASE}/#/`); await sleep(1500);
		for (const [hash, name, sel] of [['#/', 'chat list', '#chat'], ['#/board', 'Board', '#board'], ['#/jobs', 'Jobs', '#jobs']]) {
			await page.evaluate((h) => { location.hash = h; }, hash); await sleep(700); await shut();
			ok(!(await open()), `phone ${name}: drawer shut to start`);
			ok(await edge(), `phone ${name}: edge swipe opens the chat list`, sel);
			await touch(cdp, line(300, 400, 20, 400)); await sleep(500);
			ok(!(await open()), `phone ${name}: swipe left closes it`);
		}
		// Terminal
		await page.evaluate(() => { location.hash = '#/term'; }); const tf = await frameOf(page, '/terminal/');
		await tf.waitForFunction(() => typeof T !== 'undefined' && T.cid, null, { timeout: 10000 }); await sleep(500); await shut();
		ok(await page.locator('#termview').isVisible(), 'phone Terminal: terminal view shown');
		const tmoves = () => tf.evaluate(() => window.__mv || 0);
		await tf.evaluate(() => { window.__mv = 0; window.__ends = []; addEventListener('touchmove', () => { window.__mv++; }); for (const t of ['touchend', 'touchcancel']) addEventListener(t, () => window.__ends.push(t)); }); // bubbling: what the terminal's own handlers would see
		await touch(cdp, line(150, 420, 380, 420)); await sleep(500);
		ok(!(await open()), 'phone Terminal: a rightward stroke from the middle stays in the terminal');
		await touch(cdp, line(8, 600, 8, 300)); await sleep(500);
		ok(!(await open()), 'phone Terminal: a vertical stroke from the edge (a scroll) stays in the terminal');
		await touch(cdp, [[8, 420]]); await sleep(500);
		ok(!(await open()), 'phone Terminal: a still tap on the edge stays in the terminal');
		await tf.evaluate(() => { window.__mv = 0; window.__ends = []; });
		ok(await edge(), 'phone Terminal: edge swipe opens the chat list over the terminal');
		const seen = await tmoves(), ends = await tf.evaluate(() => window.__ends.join(','));
		ok(seen === 0, 'phone Terminal: a fast swipe is claimed on its first move', `${seen} of 12 moves reached the terminal`);
		ok(ends === 'touchcancel', 'phone Terminal: the terminal is told the touch was cancelled and never sees the lift', ends);
		await touch(cdp, line(300, 400, 20, 400)); await sleep(500);
		await tf.evaluate(() => { window.__mv = 0; window.__ends = []; });
		await touch(cdp, line(6, 420, 6 + 96, 420, 32)); await sleep(600); // a slow finger: 3 px a move
		const slow = await tmoves();
		ok(await open(), 'phone Terminal: a slow edge swipe opens the chat list too');
		ok(slow <= 5, 'phone Terminal: a slow swipe lets only its first few px through to the terminal', `${slow} of 32`);
		await touch(cdp, line(300, 400, 20, 400)); await sleep(500);
		ok(!(await open()), 'phone Terminal: swipe left closes it');
		await tf.evaluate(() => term.focus()); await page.keyboard.type('echo swipe-$((40+2))'); await page.keyboard.press('Enter');
		let typed = false; for (let i = 0; i < 40 && !typed; i++) { await sleep(150); typed = /swipe-42/.test(await tf.evaluate(() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i)?.translateToString(true) || ''); return o.join('\n'); })); }
		ok(typed, 'phone Terminal: typing still reaches the shell after the swipes');
		await tf.evaluate(() => { window.__mv = 0; }); await touch(cdp, line(8, 420, 8 + 10, 420 + 200)); await sleep(300);
		ok(!(await open()) && (await tmoves()) >= 10, 'phone Terminal: a mostly vertical stroke from the edge reaches the terminal in full', String(await tmoves()));
		// Agents
		await page.evaluate(() => { location.hash = '#/viz'; }); await frameOf(page, '/viz/'); await sleep(2500); await shut();
		ok(await page.locator('#vizview').isVisible(), 'phone Agents: agents view shown');
		await touch(cdp, line(150, 420, 380, 420)); await sleep(500);
		ok(!(await open()), 'phone Agents: a drag on the map from the middle stays on the map');
		ok(await edge(), 'phone Agents: edge swipe opens the chat list over the agents view');
		await touch(cdp, line(300, 400, 20, 400)); await sleep(500);
		ok(!(await open()), 'phone Agents: swipe left closes it');
		// Desktops
		await page.evaluate(() => { location.hash = '#/desk'; }); await frameOf(page, '/desktop/'); await sleep(1500); await shut();
		ok(await page.locator('#deskview').isVisible(), 'phone Desktops: desktops view shown');
		ok(await edge(), 'phone Desktops: edge swipe opens the chat list over the desktops view');
		// a frame that reloads is hooked again
		await shut(); await page.evaluate(() => { location.hash = '#/term'; }); await sleep(500); await shut();
		await page.evaluate(() => document.querySelector('#termview iframe').contentWindow.location.reload());
		const tf2 = await frameOf(page, '/terminal/'); await sleep(300); await tf2.waitForFunction(() => typeof T !== 'undefined' && T.cid, null, { timeout: 10000 }); await sleep(300);
		ok(await edge(), 'phone Terminal: still works after the terminal frame reloads');
		await ctx.close();
	}
	// ---------- desktop (trackpad) ----------
	{
		const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
		await ctx.addInitScript(() => { try { localStorage.setItem('sidebar-hidden', '1'); } catch {} });
		const page = await ctx.newPage();
		page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
		const hidden = () => page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'));
		const swipe = async (x, y, dx, dy = 0, n = 8) => { await page.mouse.move(x, y); for (let i = 0; i < n; i++) { await page.mouse.wheel(dx, dy); await sleep(16); } await sleep(400); };
		await page.goto(`${BASE}/#/`); await sleep(1500);
		ok(await hidden(), 'desktop: sidebar starts hidden');
		await swipe(700, 400, 0, 40);
		ok(await hidden(), 'desktop chat list: a vertical scroll leaves it hidden');
		await swipe(700, 400, -40);
		ok(!(await hidden()), 'desktop chat list: two-finger swipe right shows the sidebar');
		await swipe(700, 400, 40);
		ok(!(await hidden()), 'desktop: a leftward swipe over the chat (not the sidebar) leaves it shown');
		await swipe(120, 400, 40);
		ok(await hidden(), 'desktop: a leftward swipe over the sidebar hides it');
		await page.evaluate(() => { const d = document.createElement('div'); d.id = 'wideblock'; d.style.cssText = 'position:fixed;left:400px;top:300px;width:400px;height:120px;overflow-x:auto;z-index:99;background:#333'; d.innerHTML = '<div style="width:3000px;height:100px"></div>'; document.body.append(d); d.scrollLeft = 120; });
		await swipe(600, 360, -40);
		ok(await hidden(), 'desktop: scrolling a wide block back to its start (past it in one gesture) leaves the sidebar hidden', String(await page.evaluate(() => document.getElementById('wideblock').scrollLeft)));
		await sleep(400); await swipe(600, 360, -40);
		ok(!(await hidden()), 'desktop: the next swipe right on that block, now at its start, shows the sidebar');
		await page.evaluate(() => { document.getElementById('wideblock').remove(); document.getElementById('app').classList.add('side-hidden'); });
		await page.evaluate(() => { location.hash = '#/term'; }); const tf = await frameOf(page, '/terminal/');
		await tf.waitForFunction(() => typeof T !== 'undefined' && T.cid, null, { timeout: 10000 }); await sleep(500);
		ok(await hidden(), 'desktop Terminal: sidebar still hidden');
		await swipe(700, 400, 0, 40);
		ok(await hidden(), 'desktop Terminal: scrolling the terminal leaves it hidden');
		await swipe(700, 400, -40);
		ok(!(await hidden()), 'desktop Terminal: two-finger swipe right inside the terminal shows the sidebar');
		await page.evaluate(() => document.getElementById('app').classList.add('side-hidden')); await sleep(300); // hidden again for the next view
		await page.evaluate(() => { location.hash = '#/viz'; }); await frameOf(page, '/viz/'); await sleep(2000);
		await swipe(700, 400, -40);
		ok(!(await hidden()), 'desktop Agents: two-finger swipe right inside the agents view shows the sidebar');
		await page.evaluate(() => document.getElementById('app').classList.add('side-hidden'));
		await page.evaluate(() => { location.hash = '#/desk'; }); await frameOf(page, '/desktop/'); await sleep(1500);
		await swipe(700, 400, -40);
		ok(await hidden(), 'desktop Desktops: a sideways scroll inside the remote desktop stays the remote\'s (sidebar stays hidden)');
		await ctx.close();
	}
	// ---------- desktop width with a touch screen ----------
	{
		const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
		await ctx.addInitScript(() => { try { localStorage.setItem('sidebar-hidden', '1'); } catch {} });
		const page = await ctx.newPage(); const cdp = await ctx.newCDPSession(page);
		const hidden = () => page.evaluate(() => document.getElementById('app').classList.contains('side-hidden'));
		await page.goto(`${BASE}/#/term`); const tf = await frameOf(page, '/terminal/');
		await tf.waitForFunction(() => typeof T !== 'undefined' && T.cid, null, { timeout: 10000 }); await sleep(500);
		await touch(cdp, line(200, 400, 500, 400)); await sleep(400);
		ok(await hidden(), 'touch desktop Terminal: a stroke from the middle leaves the sidebar hidden');
		await touch(cdp, line(8, 400, 300, 400)); await sleep(400);
		ok(!(await hidden()), 'touch desktop Terminal: edge swipe brings the sidebar back');
		await touch(cdp, line(200, 300, 200, 600)); await sleep(400);
		ok(!(await hidden()), 'touch desktop: a vertical stroke on the sidebar leaves it shown');
		await touch(cdp, line(250, 400, 20, 400)); await sleep(400);
		ok(await hidden(), 'touch desktop: a swipe left on the sidebar hides it');
		await ctx.close();
	}
} finally {
	for (const t of (await api('GET', '/api/term')).terms) if (!before.has(t.name)) await fetch(`${BASE}/api/term/${t.name}`, { method: 'DELETE' });
	await browser.close();
}
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exitCode = fails ? 1 : 0;
