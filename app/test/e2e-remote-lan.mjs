// node test/e2e-remote-lan.mjs: the lan setup (local TLS) end to end with a REAL Caddy running docker/Caddyfile.lan, on a THROWAWAY
// instance (docs/features/remote-access.md "One-tap certificate"; phone pairing plan 2026-12-16). Needs the `caddy` binary; without it
// it says so and passes (the box that runs smoke has it). Starts its own instance as the container would see it (BUILD_IN_DOCKER=1,
// BUILD_BIND=0.0.0.0, REMOTE_TRUSTED_PROXY=127.0.0.1, LAN_HOST=pc.test, LOCAL_CA_ORIGIN = the test Caddy) and a Caddy on a free port whose
// Caddyfile is the shipped one with only the paths, ports and upstream changed. Checks:
// 1. Caddy serves the PUBLIC root at /pair/build-local-ca.crt as a download (never the key, whatever path is asked); build reads the same
//    root through Caddy: the PC's pairing code carries its fingerprint, and /pair/build-local-ca.mobileconfig (open without a device)
//    is an iPhone profile holding it; the certificate covers every name in LAN_HOST + LAN_NAMES; GET /api/devices says nothing blocks pairing.
// 2. Page (headless Chromium, the phone on https://pc.test:<caddy port>, certificate errors ignored the way a user clicks through): the
//    pairing page offers the certificate with steps for this kind of device, the PC's sheet shows the fingerprint, and pairing keeps the
//    page open with "trust the certificate" and an Open build button unless the browser showed it trusts the certificate.
// 3. Honest failures: build stopped behind a running Caddy gives Caddy's "build is not running" page and the pairing page says the
//    same; Caddy stopped too gives "Cannot reach the PC".
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import { launch, ctx, check, summary, waitFor } from './lib/browser.mjs';
import { parseRoot } from '../lib/local-ca.mjs';
const HERE = import.meta.dirname, ROOT = path.resolve(HERE, '../..'), SHOTS = process.env.SHOTS || '';
const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 60_000, ...opts }, (e, stdout, stderr) => (e ? reject(new Error(`${e.message}\n${stderr}`)) : resolve(stdout))));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasCaddy = await run('caddy', ['version']).then(() => true, () => false);
if (!hasCaddy) { console.log('skip: no caddy binary on this machine (the lan e2e needs it)'); summary(); }

// GET through Caddy as a phone would (Host and SNI = the name), the certificate not checked (we are the ones testing it)
const get = (port, name, p, { method = 'GET' } = {}) => new Promise((resolve) => {
	const r = https.request({ host: '127.0.0.1', port, path: p, method, servername: net.isIP(name) ? undefined : name, headers: { host: `${name}:${port}` }, rejectUnauthorized: false, agent: false }, (res) => {
		const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts), cert: res.socket.getPeerCertificate?.() }));
	});
	r.on('error', (e) => resolve({ status: 0, error: e.message })); r.end();
});

