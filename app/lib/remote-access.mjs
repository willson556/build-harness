// The remote listener's admission (docs/features/remote-access.md; design approved by Ben 2026-12-15). REMOTE_PORT opens a second
// HTTP listener on the same handler as build's own port. Inside Docker the server cannot see which host address a connection came in on
// (and on Docker Desktop not even the client), so the PORT decides: the local one (3009, published on 127.0.0.1 only) keeps today's
// admission exactly; this one always needs a paired device. No setting turns that off.
//   caller()   who is asking: never `local` (whatever the peer), X-Build-Gate never believed, DIRECT_ALLOW and ALLOW_IPS do not apply.
//              X-Forwarded-For / -Proto are believed only from REMOTE_TRUSTED_PROXY (a local TLS proxy such as Caddy `tls internal` in front
//              of this port; not TRUSTED_PROXY, which on Docker Desktop may name the gateway every client arrives from): for the address shown and REMOTE_ALLOW, and to know the request came over https (Secure cookie, passkeys). They
//              never admit anyone. REMOTE_ALLOW (optional CIDRs) narrows who may even try; useless on Docker Desktop (one address).
//   gate()     no device cookie: only OPEN_REMOTE (the pairing page and what it loads, the apps' probe, the pairing call); any other page
//              is a redirect to /pair/, anything else 401 {"error", "pair"} (the page's api() goes to /pair/ on it).
//   originOk() CSRF: a request that carries an Origin must be this very origin (scheme from the above, plus the Host it asked for), and a
//              non-GET must carry one. That covers every address the PC has without listing them.
//   wsOk()     an Origin that is this origin, required (a browser always sends one on a WebSocket; the passkey routes need one too).
//              The device itself is unlockedBy()'s part (server.mjs), so a socket with no device is a 401 like any request.
//   Limits (security review, 2026-12-15: a trickled unpaired POST stayed open 80 s after its 401, on build's 3 h request limit):
//              every answer to a caller with no device says Connection: close; its request has LIMITS.unpairedMs in all (the pairing
//              call included: a body sent a byte at a time is cut); once its answer is out the connection gets LIMITS.lingerMs to go
//              (a client still sending a body nobody reads is cut then). The listener itself: LIMITS.headersMs for the headers,
//              LIMITS.requestMs for a paired device's request (a big upload). LIMITS.maxConnections is a soft cap (second review, 2026-12-15:
//              Node's maxConnections refused the NEW socket, so 300 idle sockets that reconnect when closed locked paired phones out): when
//              the port is full the OLDEST socket not yet seen carrying a valid device cookie is dropped instead, never a paired one, and the
//              drops are logged at most once a minute. No per-address limit: on Docker Desktop every client is the same address.
import { allowed } from './ipallow.mjs';
import { deviceCookie } from './devices.mjs';
import { promises as fs } from 'node:fs';
import os from 'node:os';

const PAIRED = new WeakSet(); // sockets a valid device cookie came in on (caller()); the soft cap never drops them
export const LIMITS = { unpairedMs: 30_000, lingerMs: 2000, headersMs: 15_000, requestMs: 3600_000, maxConnections: 256, checkMs: 5000 };

export const OPEN_REMOTE = /^\/(?:pair\/?|pair\/[\w-]+\.(?:js|css)|tokens\.css|fonts\/[\w.-]+\.woff2|favicon(?:-32\.png|\.ico|\.svg)|icon(?:-(?:180|192|512)\.png|\.svg)|api\/app\/info|api\/devices\/pair|pair\/build-local-ca\.mobileconfig)$/; // the last: the local TLS root's iPhone profile, a PUBLIC certificate (lib/local-ca.mjs)
export const NOT_PAIRED = JSON.stringify({ error: 'This device is not paired with build. Pair it from the PC first.', pair: '/pair/' });

