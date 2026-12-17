// The local TLS authority's PUBLIC root certificate (docs/features/remote-access.md "One-tap certificate"; phone pairing plan
// 2026-12-16). In the `lan` compose profile Caddy signs build's remote address with its own authority (`tls internal`) and serves that
// authority's root certificate, and only it, at /pair/build-local-ca.crt (docker/Caddyfile.lan pins the one file: never root.key).
// build never mounts Caddy's data: it asks Caddy for that same public file over the compose network, so what the PC's Pair a device
// sheet shows (the fingerprint) and what the iPhone profile carries are always the certificate phones are actually served.
//   localCa({ origin, host })  origin: Caddy's https origin on the compose network (https://<REMOTE_TRUSTED_PROXY>; LOCAL_CA_ORIGIN for tests),
//     host: a name its site answers to (LAN_HOST).
//     .get()  -> { der, pem, fingerprint 'AA:BB:..', subject, notAfter } or null (no lan profile, Caddy down, an older Caddyfile
//             without the route, not a CA certificate). One request at a time; a good answer is kept 10 minutes, a miss 30 s.
//   mobileconfig(ca, { label }) -> the iPhone/iPad configuration profile (unsigned: iOS shows it as "Not Verified", as for any
//     self-made profile) holding the root as a com.apple.security.root payload. Identifiers come from the fingerprint, so the same
//     certificate always makes the same profile (installing it twice replaces it).
import https from 'node:https';
import { X509Certificate, createHash } from 'node:crypto';
import { isIP } from 'node:net';

export const CA_PATH = '/pair/build-local-ca.crt';
export const PROFILE_PATH = '/pair/build-local-ca.mobileconfig';
const MAX_BYTES = 16 * 1024;

// PEM (one certificate) -> the parsed root, or null when it is not one CA certificate
export function parseRoot(pem) {
	const m = /-----BEGIN CERTIFICATE-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END CERTIFICATE-----/.exec(String(pem || ''));
	if (!m) return null;
	try {
		const der = Buffer.from(m[1].replace(/\s+/g, ''), 'base64'), x = new X509Certificate(der);
		if (!x.ca) return null;
		const fingerprint = createHash('sha256').update(der).digest('hex').toUpperCase().match(/../g).join(':');
		return { der, pem: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`, fingerprint, subject: x.subject.replace(/\n/g, ', '), notAfter: new Date(x.validTo).getTime() || null };
	} catch { return null; }
}

// one GET of Caddy's public root over the compose network. rejectUnauthorized is off on purpose: this IS the authority being fetched
// (build does not trust it), from Caddy's fixed address on the project's own network; only a public certificate comes back.
function fetchRoot({ proxy, host, port = 443, timeoutMs = 3000 }) {
	return new Promise((resolve) => {
		const req = https.request({ host: proxy, port, path: CA_PATH, method: 'GET', headers: { host, accept: '*/*' }, servername: isIP(host) ? undefined : host, rejectUnauthorized: false, timeout: timeoutMs, agent: false }, (res) => {
			if (res.statusCode !== 200) { res.resume(); return resolve(null); }
			const parts = []; let n = 0;
			res.on('data', (c) => { n += c.length; if (n > MAX_BYTES) { req.destroy(); resolve(null); } else parts.push(c); });
			res.on('end', () => resolve(parseRoot(Buffer.concat(parts).toString('latin1'))));
			res.on('error', () => resolve(null));
		});
		req.on('timeout', () => req.destroy());
		req.on('error', () => resolve(null));
		req.end();
	});
}

export function localCa({ origin = '', host = '', fetch = fetchRoot, now = Date.now, okMs = 600_000, missMs = 30_000 } = {}) {
	let kept = null, until = 0, flight = null, proxy = '', port = 443;
	try { const u = new URL(origin); if (u.protocol === 'https:') { proxy = u.hostname.replace(/^\[|\]$/g, ''); port = Number(u.port) || 443; } } catch {}
	const on = Boolean(proxy && host);
	async function get() {
		if (!on) return null;
		if (now() < until) return kept;
		if (!flight) flight = Promise.resolve(fetch({ proxy, host, port })).catch(() => null).then((ca) => { kept = ca; until = now() + (ca ? okMs : missMs); flight = null; return ca; });
		return flight;
	}
	return { on, get };
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// a stable UUID (v4 layout) from the fingerprint and a salt, so the same root makes the same profile
const uuid = (fp, salt) => { const h = createHash('sha256').update(`${salt}:${fp}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase(); };

export function mobileconfig(ca, { label = 'build' } = {}) {
	const id = ca.fingerprint.replace(/:/g, '').slice(0, 16).toLowerCase(), name = `${label} local certificate`;
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadContent</key>
	<array>
		<dict>
			<key>PayloadCertificateFileName</key>
			<string>build-local-ca.cer</string>
			<key>PayloadContent</key>
			<data>${ca.der.toString('base64')}</data>
			<key>PayloadDescription</key>
			<string>Lets this device open build on your PC over https without a warning.</string>
			<key>PayloadDisplayName</key>
			<string>${xml(ca.subject.split(', ').find((p) => p.startsWith('CN='))?.slice(3) || name)}</string>
			<key>PayloadIdentifier</key>
			<string>build.local-ca.${id}.root</string>
			<key>PayloadType</key>
			<string>com.apple.security.root</string>
			<key>PayloadUUID</key>
			<string>${uuid(ca.fingerprint, 'root')}</string>
			<key>PayloadVersion</key>
			<integer>1</integer>
		</dict>
	</array>
	<key>PayloadDescription</key>
	<string>The certificate authority of build on your PC (${xml(label)}). Its SHA-256 fingerprint is ${ca.fingerprint}: compare it with the one on the PC (Settings, Phones and other devices, Pair a device).</string>
	<key>PayloadDisplayName</key>
	<string>${xml(name)}</string>
	<key>PayloadIdentifier</key>
	<string>build.local-ca.${id}</string>
	<key>PayloadRemovalDisallowed</key>
	<false/>
	<key>PayloadType</key>
	<string>Configuration</string>
	<key>PayloadUUID</key>
	<string>${uuid(ca.fingerprint, 'profile')}</string>
	<key>PayloadVersion</key>
	<integer>1</integer>
</dict>
</plist>
`;
}