const T = await fs.mkdtemp(path.join(os.tmpdir(), 'build-test-lan-'));
let D = null, BASE = '', caddy = null, browser = null;
const stopInstance = async () => { if (D) { const d = D; D = null; await run(path.join(HERE, 'instance.sh'), ['stop', d]).catch(() => {}); } };
try {
	const rp = await freePort(), cp = await freePort();
	const out = await run(path.join(HERE, 'instance.sh'), ['start', `REMOTE_PORT=${rp}`, 'BUILD_IN_DOCKER=1', 'BUILD_BIND=0.0.0.0', 'REMOTE_TRUSTED_PROXY=127.0.0.1', 'LAN_HOST=pc.test',
		`LOCAL_CA_ORIGIN=https://127.0.0.1:${cp}`, `REMOTE_URLS=https://127.0.0.1:${cp},https://pc.test:${cp},https://pc.local:${cp},https://build-pc.tail1234.ts.net`, `BUILD_REMOTE_PORT=${cp}`]);
	const env = Object.fromEntries([...out.matchAll(/(?:export )?(BASE|D|PORT)=['"]?([^'"\s;]+)/g)].map((m) => [m[1], m[2]]));
	BASE = env.BASE; D = env.D;
	// the shipped Caddyfile, with only where things are changed: storage and the pinned root under $T, the https port, build's address
	const shipped = await fs.readFile(path.join(ROOT, 'docker/Caddyfile.lan'), 'utf8');
	const cf = shipped.replace('skip_install_trust', `skip_install_trust\n\tadmin off\n\tstorage file_system ${T}/data\n\thttps_port ${cp}`)
		.replace('/data/caddy/pki/authorities/local', `${T}/data/pki/authorities/local`).replace('build:3011', `127.0.0.1:${rp}`);
	check('test Caddyfile: only the paths, port and upstream differ from the shipped one', cf !== shipped && cf.includes(`${T}/data/pki/authorities/local`) && cf.includes(`127.0.0.1:${rp}`));
	await fs.writeFile(path.join(T, 'Caddyfile'), cf);
	caddy = spawn('caddy', ['run', '--config', path.join(T, 'Caddyfile'), '--adapter', 'caddyfile'], { env: { ...process.env, LAN_HOST: 'pc.test', LAN_NAMES: 'pc.local 127.0.0.1' }, stdio: ['ignore', 'ignore', 'pipe'] });
	let clog = ''; caddy.stderr.on('data', (c) => { clog += c; });
	const up = await waitFor(async () => (await get(cp, 'pc.test', '/pair/build-local-ca.crt')).status === 200, { timeout: 15000 });
	check('Caddy is up with the shipped Caddyfile.lan', Boolean(up), up ? '' : clog.slice(-400));

	// ---- 1. the certificate ----
	const crt = await get(cp, 'pc.test', '/pair/build-local-ca.crt');
	const onDisk = await fs.readFile(path.join(T, 'data/pki/authorities/local/root.crt'), 'utf8');
	const root = parseRoot(onDisk);
	check('Caddy: the root certificate as a download (octet-stream, attachment, no-store)', crt.status === 200 && crt.headers['content-type'] === 'application/octet-stream' && /attachment; filename="build-local-ca.crt"/.test(crt.headers['content-disposition'] || '') && /no-store/.test(crt.headers['cache-control'] || ''));
	check('Caddy: it is exactly the authority root, and no key', parseRoot(crt.body.toString())?.fingerprint === root?.fingerprint && !/PRIVATE KEY/.test(crt.body.toString()));
	const sneaky = await Promise.all(['/pair/build-local-ca.crt?f=root.key', '/pair/build-local-ca.crt/../root.key', '/pair/root.key', '/root.key', '/pair/build-local-ca.crt%2f..%2froot.key'].map((p) => get(cp, 'pc.test', p)));
	check('Caddy: no path reaches the key', sneaky.every((r) => !/PRIVATE KEY/.test(r.body?.toString() || '')), sneaky.map((r) => r.status).join(','));
	const sans = await Promise.all(['pc.test', 'pc.local'].map(async (n) => (await get(cp, n, '/pair/')).cert?.subjectaltname || ''));
	check('the certificate covers LAN_HOST and every LAN_NAMES name', sans[0].includes('DNS:pc.test') && sans[1].includes('DNS:pc.local'), sans.join(' | '));
	const ipSan = (await get(cp, '127.0.0.1', '/pair/')).cert?.subjectaltname || '';
	check('an address in LAN_NAMES gets a certificate for that address', ipSan.includes('IP Address:127.0.0.1'), ipSan);
	const devs = await (await fetch(`${BASE}/api/devices`)).json();
	check('PC: nothing blocks pairing (remote port published on 0.0.0.0)', devs.canPair === true && devs.blocked === null, JSON.stringify(devs).slice(0, 120));
	const code = await (await fetch(`${BASE}/api/devices/pair-code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
	check('PC: the pairing code carries the root’s fingerprint, read through Caddy', code.ca?.fingerprint === root.fingerprint, code.ca?.fingerprint);
	check('PC: the sheet’s address is https on the published port', code.scheme === 'https' && Number(code.port) === cp && code.qrs?.[0]?.base === `https://127.0.0.1:${cp}` && code.qrs?.[1]?.base === `https://pc.test:${cp}`, JSON.stringify({ s: code.scheme, p: code.port, q: code.qrs?.map((q) => q.base) }));
	const prof = await get(cp, 'pc.test', '/pair/build-local-ca.mobileconfig');
	check('the iPhone profile is open without a device, through Caddy to build', prof.status === 200 && prof.headers['content-type'] === 'application/x-apple-aspen-config', String(prof.status));
	check('it holds the same root', prof.body.toString().includes(`<data>${root.der.toString('base64')}</data>`) && prof.body.toString().includes(root.fingerprint));
	check('other build pages still need a device (redirect to /pair/)', (await get(cp, 'pc.test', '/')).headers?.location === '/pair/');

	// ---- 2. the page ----
	browser = await launch({ args: [`--host-resolver-rules=MAP pc.test 127.0.0.1, MAP pc.local 127.0.0.1`] });
	const errs = []; const watch = (page, tag) => { page.on('pageerror', (e) => errs.push(`${tag}: ${e.message}`)); page.on('dialog', (d) => d.dismiss()); };
	const PHONE = `https://pc.test:${cp}`;
	const iphone = await (await ctx(browser, 'phone', { ignoreHTTPSErrors: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' })).newPage(); watch(iphone, 'iphone');
	await iphone.goto(PHONE + '/'); await iphone.waitForSelector('#pair-ca:not([hidden])', { timeout: 8000 }).catch(() => null);
	check('phone: an unpaired device lands on the https pairing page', new URL(iphone.url()).pathname === '/pair/', iphone.url());
	check('iPhone: the certificate section shows the iPhone steps and profile link only', await iphone.evaluate(() => !document.getElementById('pair-ca').hidden && !document.getElementById('pair-ca-ios').hidden && document.getElementById('pair-ca-android').hidden && document.getElementById('pair-ca-other').hidden && document.getElementById('pair-ca-ios-get').getAttribute('href') === '/pair/build-local-ca.mobileconfig'));
	check('iPhone: no plain-http note on https', await iphone.evaluate(() => document.getElementById('pair-http').hidden));
	check('no Open build button before pairing', !(await iphone.isVisible('#pair-open')));
	const heading = (await iphone.textContent('#pair-ca-h')) || '';
	console.log(`     (the trust probe in this browser said: "${heading}")`);
	if (SHOTS) await iphone.screenshot({ path: `${SHOTS}/remote-lan-iphone-pair.png`, fullPage: true });
	const android = await (await ctx(browser, 'phone', { ignoreHTTPSErrors: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' })).newPage(); watch(android, 'android');
	await android.goto(PHONE + '/pair/'); await android.waitForSelector('#pair-ca:not([hidden])', { timeout: 8000 }).catch(() => null);
	check('Android: the steps say to use Chrome (Firefox ignores certificates installed in Settings; real phone, 2026-12-17)', /Use Chrome/.test((await android.textContent('#pair-ca-android')) || ''));
	check('Android: the Android steps, with a .crt download', await android.evaluate(() => !document.getElementById('pair-ca-android').hidden && document.getElementById('pair-ca-ios').hidden && document.querySelector('#pair-ca-android a').getAttribute('href') === '/pair/build-local-ca.crt'));

	// the PC's sheet shows the same fingerprint
	const pc = await (await ctx(browser, 'desktop')).newPage(); watch(pc, 'pc');
	await pc.goto(BASE + '/#/'); await pc.waitForSelector('#open-settings', { state: 'attached' }); await pc.waitForTimeout(600);
	await pc.evaluate(() => document.getElementById('open-settings').click()); await pc.waitForSelector('#sheet:not([hidden]) #app-settings');
	await pc.evaluate(() => { document.querySelectorAll('#app-settings .sgroup').forEach((g) => { g.open = true; }); });
	await pc.waitForSelector('#devices-box', { timeout: 5000 }); await pc.click('#devices-box .btn.go');
	await pc.waitForSelector('#pair-sheet .pair-code', { timeout: 5000 }).catch(() => null);
	const fp = ((await pc.textContent('#pair-sheet .pair-fp').catch(() => '')) || '').trim();
	check('PC: Pair a device goes straight to the code (nothing blocks it) and shows the certificate fingerprint', fp === root.fingerprint, fp);
	check('PC: the sheet warns the first visit needs a one-time "continue" before the page can offer the certificate', /warns that the connection is not private/.test((await pc.textContent('#pair-sheet .pair-ca').catch(() => '')) || ''));
	check('PC: an address first and names after: the sheet says which works now and which survives an address change', /first code is this PC’s address: it works now/.test((await pc.textContent('#pair-sheet .pair-names').catch(() => '')) || ''));
	const caps = await pc.$$eval('#pair-sheet .pair-qr figcaption', (els) => els.map((e) => e.textContent));
	check('PC: a tailnet address is labelled Tailscale, and the sheet says what it needs (the Tailscale option, 2026-12-18)', caps.includes('https://build-pc.tail1234.ts.net · Tailscale') && /Tailscale app signed in to your tailnet/.test((await pc.textContent('#pair-sheet .pair-tailnet').catch(() => '')) || ''), caps.join(' | '));
	if (SHOTS) await pc.screenshot({ path: `${SHOTS}/remote-lan-pc-sheet.png` });
	const typed = ((await pc.textContent('#pair-sheet .pair-code')) || '').trim();

	await android.fill('#pair-code', typed); await android.click('#pair-go');
	await waitFor(async () => /Paired/.test((await android.textContent('#pair-msg').catch(() => '')) || '') || new URL(android.url()).pathname === '/', { timeout: 8000 });
	const stayed = new URL(android.url()).pathname === '/pair/';
	if (heading.startsWith('This device trusts')) check('trusted: paired and build opens', !stayed, android.url());
	else {
		check('not (known to be) trusted: paired, the page stays with the certificate step and Open build', stayed && /trust the PC’s certificate/.test((await android.textContent('#pair-msg')) || '') && await android.isVisible('#pair-open'), (await android.textContent('#pair-msg')) || '');
		await android.click('#pair-open'); await android.waitForURL((u) => new URL(u).pathname === '/', { timeout: 8000 }).catch(() => null);
		check('Open build opens the app, paired', new URL(android.url()).pathname === '/' && Boolean(await android.waitForSelector('#open-settings', { state: 'attached', timeout: 10000 }).catch(() => null)), android.url());
	}
	if (SHOTS) await android.screenshot({ path: `${SHOTS}/remote-lan-android-after.png` });

	// a device that really trusts the root (a throwaway NSS database holding it, the way Chromium on Linux keeps user trust): the probe says
	// so and pairing goes straight into build. Needs certutil (nss); without it this part is skipped.
	if (await run('certutil', ['-H']).then(() => true, (e) => !/ENOENT/.test(e.message))) {
		const home = path.join(T, 'home'), db = path.join(home, '.pki/nssdb');
		await fs.mkdir(db, { recursive: true }); await fs.writeFile(path.join(T, 'root.crt'), onDisk);
		await run('certutil', ['-d', `sql:${db}`, '-N', '--empty-password']);
		await run('certutil', ['-d', `sql:${db}`, '-A', '-t', 'C,,', '-n', 'build test root', '-i', path.join(T, 'root.crt')]);
		const b2 = await launch({ args: [`--host-resolver-rules=MAP pc.test 127.0.0.1`], env: { ...process.env, HOME: home } });
		try {
			const ok = await (await ctx(b2, 'phone')).newPage(); watch(ok, 'trusted');
			const res = await ok.goto(PHONE + '/pair/').catch((e) => ({ error: e.message }));
			await ok.waitForFunction(() => /trusts|does not trust/.test(document.getElementById('pair-ca-h')?.textContent || '') && !document.getElementById('pair-ca').hidden, null, { timeout: 8000 }).catch(() => null);
			check('trusted root: the page loads with no certificate error', !res?.error, res?.error || '');
			check('trusted root: the page says this device trusts the certificate, and hides the steps', /This device trusts/.test((await ok.textContent('#pair-ca-h')) || '') && await ok.evaluate(() => document.getElementById('pair-ca-other').hidden), (await ok.textContent('#pair-ca-h')) || '');
			const c3 = await (await fetch(`${BASE}/api/devices/pair-code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
			const qr = await (await ctx(b2, 'phone')).newPage(); watch(qr, 'trusted-qr'); // a fresh page: a hash change on the open one would not run the page again
			await qr.goto(`${PHONE}/pair/#${c3.secret}`);
			await qr.waitForURL((u) => new URL(u).pathname === '/', { timeout: 8000 }).catch(() => null);
			check('trusted root: the QR link pairs and opens build at once', new URL(qr.url()).pathname === '/' && !qr.url().includes(c3.secret), qr.url());
			if (SHOTS) await qr.screenshot({ path: `${SHOTS}/remote-lan-trusted.png` });
		} finally { await b2.close().catch(() => {}); }
	} else console.log('     (no certutil: the really-trusted case is skipped)');

	// ---- 3. honest failures ----
	const late = await (await ctx(browser, 'phone', { ignoreHTTPSErrors: true })).newPage(); watch(late, 'late');
	await late.goto(PHONE + '/pair/'); await late.waitForSelector('#pair-code');
	await stopInstance();
	const down = await get(cp, 'pc.test', '/pair/');
	check('build stopped: Caddy answers 503 with "build is not running", not an empty page', down.status === 503 && /build is not running/.test(down.body.toString()) && /text\/html/.test(down.headers['content-type'] || ''), `${down.status}`);
	await late.fill('#pair-code', 'ABCD-EFGH'); await late.click('#pair-go');
	await waitFor(async () => /build is not running/.test((await late.textContent('#pair-msg')) || ''), { timeout: 5000 });
	check('the pairing page says build is not running (not "not paired")', /build is not running/.test((await late.textContent('#pair-msg')) || ''), (await late.textContent('#pair-msg')) || '');
	caddy.kill(); await new Promise((r) => caddy.once('exit', r)); caddy = null;
	await late.click('#pair-go');
	await waitFor(async () => /Cannot reach the PC/.test((await late.textContent('#pair-msg')) || ''), { timeout: 5000 });
	check('nothing answering at all: "Cannot reach the PC" with the likely reasons', /Cannot reach the PC.*signed in.*firewall/s.test((await late.textContent('#pair-msg')) || ''), (await late.textContent('#pair-msg')) || '');
	check('no page errors', errs.length === 0, errs.join(' | '));
} catch (e) {
	check(`no exception (${e.message.split('\n')[0]})`, false);
} finally {
	await browser?.close().catch(() => {});
	if (caddy) { caddy.kill(); await new Promise((r) => caddy.once('exit', r)); }
	await stopInstance();
	await fs.rm(T, { recursive: true, force: true });
}
summary();