export function remoteAccess({ devices, trusted = [], allow = [], unpairedMs = LIMITS.unpairedMs, lingerMs = LIMITS.lingerMs }) {
	const tokens = new WeakMap(); // req -> its device token (sent back as a fresh cookie on a page load; never on `who`, which routes log)
	// a caller with no device: one answer per connection, a deadline for the whole request, and no lingering after the answer (see Limits)
	function leash(req, res) {
		const sock = req.socket, cut = () => sock.destroy();
		res.setHeader('connection', 'close');
		const t = setTimeout(cut, unpairedMs); t.unref?.();
		sock.once('close', () => clearTimeout(t));
		res.once('finish', () => { clearTimeout(t); const l = setTimeout(cut, lingerMs); l.unref?.(); sock.once('close', () => clearTimeout(l)); });
	}
	// res: the HTTP answer to come (none for a WebSocket upgrade, whose refusals end the socket themselves): leashed when there is no device
	function caller(req, res) {
		const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
		const viaProxy = trusted.includes(peer);
		const fwd = viaProxy ? String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean).pop() || '' : '';
		const https = viaProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
		for (const h of ['x-build-gate', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host']) delete req.headers[h];
		const ip = fwd || peer, ok = !allow.length || allowed(ip, allow);
		const hit = ok ? devices.verify(req.headers.cookie, ip) : null;
		if (hit) { devices.track(hit.device.id, req.socket); PAIRED.add(req.socket); tokens.set(req, hit.token); } else if (res) leash(req, res); // before any refusal (Host, REMOTE_ALLOW)
		return { ip, ok, local: false, remote: true, https, device: hit ? { id: hit.device.id, name: hit.device.name } : null };
	}
	// true = it answered (refused or redirected); false = go on to the usual checks and the route
	function gate(req, res, who, p) {
		if (!who.ok) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); res.end(`This address (${who.ip}) may not use build's remote access.\n`); return true; }
		if (who.device) { if (req.method === 'GET' && p === '/') res.setHeader('set-cookie', deviceCookie(tokens.get(req), who.https)); return false; }
		if (OPEN_REMOTE.test(p)) return false;
		if ((req.method === 'GET' || req.method === 'HEAD') && !p.startsWith('/api/')) { res.writeHead(302, { location: '/pair/', 'cache-control': 'no-store' }); res.end(); return true; }
		res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(NOT_PAIRED); return true;
	}
	const self = (req, who) => `${who.https ? 'https' : 'http'}://${String(req.headers.host || '').toLowerCase()}`;
	const originOk = (req, who) => { const o = req.headers.origin; if (!o) return req.method === 'GET' || req.method === 'HEAD'; return Boolean(req.headers.host) && String(o).toLowerCase() === self(req, who); };
	const wsOk = (req, who) => Boolean(req.headers.origin) && originOk(req, who);
	return { caller, gate, originOk, wsOk, self };
}

// may this caller make a pairing code? Only the PC itself (Ben's decision, 2026-12-15): a process on the box, or the PC's browser on the
// local port in Docker (DIRECT_ALLOW, the gateway). Never the remote port (a paired phone cannot pair others), the control socket (a
// chat), or a caller through a proxy.
export const mayPair = (who) => !who.remote && !who.ctl && Boolean(who.local || who.direct);
// may this caller rename or revoke device `id`? Anyone on the local port; on the remote port only the device itself ("Forget this device")
export const mayManage = (who, id) => !who.ctl && (!who.remote || who.device?.id === id);

// the addresses the pairing QR offers: REMOTE_URLS (the installer collects the PC's addresses; the container cannot see them), else, outside
// Docker, this machine's own IPv4 addresses when the listener is on every interface (or the one address it is bound to)
export function pairUrls({ urls = [], port = 0, host = '', inDocker = false, ifaces = () => os.networkInterfaces() }) {
	if (urls.length) return urls;
	if (inDocker || !port) return [];
	if (host && host !== '0.0.0.0' && host !== '::') return /^127\.|^::1$|^localhost$/.test(host) ? [] : [`http://${host.includes(':') ? `[${host}]` : host}:${port}`];
	return Object.values(ifaces()).flat().filter((n) => n && (n.family === 'IPv4' || n.family === 4) && !n.internal).map((n) => `http://${n.address}:${port}`);
}

// why no phone can reach the remote listener, for the PC's Pair a device sheet (phone pairing plan, 2026-12-16: the sheet offered a QR code
// that could not work). From config only. In Docker the listener always exists (the image sets REMOTE_PORT) but is published to the network
// only when BUILD_BIND names a non-loopback address (compose.remote.yaml or the lan profile); natively it listens on HOST. -> null when a
// phone may reach it, else { why, fix }. It never stops pairing (someone may forward the port by hand): the sheet offers the code anyway.
const LOOPBACK = /^(?:127\.|::1$|localhost$|\[::1\]$)/i;
export function pairBlocker({ inDocker = false, bind = '', host = '', profiles = [] } = {}) {
	if (profiles.includes('tailscale') || profiles.includes('cloudflare')) return null; // a sidecar carries phones to the remote port (2026-12-18)
	if (inDocker) {
		if (bind && !LOOPBACK.test(bind)) return null;
		return { why: bind ? `The remote port is published on ${bind} only, so no other device can reach it.` : 'The remote port is not published on this PC’s network, so no phone can reach build yet.',
			fix: 'Turn it on by running the installer again with -Access lan (Windows: .\\install.ps1 -Access lan; Mac or Linux: ./install.sh --access lan). It keeps your settings and chats.' };
	}
	if (!host || LOOPBACK.test(host)) return { why: `build listens on ${host || '127.0.0.1'} only, so no other device can reach it.`, fix: 'Set HOST to this machine’s network address (or 0.0.0.0) and restart build; the README’s "A phone on your network" has the details.' };
	return null;
}

