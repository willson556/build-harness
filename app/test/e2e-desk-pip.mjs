// The floating desktop (picture in picture; Ben, 2026-12-07) on a throwaway instance with a real desktop:
//   node app/test/e2e-desk-pip.mjs <base> <instance dir>
// A chat's desktop docked in the chat floats over it from the dock bar's button; the window takes the desktop's shape (no black bars:
// the picture fills the frame), sits under the header and above the message box, drags anywhere and snaps to the nearest corner,
// resizes from its grip (shape kept), remembers corner and size after a reload, takes control from its own button (a click lands on
// the X display), docks again, and opens the full view, whose picture-in-picture button brings it back floating. Phone: a smaller
// window, and a touch drag moves it and snaps it; dragged sideways it never opens the sidebar or the files pane. Screenshots in /tmp/e2e-desk-pip. Stops the desktop it made.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2], D = process.argv[3];
if (!BASE || !D) { console.error('usage: e2e-desk-pip.mjs <base> <instance dir>'); process.exitCode = 2; throw new Error('usage'); }
const OUT = '/tmp/e2e-desk-pip'; mkdirSync(OUT, { recursive: true });
let fails = 0;
const ok = (c, w) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${w}`); if (!c) fails++; };
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${j.error || ''}`); return j; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = new URL(BASE).port;
const xenv = (id) => ({ PATH: process.env.PATH, DISPLAY: `:${id}`, XAUTHORITY: `${process.env.XDG_RUNTIME_DIR}/build-desktops-${port}/${id}.xauth` });
const mouse = (id) => String(execFileSync('xdotool', ['getmouselocation'], { env: xenv(id) }));
const near = (a, b, d = 3) => Math.abs(a - b) <= d;
const W = 1024, H = 600; // not 16:10, so the window has to learn the shape from the desktop
const made = [];
const browser = await chromium.launch({ executablePath: SHELL_EXE });
const frameOf = async (page) => { for (let i = 0; i < 80; i++) { const f = page.frames().find((x) => x.url().includes('/desktop/') && x.url().includes('dock=1')); if (f) return f; await sleep(100); } throw new Error('no dock frame'); };
const connected = (f) => f.waitForFunction(() => document.querySelector('#screen canvas')?.width > 0, null, { timeout: 15000 });
// the picture inside the floating frame against the frame itself: no empty band on any side
async function bars(page) {
	const f = await frameOf(page);
	const [fr, sc, cv] = await Promise.all([page.locator('#deskdock iframe').boundingBox(), f.locator('#screen').boundingBox(), f.locator('#screen canvas').first().boundingBox()]);
	return { fr, sc, cv, none: near(cv.width, sc.width, 2) && near(cv.height, sc.height, 2) && near(sc.width, fr.width, 1) && near(sc.height, fr.height, 1) };
}
async function geo(page) {
	return page.evaluate(() => {
		const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
		return { dock: r('deskdock'), chat: r('chat'), top: r('top'), comp: r('composer'), frame: (() => { const b = document.querySelector('#deskdock iframe').getBoundingClientRect(); return { w: b.width, h: b.height }; })(), saved: localStorage.getItem('desk-pip'), cls: document.getElementById('chat').className };
	});
}
try {
	const sid = (await api('POST', '/api/sessions', { cwd: path.join(D, 'scratch') })).id;
	const id = (await api('POST', '/api/desktop', { label: 'e2e pip', width: W, height: H, session: sid })).desktop.id; made.push(id);

	/* ---------- a computer ---------- */
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => { console.log('pageerror', e.message); fails++; });
	await page.goto(`${BASE}/#/s/${sid}`);
	await page.waitForSelector('#deskdock:not([hidden]) iframe', { timeout: 15000 });
	let f = await frameOf(page); await connected(f);
	ok(await f.locator('#dockfloat').isVisible(), 'the dock bar has a float button');
	await f.locator('#dockfloat').click();
	await page.waitForSelector('#deskdock.pip', { timeout: 5000 }).catch(() => {});
	await sleep(600);
	let g = await geo(page);
	ok(/\bdock-float\b/.test(g.cls) && !/\bdock-side\b/.test(g.cls), 'floating: the chat is not split');
	ok(await f.locator('#bar').isHidden(), 'the desktop page hides its own bar while floating');
	ok(near(g.frame.h / g.frame.w, H / W, 0.01), `the window takes the desktop's shape (${g.frame.w}x${g.frame.h} for ${W}x${H})`);
	let b = await bars(page);
	ok(b.none, `no black bars: the picture fills the frame (frame ${b.fr.width}x${b.fr.height}, picture ${b.cv.width.toFixed(1)}x${b.cv.height.toFixed(1)})`);
	ok(near(g.dock.r, g.chat.r - 8, 2) && near(g.dock.b, g.comp.y - 8, 2), 'it starts in the bottom right corner, above the message box');
	ok(near(g.dock.w, 360, 2), `a computer's window is 360 px wide (${g.dock.w})`);
	await page.screenshot({ path: `${OUT}/pip-computer-br.png` });

	// drag the handle toward the top left and let go off the corner: it snaps there
	const hb = await page.locator('.pipdots').boundingBox();
	await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down();
	await page.mouse.move(600, 400, { steps: 6 });
	g = await geo(page);
	ok(g.dock.x < 700 && g.dock.x > 300, `it follows the pointer while dragged (left ${Math.round(g.dock.x)})`);
	await page.mouse.move(g.chat.x + 260, g.top.b + 200, { steps: 6 }); await page.mouse.up(); await sleep(400);
	g = await geo(page);
	ok(near(g.dock.x, g.chat.x + 8, 2) && near(g.dock.y, g.top.b + 8, 2), `released nearer the top left: snapped to that corner (${Math.round(g.dock.x)},${Math.round(g.dock.y)})`);
	ok(JSON.parse(g.saved || '{}').c === 'tl', 'the corner is remembered');
	await page.screenshot({ path: `${OUT}/pip-computer-tl.png` });

	// resize from the grip (on the right, the inner end, at a left corner)
	const gb = await page.locator('#pipsize').boundingBox();
	ok(gb.x > g.dock.x + g.dock.w / 2, 'at a left corner the resize grip is on the right end');
	await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2); await page.mouse.down();
	await page.mouse.move(gb.x + 180, gb.y + 40, { steps: 6 }); await page.mouse.up(); await sleep(300);
	const g2 = await geo(page);
	ok(g2.dock.w > g.dock.w + 120 && near(g2.dock.x, g.dock.x, 1) && near(g2.dock.y, g.dock.y, 1), `the grip resizes it, its corner stays put (${g.dock.w} -> ${g2.dock.w})`);
	ok(near(g2.frame.h / g2.frame.w, H / W, 0.01), 'resized, it keeps the desktop\'s shape');
	await sleep(400); b = await bars(page);
	ok(b.none, 'resized: still no black bars');
	ok(near(JSON.parse(g2.saved || '{}').w, g2.dock.w, 1), 'the size is remembered');

	// a reload keeps it floating, in its corner, at its size
	await page.reload(); await page.waitForSelector('#deskdock.pip iframe', { timeout: 15000 }); f = await frameOf(page); await connected(f); await sleep(600);
	const g3 = await geo(page);
	ok(near(g3.dock.x, g2.dock.x, 2) && near(g3.dock.y, g2.dock.y, 2) && near(g3.dock.w, g2.dock.w, 2), 'after a reload: same corner and size');
	ok(near(g3.frame.h / g3.frame.w, H / W, 0.01), 'after a reload: the desktop\'s shape again');

	// control from the window's own button; a click lands on the desktop
	await page.waitForFunction(() => document.getElementById('pipctl')?.getAttribute('aria-pressed') != null);
	if (await page.locator('#pipctl').getAttribute('aria-pressed') === 'true') { await page.locator('#pipctl').click(); await sleep(300); }
	ok(await page.locator('#pipctl').getAttribute('aria-pressed') === 'false', 'view only shows on the control button');
	const before = mouse(id);
	const cb = await f.locator('#screen canvas').first().boundingBox();
	await page.mouse.click(cb.x + cb.width * 0.7, cb.y + cb.height * 0.6); await sleep(400);
	ok(mouse(id) === before, 'view only: a click in the window does nothing');
	await page.locator('#pipctl').click(); await sleep(300);
	ok(await page.locator('#pipctl').getAttribute('aria-pressed') === 'true', 'the control button takes control');
	await page.mouse.click(cb.x + cb.width * 0.7, cb.y + cb.height * 0.6); await sleep(400);
	const m = /x:(\d+) y:(\d+)/.exec(mouse(id));
	ok(m && near(Number(m[1]), W * 0.7, 12) && near(Number(m[2]), H * 0.6, 12), `in control: the click lands where it was aimed (${m?.[1]},${m?.[2]})`);
	await page.locator('#pipctl').click(); await sleep(200);

	// dock it again, then float it from the full view
	await page.locator('#pipdock').click(); await sleep(500);
	g = await geo(page);
	ok(!/\bdock-float\b/.test(g.cls) && await page.locator('#deskdock.pip').count() === 0 && await page.locator('#deskdock').isVisible(), 'the dock button puts it back beside the chat');
	f = await frameOf(page);
	ok(await f.locator('#bar').isVisible(), 'docked: the desktop page shows its bar again');
	await f.locator('#expand').click();
	await page.waitForFunction(() => location.hash.startsWith('#/desk/'));
	const full = page.frames().find((x) => x.url().includes('/desktop/') && !x.url().includes('dock=1'));
	await full.waitForSelector('#pip:not([hidden])', { timeout: 10000 }).catch(() => {});
	ok(await full.locator('#pip').isVisible(), 'the full Desktop view has a picture-in-picture button');
	await full.locator('#pip').click();
	await page.waitForSelector('#deskdock.pip iframe', { timeout: 10000 }).catch(() => {});
	ok((await page.evaluate(() => location.hash)) === `#/s/${sid}` && await page.locator('#deskdock.pip').isVisible(), 'it goes back to the chat, floating');
	f = await frameOf(page); await connected(f); await sleep(500);
	b = await bars(page); ok(b.none, 'floating from the full view: no black bars');
	await page.screenshot({ path: `${OUT}/pip-computer-back.png` });
	// a desktop that is not this chat's: the full view's button asks first, then docks it here and floats it
	const other = (await api('POST', '/api/desktop', { label: 'e2e other', width: 800, height: 600 })).desktop.id; made.push(other);
	await page.evaluate((i) => { location.hash = `#/desk/${i}`; }, other);
	await sleep(800);
	const full2 = page.frames().find((x) => x.url().includes('/desktop/') && !x.url().includes('dock=1'));
	await full2.waitForFunction((i) => document.querySelector('.tab.on')?.textContent.includes(i) && !document.getElementById('pip').hidden, other, { timeout: 10000 }).catch(() => {});
	await full2.locator('#pip').click();
	await page.waitForSelector('#confirm-ok', { timeout: 5000 }).catch(() => {});
	ok(await page.locator('#confirm-ok').isVisible(), 'another desktop: the button asks before docking it in the chat');
	await page.locator('#confirm-cancel').click(); await sleep(300);
	ok((await page.evaluate(() => location.hash)).startsWith('#/desk/'), 'cancel: nothing happens, the full view stays');
	await full2.locator('#pip').click(); await page.locator('#confirm-ok').click();
	await page.waitForFunction((i) => document.querySelector('#deskdock.pip iframe')?.src.includes(`id=${i}`), other, { timeout: 10000 }).catch(() => {});
	ok((await page.evaluate(() => location.hash)) === `#/s/${sid}` && (await page.locator('#deskdock.pip iframe').getAttribute('src')).includes(`id=${other}`), 'yes: it floats over the chat');
	f = await frameOf(page); await connected(f); await sleep(600);
	g = await geo(page);
	ok(near(g.frame.h / g.frame.w, 600 / 800, 0.01), `its own shape (${g.frame.w}x${g.frame.h} for 800x600)`);
	b = await bars(page); ok(b.none, 'and no black bars');
	await ctx.close();
	await api('POST', `/api/desktop/${other}/chat`, { session: sid, on: false }); // the phone below shows the chat's own desktop again

	/* ---------- a phone ---------- */
	const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	await pctx.addInitScript(() => { if (!sessionStorage.getItem('pip-test')) { sessionStorage.setItem('pip-test', '1'); localStorage.setItem('desk-float', '1'); localStorage.removeItem('desk-pip'); } });
	const pp = await pctx.newPage();
	pp.on('pageerror', (e) => { console.log('pageerror (phone)', e.message); fails++; });
	await pp.goto(`${BASE}/#/s/${sid}`);
	await pp.waitForSelector('#deskdock.pip iframe', { timeout: 15000 });
	f = await frameOf(pp); await connected(f); await sleep(600);
	g = await geo(pp);
	ok(g.dock.w < 200 && g.dock.w >= 160, `phone: a smaller window (${g.dock.w} px of ${g.chat.w})`);
	ok(near(g.frame.h / g.frame.w, H / W, 0.01), 'phone: the desktop\'s shape');
	b = await bars(pp); ok(b.none, 'phone: no black bars');
	ok(g.dock.b <= g.comp.y - 7 && g.dock.y >= g.top.b + 7, 'phone: between the header and the message box');
	await pp.screenshot({ path: `${OUT}/pip-phone-br.png` });
	// a touch drag on the handle to the upper left
	const cdp = await pctx.newCDPSession(pp);
	const tb = await pp.locator('.pipdots').boundingBox();
	const tp = (x, y) => [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }];
	let x = tb.x + tb.width / 2, y = tb.y + tb.height / 2;
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(x, y) });
	for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(x - i * 18, y - i * 40) }); await sleep(16); }
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(400);
	g = await geo(pp);
	ok(near(g.dock.x, g.chat.x + 8, 2) && near(g.dock.y, g.top.b + 8, 2), `phone: a touch drag moves it and it snaps to the top left (${Math.round(g.dock.x)},${Math.round(g.dock.y)})`);
	await pp.screenshot({ path: `${OUT}/pip-phone-tl.png` });
	// dragging it sideways is the window's, never the sidebar's or the files pane's (Ben, 2026-12-07: the edge swipe fired on a desktop-window drag)
	const side = async (dx) => {
		const hb = await pp.locator('.pipdots').boundingBox(); x = hb.x + hb.width / 2; y = hb.y + hb.height / 2;
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(x, y) });
		for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(x + i * dx / 12, y + i * 2) }); await sleep(16); }
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(500);
		return pp.evaluate(() => ({ drawer: document.getElementById('app').classList.contains('drawer-open'), viewer: Boolean(document.querySelector('#viewer:not([hidden])')), x: document.getElementById('deskdock').getBoundingClientRect().left }));
	};
	let s = await side(220);
	ok(!s.drawer && !s.viewer && s.x > g.dock.x + 100, `phone: dragging the window right moves it (to ${Math.round(s.x)}) and leaves the sidebar shut`);
	s = await side(-220);
	ok(!s.drawer && !s.viewer && near(s.x, g.dock.x, 2), `phone: dragging it back left opens neither the sidebar nor the files pane (${Math.round(s.x)})`);
	await pctx.close();
} finally {
	for (const i of made) await api('DELETE', `/api/desktop/${i}`).catch(() => {});
	await browser.close();
}
console.log(fails ? `${fails} failed` : 'all ok');
process.exitCode = fails ? 1 : 0;
