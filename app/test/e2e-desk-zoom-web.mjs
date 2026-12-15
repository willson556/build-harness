// Zoom on a computer (desktop/zoom.js; Ben, 2026-12-08: "zoom gesture should work on the PiP desktop on web as well as mobile") on a
// throwaway instance with a real desktop:
//   node app/test/e2e-desk-zoom-web.mjs <base> <instance dir>
// A real Chromium runs ON the desktop and logs what it receives. In the floating window on a 1280x800 computer page: Ctrl + wheel
// (what Chrome sends for a trackpad pinch) zooms about the pointer and never reaches the desktop; a click while zoomed lands on the
// desktop pixel under the pointer; a plain wheel still scrolls the desktop; the view follows the pointer into the edge band; Safari's
// gesture events zoom; the limits hold (1x-6x); the chip fits it again; view only pans with a drag and the wheel and never clicks; the
// full view zooms too, Actual size does not. Screenshots in /tmp/e2e-desk-zoom-web. Stops the desktop it made.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { SHELL_EXE, FULL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2], DIR = process.argv[3];
if (!BASE || !DIR) { console.error('usage: e2e-desk-zoom-web.mjs <base> <instance dir>'); process.exitCode = 2; throw new Error('usage'); }
const OUT = '/tmp/e2e-desk-zoom-web'; mkdirSync(OUT, { recursive: true });
let fails = 0;
const ok = (c, w) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${w}`); if (!c) fails++; };
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${j.error || ''}`); return j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = new URL(BASE).port;
const W = 800, H = 600;
const made = [];
let inner = null;
const browser = await chromium.launch({ executablePath: SHELL_EXE });
try {
	const sid = (await api('POST', '/api/sessions', { cwd: path.join(DIR, 'scratch') })).id;
	const id = (await api('POST', '/api/desktop', { label: 'e2e zoom', width: W, height: H, session: sid })).desktop.id; made.push(id);
	const xenv = { ...process.env, DISPLAY: `:${id}`, XAUTHORITY: `${process.env.XDG_RUNTIME_DIR}/build-desktops-${port}/${id}.xauth`, GDK_BACKEND: 'x11' };
	const pointer = () => { const m = /x:(\d+) y:(\d+)/.exec(String(execFileSync('xdotool', ['getmouselocation'], { env: xenv }))); return { x: Number(m[1]), y: Number(m[2]) }; };
	inner = await chromium.launch({ executablePath: FULL_EXE, headless: false, env: xenv, args: ['--window-position=0,0', `--window-size=${W},${H}`, '--no-first-run', '--disable-gpu', '--kiosk'] });
	const ip = await (await inner.newContext({ viewport: null })).newPage();
	await ip.setContent(`<body style="margin:0;height:100vh;overflow:hidden;background:#345"><script>window.L=[];for(const t of ['mousedown','mouseup','wheel'])addEventListener(t,(e)=>{L.push({t,b:e.button,dy:e.deltaY||0,ctrl:e.ctrlKey});},{passive:false});addEventListener('mousemove',(e)=>{if(e.buttons)L.push({t:'dragmove'});});</script>`);
	await sleep(1500);
	const log = () => ip.evaluate(() => window.L.splice(0));

	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await ctx.addInitScript(() => { try { localStorage.setItem('desk-float', '1'); localStorage.setItem('desk-pip', JSON.stringify({ c: 'br', w: 640 })); } catch {} });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.goto(`${BASE}/#/s/${sid}`);
	await page.waitForSelector('#deskdock.pip iframe', { timeout: 15000 });
	let f = null; for (let i = 0; i < 80 && !f; i++) { f = page.frames().find((x) => x.url().includes('/desktop/') && x.url().includes('dock=1')); if (!f) await sleep(100); }
	await f.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0, null, { timeout: 15000 });
	await sleep(600);
	await page.waitForFunction(() => document.getElementById('pipctl')?.getAttribute('aria-pressed') != null);
	if (await page.locator('#pipctl').getAttribute('aria-pressed') !== 'true') { await page.locator('#pipctl').click(); await sleep(400); }
	ok(await page.locator('#pipctl').getAttribute('aria-pressed') === 'true', 'floating window, in control');

	const frameBox = async () => page.locator('#deskdock iframe').boundingBox();
	const canvas = () => f.evaluate(() => { const r = document.querySelector('#screen canvas').getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; });
	const zoom = async () => Number(((await f.locator('#zoomchip').isVisible()) ? await f.locator('#zoomchip').textContent() : '1').replace('×', ''));
	const transform = () => f.evaluate(() => document.querySelector('#screen canvas').closest('#screen > div').style.transform);
	// the desktop pixel under page point p (from the canvas's on-screen box, zoom included)
	const deskAt = async (p) => { const fr = await frameBox(), b = await canvas(); return { x: ((p.x - fr.x - b.l) * W) / b.w, y: ((p.y - fr.y - b.t) * H) / b.h }; };
	const near = (a, b, t = 4) => Math.abs(a.x - b.x) <= t && Math.abs(a.y - b.y) <= t;
	const pinch = async (p, dy, times = 1) => { await page.mouse.move(p.x, p.y); await page.keyboard.down('Control'); for (let i = 0; i < times; i++) { await page.mouse.wheel(0, dy); await sleep(30); } await page.keyboard.up('Control'); await sleep(250); };

	let fr = await frameBox();
	const mid = { x: fr.x + fr.width * 0.4, y: fr.y + fr.height * 0.45 };
	ok(fr.width > 500, `the window is ${Math.round(fr.width)} px wide`);
	await page.mouse.move(mid.x, mid.y); await sleep(300); await log();
	const before = await deskAt(mid);
	await pinch(mid, -10, 12); // a trackpad pinch out arrives as small Ctrl + wheel steps
	let z = await zoom();
	ok(z > 1.5 && z < 6, `Ctrl + wheel zooms in (${z}×)`);
	const after = await deskAt(mid);
	ok(near(before, after, 3), `the point under the pointer stays put (${Math.round(before.x)},${Math.round(before.y)} → ${Math.round(after.x)},${Math.round(after.y)})`);
	ok(!(await log()).some((e) => e.t === 'wheel'), 'the pinch never reaches the desktop');
	ok(await page.evaluate(() => Math.round(window.visualViewport.scale * 100) === 100 && document.documentElement.style.zoom === ''), 'the app page itself is not zoomed');
	await page.screenshot({ path: `${OUT}/zoomed.png` });

	// a click while zoomed lands on the desktop pixel under the pointer
	const aim = { x: fr.x + fr.width * 0.6, y: fr.y + fr.height * 0.35 };
	const want = await deskAt(aim);
	await page.mouse.click(aim.x, aim.y); await sleep(400);
	const L = await log(), got = pointer();
	ok(L.some((e) => e.t === 'mousedown' && e.b === 0) && L.some((e) => e.t === 'mouseup'), `zoomed: a click reaches the desktop (${L.map((e) => e.t).join(',')})`);
	ok(near(got, want, 4), `zoomed: it lands on the pixel under the pointer (${got.x},${got.y} vs ${Math.round(want.x)},${Math.round(want.y)})`);
	ok(await zoom() === z, 'clicking keeps the zoom');

	// a drag while zoomed (noVNC's mouse capture on): down, moves with the button held, up, ending where the pointer is
	const d0 = { x: fr.x + fr.width * 0.45, y: fr.y + fr.height * 0.5 }, d1 = { x: d0.x + 60, y: d0.y + 30 }, wantEnd = await deskAt(d1);
	await page.mouse.move(d0.x, d0.y); await page.mouse.down(); await page.mouse.move(d1.x, d1.y, { steps: 6 }); await page.mouse.up(); await sleep(400);
	const LD = await log(), di = LD.findIndex((e) => e.t === 'mousedown'), ui = LD.findIndex((e) => e.t === 'mouseup');
	ok(di >= 0 && ui > di && LD.slice(di, ui).some((e) => e.t === 'dragmove'), `zoomed: a drag reaches the desktop (${LD.map((e) => e.t).join(',')})`);
	ok(near(pointer(), wantEnd, 4), `zoomed: the drag ends under the pointer (${JSON.stringify(pointer())} vs ${Math.round(wantEnd.x)},${Math.round(wantEnd.y)})`);
	ok(await f.evaluate(() => !document.captureElement && !(document.getElementById('noVNC_mouse_capture_elem')?.offsetWidth > 0)), 'the drag released noVNC\'s capture cover');

	// a plain wheel still scrolls the desktop, and does not zoom
	await page.mouse.move(aim.x, aim.y); await page.mouse.wheel(0, 120); await sleep(400);
	ok((await log()).some((e) => e.t === 'wheel' && e.dy > 0 && !e.ctrl), 'zoomed: a plain wheel scrolls the desktop');
	ok(await zoom() === z, 'a plain wheel does not zoom');

	// the view follows the pointer into the edge band (after it has been in the middle)
	await page.mouse.move(mid.x, mid.y); await sleep(100);
	let t0 = await transform();
	await page.mouse.move(fr.x + fr.width - 4, mid.y, { steps: 8 }); await sleep(500);
	let t1 = await transform();
	const tx = (t) => Number(/translate\((-?[\d.]+)px/.exec(t)?.[1]);
	ok(tx(t1) < tx(t0), `at the right edge the view moves to show more of the right (${tx(t0).toFixed(0)} → ${tx(t1).toFixed(0)})`);
	await page.mouse.move(mid.x, mid.y); await sleep(200);
	t0 = await transform(); await sleep(300);
	ok(await transform() === t0, 'back in the middle it stays still');

	// limits
	await pinch(mid, -25, 40);
	ok(await zoom() === 6, `it stops at 6× (${await zoom()}×)`);
	await pinch(mid, 25, 60);
	ok(await f.locator('#zoomchip').isHidden() && (await transform()) === '', 'pinching back out returns to fit (1×, chip gone)');

	// Safari's gesture events (Chrome has none: dispatched by hand, scale and position as Safari sets them)
	await f.evaluate(({ x, y }) => {
		const ev = (type, scale) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { scale, clientX: x, clientY: y }); document.querySelector('#screen canvas').dispatchEvent(e); return e; };
		ev('gesturestart', 1); ev('gesturechange', 1.5); window.__gs = ev('gesturechange', 2.5).defaultPrevented; ev('gestureend', 2.5);
	}, { x: 200, y: 150 });
	await sleep(200);
	z = await zoom();
	ok(z >= 2.4 && z <= 2.6, `Safari's pinch (gesture events) zooms (${z}×)`);
	ok(await f.evaluate(() => window.__gs), 'and never zooms the page (default prevented)');

	// the chip fits it again
	await f.locator('#zoomchip').click(); await sleep(250);
	ok(await f.locator('#zoomchip').isHidden() && (await transform()) === '', 'the zoom chip fits it again');
	await log();

	// view only: a drag and the wheel move the zoomed view; nothing reaches the desktop
	await page.locator('#pipctl').click(); await sleep(400);
	ok(await page.locator('#pipctl').getAttribute('aria-pressed') === 'false', 'view only');
	await pinch(mid, -10, 15);
	ok(await zoom() > 1.5, 'view only: Ctrl + wheel zooms too');
	t0 = await transform();
	await page.mouse.move(mid.x, mid.y); await page.mouse.down(); await page.mouse.move(mid.x + 80, mid.y + 40, { steps: 6 }); await page.mouse.up(); await sleep(200);
	t1 = await transform();
	ok(t1 !== t0, `view only: a drag moves the view (${t0} → ${t1})`);
	await page.mouse.wheel(0, 80); await sleep(200);
	ok(await transform() !== t1, 'view only: the wheel moves the view');
	ok((await log()).length === 0, 'view only: nothing reaches the desktop');
	await f.locator('#zoomchip').click(); await sleep(200);
	await page.locator('#pipctl').click(); await sleep(300);

	// unzoomed, events go straight through as before (Ctrl + wheel aside)
	const plain = { x: fr.x + fr.width * 0.3, y: fr.y + fr.height * 0.7 }, wantPlain = await deskAt(plain);
	await page.mouse.click(plain.x, plain.y); await sleep(400);
	ok(near(pointer(), wantPlain, 3) && (await log()).some((e) => e.t === 'mousedown'), 'unzoomed: a click lands as before');
	await ctx.close();

	/* the full view zooms too; Actual size does not */
	const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await ctx2.addInitScript((i) => { try { localStorage.setItem(`desk-size-${i}`, 'fit'); } catch {} }, id);
	const p2 = await ctx2.newPage();
	p2.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await p2.goto(`${BASE}/#/desk/${id}`);
	let g = null; for (let i = 0; i < 80 && !g; i++) { g = p2.frames().find((x) => x.url().includes('/desktop/') && !x.url().includes('dock=1')); if (!g) await sleep(100); }
	await g.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0, null, { timeout: 15000 });
	await sleep(500);
	const sb = await g.locator('#screen').boundingBox(), fo = await p2.locator('#deskview iframe').boundingBox();
	const c2 = { x: fo.x + sb.x + sb.width / 2, y: fo.y + sb.y + sb.height / 2 };
	await p2.mouse.move(c2.x, c2.y); await p2.keyboard.down('Control'); for (let i = 0; i < 10; i++) await p2.mouse.wheel(0, -10); await p2.keyboard.up('Control'); await sleep(250);
	ok(await g.locator('#zoomchip').isVisible(), `full view: Ctrl + wheel zooms (${await g.locator('#zoomchip').textContent().catch(() => '?')})`);
	await p2.screenshot({ path: `${OUT}/full-zoomed.png` });
	await g.locator('#fit').click(); await sleep(400); // fit → actual
	ok(await g.locator('#zoomchip').isHidden(), 'Actual size drops the zoom');
	await p2.mouse.move(c2.x, c2.y); await p2.keyboard.down('Control'); for (let i = 0; i < 10; i++) await p2.mouse.wheel(0, -10); await p2.keyboard.up('Control'); await sleep(250);
	ok(await g.locator('#zoomchip').isHidden(), 'Actual size: Ctrl + wheel does not zoom');
	await ctx2.close();
} catch (e) { console.log('FAIL', e.stack || e.message); fails++; }
finally {
	await inner?.close().catch(() => {});
	for (const i of made) await api('DELETE', `/api/desktop/${i}`).catch(() => {});
	await browser.close();
}
console.log(fails ? `${fails} failed` : 'all ok');
process.exitCode = fails ? 1 : 0;
