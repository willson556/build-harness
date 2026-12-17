// Remote access: pairing and paired devices (lib/devices.mjs, lib/remote-access.mjs; docs/features/remote-access.md). Every row is
// ctl: 'never': the control socket (a chat's buildctl tools) may not make a pairing code, pair, rename or revoke a device. Who may do what is
// decided in the handlers:
//   pair-code, qr   only the PC itself (mayPair: a process on the box, or the PC's browser on the local port in Docker), and only when a
//                   remote listener exists (REMOTE_PORT). Never the remote port: a paired phone cannot pair others (Ben, 2026-12-15).
//                   Residual (review, 2026-12-15): any process on the box counts as the PC, so a chat could still POST to 127.0.0.1 itself
//                   and redeem the code; it can already do anything the user can there. The new device shows in Settings, and is logged.
//   pair            only on the remote listener, where it is open without a device (lib/remote-access.mjs OPEN_REMOTE). The answer sets
//                   the httpOnly device cookie; a native app that asks (`app: true`) also gets the value once, to send as its Cookie.
//   rename, revoke  anyone on the local port; on the remote port only the device itself ("Forget this device", mayManage).
//   GET /pair/build-local-ca.mobileconfig  the local TLS root as an iPhone profile (lib/local-ca.mjs): open on the remote port (OPEN_REMOTE),
//                   like Caddy's own /pair/build-local-ca.crt, because a phone needs it before it trusts the address. A PUBLIC certificate only.
// No row is `open` in the route table's sense (OPEN_WHILE_LOCKED, the passkey lock): the remote listener's own gate admits `pair`.
import { json, body, HttpError } from '../lib/http.mjs';
import { qrSvg } from '../lib/qr.mjs';
import { deviceCookie, clearDeviceCookie, DEVICE_COOKIE } from '../lib/devices.mjs';
import { mayPair, mayManage } from '../lib/remote-access.mjs';
import { mobileconfig, PROFILE_PATH } from '../lib/local-ca.mjs';