// the scheme and port a phone uses to reach the remote listener, for the pairing sheet's hints and typed addresses (installer review,
// 2026-12-15: in Docker REMOTE_PORT is the container's 3011, not what the phone opens). Never from the request (the PC's own page is on
// localhost:3009). REMOTE_URLS first (the installer writes it); else in Docker the published host port, BUILD_REMOTE_PORT: plain http
// publishes it to 3011, and the lan profile publishes the same host port to Caddy's 443, so it is then https (REMOTE_TRUSTED_PROXY set)
// on BUILD_REMOTE_PORT, not 443; else the listener's own port over http (a native install: the phone reaches REMOTE_PORT itself).
export function pairReach({ urls = [], port = 0, inDocker = false, publishedPort = 0, tls = false } = {}) {
	for (const o of urls) {
		try { const u = new URL(o), scheme = u.protocol.slice(0, -1); if (scheme === 'http' || scheme === 'https') return { scheme, port: Number(u.port) || (scheme === 'https' ? 443 : 80), base: `${u.protocol}//${u.host}` }; } catch {}
	}
	if (inDocker) return { scheme: tls ? 'https' : 'http', port: publishedPort || port, base: '' };
	return { scheme: 'http', port, base: '' };
}

// the remote listener itself: build's own handler and upgrade handler on a second port, with limits of its own (see Limits above).
// `s.listening` says whether it is really up (a port in use leaves it off: Settings then offers no pairing)
export function listenRemote(http, { port, host, handle, onUpgrade, localPort, limits = {} }) {
	if (port === localPort) { console.error(`[remote] REMOTE_PORT is build's own PORT (${port}): no remote listener (it must be a port of its own)`); return null; }
	const L = { ...LIMITS, ...limits };
	const s = http.createServer({ connectionsCheckingInterval: L.checkMs }, handle);
	Object.assign(s, { headersTimeout: L.headersMs, requestTimeout: L.requestMs }); s.on('upgrade', onUpgrade);
	softCap(s, L.maxConnections, { log: limits.log || ((m) => console.warn(m)), now: limits.now || Date.now });
	s.on('error', (e) => console.error(`[remote] cannot listen on ${host}:${port}: ${e.message}`));
	s.listen(port, host, () => console.log(`remote access on ${host}:${port}: every request needs a paired device`));
	return s;
}

// the soft connection cap (see Limits): sockets in arrival order; over `max`, drop the oldest one that is not paired. Only when every other
// socket is paired does the newcomer go. -> s.connCount() for tests
function softCap(s, max, { log, now }) {
	const open = new Set(); let dropped = 0, lastLog = 0;
	s.on('connection', (sock) => {
		open.add(sock); sock.once('close', () => open.delete(sock));
		if (open.size <= max) return;
		let victim = sock;
		for (const o of open) if (o !== sock && !PAIRED.has(o)) { victim = o; break; }
		open.delete(victim); victim.destroy(); dropped++;
		const t = now();
		if (t - lastLog >= 60_000) { log(`[remote] the remote port is full (${max} connections): dropped ${dropped} connection(s) not from a paired device${victim === sock ? ' (the new one: every other is paired)' : ''}. A flood from the network looks like this; paired devices are kept.`); lastLog = t; dropped = 0; }
	});
	s.connCount = () => open.size;
}

/* Boot warnings (security review, 2026-12-15), like DIRECT_ALLOW's (lib/config.mjs): REMOTE_TRUSTED_PROXY is the one peer whose
   X-Forwarded-For the remote port believes. Naming an address that is also on DIRECT_ALLOW, or in Docker the bridge gateway (every
   client on Docker Desktop arrives as it), lets any client choose the address build shows and checks REMOTE_ALLOW against, and claim
   https. -> the warnings (strings; build still starts). `routeFile` is read for the gateway in Docker only. */
export async function trustedProxyWarnings({ trusted = [], direct = [], inDocker = false, routeFile = '/proc/net/route' } = {}) {
	if (!trusted.length) return [];
	const out = [], said = (ip, why) => out.push(`[remote] REMOTE_TRUSTED_PROXY lists ${ip}, which is ${why}: every client coming that way can say which address it has and that it came over https. Name only the local TLS proxy's own address (docs/features/remote-access.md).`);
	for (const ip of trusted) if (direct.some((d) => d === ip || (d.includes('/') && allowed(ip, [d])))) said(ip, 'on DIRECT_ALLOW too');
	const gw = inDocker ? await defaultGateway(routeFile) : '';
	if (gw && trusted.includes(gw) && !out.some((w) => w.includes(` ${gw},`))) said(gw, "the container's gateway");
	return out;
}
// the IPv4 default gateway from /proc/net/route (destination 00000000; the address in little-endian hex), '' when none or unreadable
export async function defaultGateway(file = '/proc/net/route') {
	let text = ''; try { text = await fs.readFile(file, 'utf8'); } catch { return ''; }
	for (const line of text.split('\n').slice(1)) {
		const f = line.trim().split(/\s+/); if (f[1] !== '00000000' || !/^[0-9A-Fa-f]{8}$/.test(f[2] || '')) continue;
		const n = parseInt(f[2], 16); return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24].join('.');
	}
	return '';
}
