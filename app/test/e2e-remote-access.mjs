// node test/e2e-remote-access.mjs [<base> <remote base>]: remote access end to end on a THROWAWAY instance with both ports
// (docs/features/remote-access.md). Self-contained (a smoke check): with no addresses it starts its own instance with test/instance.sh
// (REMOTE_PORT=<free port> ALLOWED_HOSTS=pc.test) and stops it after. Or point it at one you started the same way:
//   RP=<free port>; eval "$(app/test/instance.sh start REMOTE_PORT=$RP ALLOWED_HOSTS=pc.test)"
//   node app/test/e2e-remote-access.mjs "$BASE" "http://127.0.0.1:$RP"
// Screenshots go to $SHOTS when set.
// 1. API: a pairing code made from loopback (build's own port), redeemed on the remote port, the cookie used there, the feed opened with
//    it, the device revoked from the PC: the feed closes at once and the cookie is refused after.
// 2. Page, in headless Chromium, the phone on http://pc.test:<remote port> (pc.test mapped to 127.0.0.1: a plain-http origin that is NOT
//    a secure context, like a LAN address): the PC's Settings says no phone can reach a loopback-only listener, then pairs a device anyway (code, QR for a typed address, "Paired" once the phone is
//    in); the phone is sent to /pair/, types the code, and build boots without a service worker; Remove on the PC sends the open phone
//    page back to /pair/; the QR link (/pair/#secret) pairs a second phone by itself and leaves no secret in the address bar.
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';
const HERE = import.meta.dirname, SHOTS = process.env.SHOTS || '';
const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 60_000 }, (e, stdout, stderr) => (e ? reject(new Error(`${e.message}\n${stderr}`)) : resolve(stdout))));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
let [BASE, REMOTE] = process.argv.slice(2), D = null;
if (!BASE || !REMOTE) {
	const rp = await freePort();
	const out = await run(path.join(HERE, 'instance.sh'), ['start', `REMOTE_PORT=${rp}`, 'ALLOWED_HOSTS=pc.test']);
	const env = Object.fromEntries([...out.matchAll(/(?:export )?(BASE|D|PORT)=['"]?([^'"\s;]+)/g)].map((m) => [m[1], m[2]]));
	BASE = env.BASE; D = env.D; REMOTE = `http://127.0.0.1:${rp}`;
}
const RPORT = new URL(REMOTE).port, PHONE = `http://pc.test:${RPORT}`;

const call = (base, p, { method = 'GET', headers = {}, body } = {}) => fetch(base + p, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
const cookieOf = (r) => (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('build_device=')) || '';
function openFeed(base, cookie) {
	let onOpen, onClose; const opened = new Promise((r) => (onOpen = r)), closed = new Promise((r) => (onClose = r));
	const u = new URL(base + '/api/feed');
	const r = http.request({ host: u.hostname, port: u.port, path: u.pathname, headers: { cookie }, agent: false }, (res) => {
		let seen = false; res.on('data', (c) => { if (!seen && /^data: /m.test(String(c))) { seen = true; onOpen(res.statusCode); } }); res.on('close', () => { if (!seen) onOpen(res.statusCode); onClose(true); });
	});
	r.on('error', () => { onOpen(0); onClose(true); }); r.end();
	return { opened, closed };
}
const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(false), ms))]);

let browser;
try {
	// ---- 1. the API flow ----
	{
		const c = await (await call(BASE, '/api/devices/pair-code', { method: 'POST', body: {} })).json();
		check('pairing code from loopback on build’s own port', /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(c.code || ''), JSON.stringify(c).slice(0, 80));
		const none = await call(REMOTE, '/api/sessions');
		check('remote port without a cookie: 401 and a pointer to /pair/', none.status === 401 && (await none.json()).pair === '/pair/');
		const p = await call(REMOTE, '/api/devices/pair', { method: 'POST', body: { code: c.code, name: 'e2e phone' }, headers: { origin: REMOTE } });
		const cookie = cookieOf(p), dev = (await p.json()).device;
		check('redeemed on the remote port: 201 and an httpOnly device cookie', p.status === 201 && Boolean(cookie) && /HttpOnly/.test((p.headers.getSetCookie?.() || [])[0] || ''));
		check('the cookie opens the API on the remote port', (await call(REMOTE, '/api/sessions', { headers: { cookie } })).status === 200);
		const feed = openFeed(REMOTE, cookie);
		check('the feed opens with it', (await within(feed.opened, 5000)) === 200);
		const rv = await call(BASE, `/api/devices/${dev.id}/revoke`, { method: 'POST', body: {} });
		check('revoked from the PC', rv.status === 200);
		check('the open feed closed at once', (await within(feed.closed, 3000)) === true);
		check('the cookie is refused after', (await call(REMOTE, '/api/sessions', { headers: { cookie } })).status === 401);
	}

	// ---- 2. the page ----
	browser = await launch({ args: [`--host-resolver-rules=MAP pc.test 127.0.0.1`] });
	const errs = []; const watch = (page, tag) => { page.on('pageerror', (e) => errs.push(`${tag}: ${e.message}`)); page.on('dialog', (d) => d.dismiss()); };
	const pc = await (await ctx(browser, 'desktop')).newPage(); watch(pc, 'pc');
	await pc.goto(BASE + '/#/'); await pc.waitForSelector('#open-settings', { state: 'attached' }); await pc.waitForTimeout(600);
	await pc.evaluate(() => document.getElementById('open-settings').click()); await pc.waitForSelector('#sheet:not([hidden]) #app-settings');
	await pc.evaluate(() => { document.querySelectorAll('#app-settings .sgroup').forEach((g) => { g.open = true; }); });
	check('PC: Settings has "Phones and other devices"', Boolean(await pc.waitForSelector('#devices-box', { timeout: 5000 }).catch(() => null)));
	// this instance listens on 127.0.0.1 only (HOST unset): the sheet says no phone can reach it, then offers the code anyway (phone pairing plan, 2026-12-16)
	await pc.click('#devices-box .btn.go'); await pc.waitForSelector('#pair-sheet');
	const blockedText = (await pc.textContent('#pair-sheet')) || '';
	check('PC: on a loopback-only listener, Pair a device says no phone can reach build, and why', /No phone can reach build yet/.test(blockedText) && /127\.0\.0\.1 only/.test(blockedText) && !(await pc.$('#pair-sheet .pair-code')), blockedText.slice(0, 160));
	await pc.click('#pair-sheet button:has-text("Show a code anyway")'); await pc.waitForSelector('#pair-sheet .pair-code');
	const code = (await pc.textContent('#pair-sheet .pair-code')).trim();
	check('PC: Pair a device shows an 8-character code', /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(code), code);
	await pc.fill('#pair-sheet .row input.field', `pc.test:${RPORT}`); await pc.click('#pair-sheet .row .btn.sm');
	check('PC: a typed address gets a QR code', Boolean(await pc.waitForSelector('#pair-sheet .pair-qr img[src^="data:image/svg+xml"]', { timeout: 5000 }).catch(() => null)));
	check('PC: its caption is the address', ((await pc.textContent('#pair-sheet .pair-qr figcaption').catch(() => '')) || '').trim() === PHONE);
	if (SHOTS) await pc.screenshot({ path: `${SHOTS}/remote-pc-pair-sheet.png` });

	const phoneCtx = await ctx(browser, 'phone'), phone = await phoneCtx.newPage(); watch(phone, 'phone');
	await phone.goto(PHONE + '/');
	check('phone: an unpaired device lands on /pair/', new URL(phone.url()).pathname === '/pair/', phone.url());
	check('phone: a plain-http LAN-style origin is not a secure context', (await phone.evaluate(() => window.isSecureContext)) === false);
	check('phone: the page says the sign-in goes to every port on a plain-http address, and names -Access lan', await phone.evaluate(() => { const n = document.getElementById('pair-http'); return Boolean(n && !n.hidden && /any other web server on the same address/.test(n.textContent) && /-Access lan/.test(n.textContent)); }));
	if (SHOTS) await phone.screenshot({ path: `${SHOTS}/remote-phone-pair.png` });
	await phone.fill('#pair-code', code.toLowerCase().replace('-', '')); await phone.fill('#pair-name', 'Phone A');
	check('phone: the code field formats as XXXX-XXXX', (await phone.inputValue('#pair-code')) === code);
	await phone.click('#pair-go');
	await phone.waitForURL(PHONE + '/', { timeout: 8000 }).catch(() => {});
	check('phone: paired, then build opens', new URL(phone.url()).pathname === '/', phone.url());
	check('phone: build boots without a service worker', Boolean(await phone.waitForSelector('#open-settings', { state: 'attached', timeout: 8000 }).catch(() => null)) && (await phone.evaluate(() => !('serviceWorker' in navigator))));
	check('phone: the device cookie is httpOnly (not readable by the page)', !(await phone.evaluate(() => document.cookie)).includes('build_device'));
	check('PC: the pairing sheet says it paired', Boolean(await waitFor(async () => /Paired “Phone A”/.test((await pc.textContent('#pair-sheet').catch(() => '')) || ''), { timeout: 6000 })));
	if (SHOTS) await phone.screenshot({ path: `${SHOTS}/remote-phone-booted.png` });

	// Remove it on the PC: the phone's open page goes back to /pair/ (its feed closes, the next call is a 401 pointing there)
	await pc.click('#pair-sheet .row:last-child .btn'); await pc.waitForSelector('#devices-box');
	await pc.evaluate(() => { document.querySelectorAll('#app-settings .sgroup').forEach((g) => { g.open = true; }); });
	check('PC: the device is in the list', /Phone A/.test(await pc.textContent('#devices-box')));
	await pc.click('#devices-box .kv .pill-btn:has-text("Remove")'); await pc.waitForSelector('#confirm'); await pc.click('#confirm-ok');
	check('PC: removed from the list', Boolean(await waitFor(async () => !/Phone A/.test((await pc.textContent('#devices-box').catch(() => '')) || 'Phone A'), { timeout: 5000 })));
	check('phone: the open page is sent back to /pair/', Boolean(await waitFor(() => new URL(phone.url()).pathname === '/pair/', { timeout: 10000 })), phone.url());

	// the QR link: /pair/#<secret> pairs by itself and the secret leaves the address bar
	const c2 = await (await call(BASE, '/api/devices/pair-code', { method: 'POST', body: {} })).json();
	const phone2 = await (await ctx(browser, 'phone')).newPage(); watch(phone2, 'phone2');
	await phone2.goto(`${PHONE}/pair/#${c2.secret}`);
	await phone2.waitForURL(PHONE + '/', { timeout: 8000 }).catch(() => {});
	check('phone 2: the QR link pairs with no typing and opens build', new URL(phone2.url()).pathname === '/' && !phone2.url().includes(c2.secret), phone2.url());
	const list = await (await call(BASE, '/api/devices')).json();
	check('PC: phone 2 is listed (named from its User-Agent)', list.devices.length === 1 && /iPhone|Android|Computer|Mac|device/i.test(list.devices[0].name), JSON.stringify(list.devices.map((d) => d.name)));
	// a page on build's own port and Host the browser would send for a rebinding attack: refused
	const rebind = await new Promise((resolve) => { const u = new URL(BASE); http.request({ host: u.hostname, port: u.port, path: '/api/sessions', headers: { host: 'attacker.example' }, agent: false }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', () => resolve(0)).end(); });
	check('a rebinding Host on build’s own port is refused', rebind === 403);
	check('no page errors', !errs.length, errs.join(' | '));
} finally {
	await browser?.close();
	if (D) await run(path.join(HERE, 'instance.sh'), ['stop', D]).catch((e) => console.log('instance stop:', e.message));
}
summary();
