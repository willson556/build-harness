// Cloudflare Access in front of the Cloudflare Tunnel option (Ben, 2026-12-18: "Check it, refuse without"; docs/features/remote-access.md
// "Tailscale and Cloudflare Tunnel"). The tunnel puts build's login-only remote port on the internet behind a Cloudflare Access login. build
// does not just trust that Access is there: every request that arrives from the cloudflared container (CLOUDFLARE_PROXY, its fixed compose
// address) must carry Cloudflare's signed token (Cf-Access-Jwt-Assertion, added by Cloudflare's edge after the Access login) for THIS
// application: RS256, signed by a key of the team's certificate list, issuer https://<team>.cloudflareaccess.com, audience CF_ACCESS_AUD,
// within its time. Anything else is refused, so a missing or misconfigured Access application never leaves the pairing page on the open
// internet. Passing Access does NOT pair a device (Ben, same card: "Still pair"): the remote port's own rules apply after this.
// Fails closed: CLOUDFLARE_PROXY set without a team and an audience refuses everything that comes through the tunnel.
//   cfAccess({ peer, team, aud, certsUrl })
//     .from(req)   did this request come from the cloudflared container?
//     .verify(req) -> { ok: true, email } | { ok: false, why } | null (the team's keys are not loaded yet: call .load(), then again)
//     .load()      fetches the team's keys (one request at a time; at most every 30 s after a failure); kept an hour, fetched again when
//                  a token names a key that is not in the list (Cloudflare rotates them)
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

const KEYS_MS = 3600_000, RETRY_MS = 30_000, SKEW_S = 60, MAX_TOKEN = 16 * 1024;
export const teamName = (t) => String(t || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.cloudflareaccess\.com\/?.*$/, '');
const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

async function getJson(url, timeoutMs = 5000) {
	const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
	if (!r.ok) throw new Error(`${url} answered ${r.status}`);
	return r.json();
}

export function cfAccess({ peer = '', team = '', aud = '', certsUrl = '', trusted = [], fetchJson = getJson, now = Date.now } = {}) {
	const t = teamName(team), issuer = t ? `https://${t}.cloudflareaccess.com` : '';
	const url = certsUrl || (t ? `${issuer}/cdn-cgi/access/certs` : '');
	const ready = Boolean(t && /^[a-z0-9-]{1,63}$/.test(t) && aud);
	let keys = null, keysAt = 0, lastTry = -Infinity, flight = null;
	// from cloudflared itself, or relayed by another trusted proxy whose last X-Forwarded-For hop is cloudflared (a tunnel pointed at the LAN
	// Caddy instead of build:3011 must not skip the check; review, 2026-12-18). Read before the remote port's admission drops those headers.
	const from = (req) => {
		if (!peer) return false;
		const p = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
		if (p === peer) return true;
		if (!trusted.includes(p)) return false;
		return String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean).pop()?.replace(/^::ffff:/, '') === peer;
	};

	function load() {
		if (!ready) return Promise.reject(new Error('Cloudflare Access is not set up in build (CF_ACCESS_TEAM and CF_ACCESS_AUD)'));
		if (flight) return flight;
		if (now() - lastTry < RETRY_MS) return Promise.reject(new Error('the Cloudflare Access keys were fetched moments ago')); // every fetch, failing or not (review: a failing list was fetched per request)
		lastTry = now();
		flight = Promise.resolve(fetchJson(url)).then((j) => {
			const m = new Map();
			for (const k of j?.keys || []) { if (k?.kid && k.kty === 'RSA') { try { m.set(k.kid, createPublicKey({ key: k, format: 'jwk' })); } catch {} } }
			if (!m.size) throw new Error('the Cloudflare Access certificate list has no RSA keys');
			keys = m; keysAt = now(); return m;
		}).finally(() => { flight = null; });
		return flight;
	}

	function verify(req) {
		if (!ready) return { ok: false, why: 'This address goes through a Cloudflare Tunnel, but build has no Cloudflare Access team and audience set (CF_ACCESS_TEAM, CF_ACCESS_AUD), so it refuses everything that comes this way. Run the installer with the Cloudflare option again.' };
		const tok = String(req.headers['cf-access-jwt-assertion'] || '');
		if (!tok) return { ok: false, why: 'This request did not come through a Cloudflare Access login. The tunnel\u2019s hostname needs an Access application in front of it (SECURITY.md).' };
		if (tok.length > MAX_TOKEN) return { ok: false, why: 'Cloudflare Access token too long.' };
		const parts = tok.split('.');
		if (parts.length !== 3) return { ok: false, why: 'Cloudflare Access token is not a JWT.' };
		let head, body;
		try { head = b64json(parts[0]); body = b64json(parts[1]); } catch { return { ok: false, why: 'Cloudflare Access token is not readable.' }; }
		if (!head || typeof head !== 'object' || !body || typeof body !== 'object') return { ok: false, why: 'Cloudflare Access token is not readable.' };
		if (head.alg !== 'RS256' || typeof head.kid !== 'string') return { ok: false, why: 'Cloudflare Access token is not RS256.' };
		if (!keys || (!keys.has(head.kid) && now() - keysAt > RETRY_MS)) return null; // fetch the list (first use, or a rotated key)
		const key = keys.get(head.kid);
		if (!key) return { ok: false, why: 'Cloudflare Access token signed by an unknown key.' };
		let good = false;
		try { good = cryptoVerify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url')); } catch {}
		if (!good) return { ok: false, why: 'Cloudflare Access token signature does not match.' };
		const s = now() / 1000, auds = Array.isArray(body.aud) ? body.aud : [body.aud];
		if (String(body.iss || '').toLowerCase() !== issuer) return { ok: false, why: 'Cloudflare Access token from another team.' };
		if (!auds.includes(aud)) return { ok: false, why: 'Cloudflare Access token for another application.' };
		if (!(typeof body.exp === 'number' && body.exp + SKEW_S > s) || (typeof body.nbf === 'number' && body.nbf - SKEW_S > s)) return { ok: false, why: 'Cloudflare Access login expired: sign in again.' };
		if (now() - keysAt > KEYS_MS) load().catch(() => {}); // refresh in the background; the old list stays good meanwhile
		return { ok: true, email: typeof body.email === 'string' ? body.email : '' };
	}
	return { on: Boolean(peer), ready, from, verify, load };
}

