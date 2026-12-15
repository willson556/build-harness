// The sign-in gate's pass (Ben, 2026-12-05: build open outside LAN/VPN behind the Google login, "gate header" chosen).
// The Pi's Caddy adds `X-Build-Gate: <secret>` only on its route that has already checked the Google sign-in; the Siri Shortcut
// route (no sign-in) strips it. caller() in server.mjs lets an X-Forwarded-For that is not on ALLOW_IPS in only when the header
// carries the secret, so if the Pi ever lost its login rule, build would still refuse outside addresses.
// The secret comes from PROXY_GATE_SECRET (the unit's EnvironmentFile); lib/config.mjs builds PROXY_GATE from it and takes it out of process.env at load,
// so no chat, shell or job build starts ever inherits it. Unset or shorter than 32 characters = no gate: ALLOW_IPS alone, as before.
import { createHash, timingSafeEqual } from 'node:crypto';

export const GATE_HEADER = 'x-build-gate';
const digest = (s) => createHash('sha256').update(String(s)).digest();

// makeGate(secret) -> (req) => true when the request carries the pass. It always removes the header from the request, so nothing a
// route proxies or logs ever sees it. No usable secret = always false (ALLOW_IPS alone decides).
export function makeGate(secret) {
	const want = typeof secret === 'string' && secret.trim().length >= 32 ? digest(secret.trim()) : null;
	return (req) => {
		const value = req.headers[GATE_HEADER]; delete req.headers[GATE_HEADER];
		return Boolean(want) && typeof value === 'string' && value.length > 0 && timingSafeEqual(digest(value.trim()), want);
	};
}