const where = { id: /^[A-Za-z0-9_-]{16}$/ };
// what the pairing QR encodes: <address>/pair/#<secret> (the fragment never reaches a server log or a Referer)
export const PAIR_LINK = /^https?:\/\/[^\s/?#@]{1,200}\/pair\/#[A-Za-z0-9_-]{22}$/;
const pairLink = (base, secret) => `${base}/pair/#${secret}`;

// remotePort: a number, or a function asked per request (server.mjs: 0 when no remote listener is open, e.g. REMOTE_PORT equal to PORT).
// reach: how a phone reaches it ({scheme, port, base}; lib/remote-access.mjs pairReach): the pairing sheet's `port` and `scheme` are the
// published ones (REMOTE_URLS, else BUILD_REMOTE_PORT, which the lan profile publishes to Caddy), not the container's REMOTE_PORT (installer review, 2026-12-15)
// blocker: why no phone can reach the listener (lib/remote-access.mjs pairBlocker; null = it may), ca: the local TLS root (lib/local-ca.mjs localCa)
export function devicesRoutes({ devices, remotePort = 0, urls = () => [], reach = null, blocker = null, ca = null }) {
	const flags = { ctl: 'never' }, port = () => (typeof remotePort === 'function' ? remotePort() : remotePort);
	const pairer = (who) => {
		if (!port()) throw new HttpError(409, 'Remote access is off on this install (no REMOTE_PORT), so there is nothing to pair with.');
		if (!mayPair(who)) throw new HttpError(403, 'Pairing codes are made on the PC itself, in build’s page there.');
	};
	// Settings asking for the list on the PC starts fetching the local root, so Pair a device has its fingerprint at once (review, 2026-12-16)
	const warm = (who) => { if (ca && port() && mayPair(who)) ca.get().catch(() => {}); };
	const manager = (who, id) => { if (!mayManage(who, id)) throw new HttpError(403, 'A device can only remove or rename itself here. Manage the others on the PC.'); };
	return [
		// Settings: the list, whether this caller may pair one (and a code still live), and which row is the device asking
		['GET', '/api/devices', ({ res, who }) => { warm(who); return json(res, 200, { remote: Boolean(port()), canPair: Boolean(port()) && mayPair(who), here: who.remote ? who.device?.id || null : null, devices: devices.list(), code: mayPair(who) ? devices.live() : null, blocked: port() && mayPair(who) ? blocker : null }); }, flags],
		['POST', '/api/devices/pair-code', async ({ req, res, who }) => {
			pairer(who); await body(req);
			const c = devices.mint();
			const r = reach || { scheme: 'http', port: port(), base: '' }, root = ca ? await Promise.race([ca.get(), new Promise((ok) => setTimeout(ok, 1500, null))]) : null; // never holds the code up long (Caddy down: the sheet goes without the fingerprint)
			return json(res, 200, { code: c.code, secret: c.secret, expiresAt: c.expiresAt, port: r.port, scheme: r.scheme, base: r.base, blocked: blocker, ca: root ? { fingerprint: root.fingerprint, subject: root.subject, notAfter: root.notAfter } : null, qrs: urls().map((base) => ({ base, url: pairLink(base, c.secret), svg: qrSvg(pairLink(base, c.secret)) })) });
		}, flags],
		// give the code up (the sheet closing): only the code whose secret is sent, so a late close cannot cancel a newer code
		['DELETE', '/api/devices/pair-code', async ({ req, res, who }) => { pairer(who); const b = await body(req, 2048); return json(res, 200, { ok: true, cancelled: devices.cancel(b.secret) }); }, flags],
		// a QR code for an address typed on the PC's page (the code's own link; the page already holds the secret)
		['POST', '/api/devices/qr', async ({ req, res, who }) => {
			pairer(who);
			const b = await body(req, 2048), text = String(b.text || '');
			if (!PAIR_LINK.test(text)) throw new HttpError(400, 'Give the address the phone should open, like http://192.168.1.20:3011.');
			return json(res, 200, { svg: qrSvg(text) });
		}, flags],
		['POST', '/api/devices/pair', async ({ req, res, who }) => {
			if (!who.remote) throw new HttpError(400, 'Pair on the remote address (the one the pairing QR code opens), not on this one.');
			const b = await body(req, 2048); // open to anyone who reaches the port: a small cap, not the 48 MB the API takes
			let r;
			try { r = await devices.redeem({ code: b.code, secret: b.secret, name: b.name, ip: who.ip, ua: req.headers['user-agent'] }); }
			catch (e) { if (e.retryAfter) res.setHeader('retry-after', String(e.retryAfter)); throw e.status ? new HttpError(e.status, e.message) : e; }
			devices.track(r.device.id, req.socket); // a revoke ends this connection too
			res.setHeader('set-cookie', deviceCookie(r.token, who.https));
			return json(res, 201, { ok: true, device: r.device, ...(b.app === true ? { cookie: { name: DEVICE_COOKIE, value: r.token } } : {}) });
		}, flags],
		// the iPhone/iPad profile for the local TLS root; 404 when there is none (no lan profile, Caddy down or an older Caddyfile)
		['GET', PROFILE_PATH, async ({ req, res }) => {
			const root = ca ? await ca.get() : null;
			if (!root) throw new HttpError(404, 'No local certificate here: this address is not served through build’s local TLS (the lan setup).');
			const label = String(req.headers.host || '').replace(/:\d+$/, '').slice(0, 100) || 'build'; // the Host check already passed it
			const xml = mobileconfig(root, { label });
			res.writeHead(200, { 'content-type': 'application/x-apple-aspen-config', 'content-disposition': 'attachment; filename="build-local-ca.mobileconfig"', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'" });
			return res.end(xml);
		}, { ctl: 'never' }],
		['POST', '/api/devices/:id/rename', async ({ req, res, who, params }) => {
			manager(who, params.id);
			const b = await body(req), d = await devices.rename(params.id, b.name).catch((e) => { throw e.status ? new HttpError(e.status, e.message) : e; });
			if (!d) throw new HttpError(404, 'no such device');
			return json(res, 200, { device: d, devices: devices.list() });
		}, { ...flags, where }],
		['POST', '/api/devices/:id/revoke', async ({ req, res, who, params }) => {
			manager(who, params.id);
			const self = Boolean(who.remote && who.device?.id === params.id);
			// its other connections end now; this one carries the answer, then closes (Connection: close)
			const gone = await devices.revoke(params.id, { keep: self ? req.socket : undefined }).catch((e) => { throw e.status ? new HttpError(e.status, e.message) : e; });
			if (!gone) throw new HttpError(404, 'no such device');
			if (self) { res.setHeader('set-cookie', clearDeviceCookie(who.https)); res.setHeader('connection', 'close'); return json(res, 200, { ok: true, pair: '/pair/' }); }
			return json(res, 200, { ok: true, devices: devices.list() });
		}, { ...flags, where }],
	];
}