// the server's hooks (server.mjs stays at its size): the boot warnings, one log line a minute for refusals, and the two checks.
//   cfGate(cfg).http(req, deny, retry) -> true when it answered (refused, or waiting for the keys and then calling retry())
//   cfGate(cfg).ws(req)                -> null (go on) or { status, why } for a WebSocket refusal
export function cfGate({ peer = '', team = '', aud = '', certsUrl = '', announce = true, warn = (m) => console.warn(m), ...rest } = {}) {
	const c = cfAccess({ peer, team, aud, certsUrl, ...rest });
	let logAt = 0;
	const denied = (why) => { const t = Date.now(); if (t - logAt > 60_000) { logAt = t; warn(`[denied cloudflare] ${why} (at most one such line a minute)`); } };
	if (c.on && !c.ready && announce) warn('[remote] CLOUDFLARE_PROXY is set but CF_ACCESS_TEAM or CF_ACCESS_AUD is not: everything through the Cloudflare Tunnel is refused until they are (run the installer with the Cloudflare option again).');
	if (c.on && c.ready) c.load().catch((e) => warn(`[remote] Cloudflare Access keys: ${e.message} (fetched again on the first request)`));
	function http(req, deny, retry) {
		if (!c.from(req)) return false;
		const v = c.verify(req);
		if (v === null) { c.load().then(retry, (e) => { denied(`keys: ${e.message}`); deny(503, 'build could not check the Cloudflare Access login just now. Try again in a minute.\n'); }); return true; }
		if (v.ok) return false;
		denied(v.why); deny(403, v.why + '\n'); return true;
	}
	async function ws(req) {
		if (!c.from(req)) return null;
		let v = c.verify(req);
		if (v === null) { try { await c.load(); v = c.verify(req); } catch (e) { denied(`keys: ${e.message}`); return { status: 503, why: 'Cloudflare Access login could not be checked' }; } }
		if (v?.ok) return null;
		denied(v?.why || 'no token'); return { status: 403, why: v?.why || 'Cloudflare Access login required' };
	}
	return { ...c, http, ws };
}
