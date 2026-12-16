// The Host header check (remote access design step 0, docs/features/remote-access.md; Ben, 2026-12-15: ships with the login).
// DNS rebinding: a web page on evil.example re-points its own name at 127.0.0.1 (or the PC's LAN address), and the browser then sends
// that page's requests to build as same-origin. A same-origin GET carries no Origin header, so originOk() in server.mjs cannot see it,
// and on a packaged PC Docker delivers it from the gateway, which DIRECT_ALLOW lets in with no lock. The browser still names the
// attacker's host in `Host`, which is what this checks: build answers only to names it knows.
//   allowed: no Host at all (HTTP/1.0 tools; a browser always sends one), any IP literal (v4, or v6 in brackets: rebinding needs a name),
//   `localhost`, and the configured names (the PUBLIC_ORIGIN, ORIGINS and REMOTE_URLS hosts, plus ALLOWED_HOSTS). The port is not
//   compared (the attacker's page would have to be on build's own port anyway). A trailing dot is the same name.
// One helper for the HTTP handler and the WebSocket upgrade of both listeners (server.mjs); never the control socket (a Unix socket no
// browser can reach; its clients send `Host: localhost` or anything). The public share listener gets the same check through hostGuard()
// (security review, 2026-12-15), with its own names (SHARE_ORIGIN, SHARE_BASE, PUBLIC_ORIGIN, ALLOWED_HOSTS).
import { isIP } from 'node:net';

// the bare host name of a Host header, lower-case, without port, brackets or one trailing dot; null = not a host name at all
export function hostName(header) {
	const m = /^(\[[0-9a-f:.]+\]|[a-z0-9_.-]+)(?::(\d{1,5}))?$/i.exec(String(header));
	if (!m) return null;
	let h = m[1].toLowerCase();
	if (h.startsWith('[')) { h = h.slice(1, -1); return isIP(h) === 6 ? h : null; }
	if (h.endsWith('.')) h = h.slice(0, -1);
	return h && !h.startsWith('.') && !h.includes('..') ? h : null;
}
// the host of an origin or URL (https://build.example.com:8443 -> build.example.com), or null
export function originHost(o) { try { const u = new URL(String(o)); return u.hostname ? hostName(u.host) : null; } catch { return null; } }
export const isIpHost = (h) => isIP(h) !== 0;
export const isLoopbackHost = (h) => h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);

// makeHostCheck({ names }) -> (hostHeader) => true when build may answer it. names: host names or origins/URLs (each reduced to its host)
export function makeHostCheck({ names = [] } = {}) {
	const known = new Set(['localhost']);
	for (const n of names) { const h = /:\/\//.test(String(n)) ? originHost(n) : hostName(String(n).trim()); if (h) known.add(h); }
	const check = (header) => {
		if (header === undefined || header === '') return true;
		const h = hostName(header);
		return h !== null && (isIP(h) !== 0 || known.has(h));
	};
	check.names = [...known];
	return check;
}
// In Docker (BUILD_IN_DOCKER=1), the local listener is published on 127.0.0.1 only: a browser that reaches it by a LAN address means the
// port was published wider by hand. Said, not silently served (design §2, layer 4); a forged Host gets past it, so it is a check, not a barrier.
export const localOnlyRefused = (header) => { const h = header ? hostName(header) : null; return Boolean(h) && isIP(h) !== 0 && !isLoopbackHost(h); };

// wrap a listener's request handler (or, with `refuse`, its upgrade handler: refuse(socket, status, msg)) so an unknown Host gets a 403 first
const UNKNOWN = 'Unknown host name: this listener answers only to its own addresses.';
export function hostGuard(check, handler, { refuse = null, log = (m) => console.warn(m) } = {}) {
	return (req, resOrSocket, head) => {
		if (check(req.headers.host)) return handler(req, resOrSocket, head);
		log(`[denied host] ${String(req.headers.host).slice(0, 80)} ${refuse ? 'WS' : req.method}`); // not the path: on the share listener it holds a link's token
		if (refuse) return refuse(resOrSocket, 403, UNKNOWN);
		resOrSocket.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close' }); resOrSocket.end(UNKNOWN + '\n');
	};
}
