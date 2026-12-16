// Per-chat tokens for the control socket's TCP door (Windows host mode; docs/features/packaging.md "Windows host mode: control tools").
// A chat that runs on the Windows host cannot reach the Unix control socket inside the container, so server.mjs also listens on a TCP
// port (CTL_TCP_PORT, published on the host's 127.0.0.1 only) and a connection must present a token: `Authorization: Bearer <token>`.
// build mints one token per host chat process (lib/host-chat.mjs hostStart), binds it to that chat's id, hands it to the chat's claude in
// its environment only (never args, logs or the transcript), and revokes it when that process ends (lib/chat.mjs Live.closed). In memory
// only: a restart of build ends every host chat's connection anyway, and the next wake mints a new one.
import crypto from 'node:crypto';

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

export class CtlTokens {
	constructor() { this.byChat = new Map(); } // chat id -> { token, digest }
	// a fresh token for this chat; an older one of the same chat stops working
	mint(chat) {
		const token = crypto.randomBytes(32).toString('base64url');
		this.byChat.set(chat, { token, digest: digest(token) });
		return token;
	}
	// ends the token (only that one: a newer process of the same chat keeps its own)
	revoke(chat, token) {
		const e = this.byChat.get(chat);
		if (e && (token === undefined || e.token === token)) this.byChat.delete(chat);
	}
	// the chat id this token belongs to, or null. Every live token is compared in constant time, so nothing is learned from the time taken.
	check(token) {
		if (typeof token !== 'string' || !token || token.length > 200) return null;
		const d = digest(token); let found = null;
		for (const [chat, e] of this.byChat) if (crypto.timingSafeEqual(d, e.digest)) found = chat;
		return found;
	}
	get size() { return this.byChat.size; }
}
export const ctlTokens = new CtlTokens();

// "Authorization: Bearer <token>" -> the token or ''
export const bearerOf = (h) => /^Bearer ([A-Za-z0-9_-]{1,200})$/.exec(String(h || ''))?.[1] || '';
// Host header of a request on the door: only the names a process on this PC (or the container itself) uses, so a browser page that
// rebinds a name to 127.0.0.1 is refused before the token is even looked at.
export const hostOk = (h) => /^(127\.0\.0\.1|localhost|\[::1\]|host\.docker\.internal)(:\d+)?$/i.test(String(h || ''));

// One request on the door: { chat } when it may go on (the chat its token belongs to), else { status, msg } to refuse it with. Host first, then the token.
export function doorGate(req, tokens = ctlTokens) {
	if (!hostOk(req.headers?.host)) return { status: 403, msg: 'wrong Host\n', why: `Host ${String(req.headers?.host).slice(0, 80)}` };
	const have = req.headers?.authorization, chat = tokens.check(bearerOf(have));
	return chat ? { chat } : { status: 401, msg: 'token required\n', why: `${have ? 'bad' : 'no'} token` };
}

// A token speaks for its own chat in the query string too: `from` (board updates, reply) and `watcher` (follows) name the caller. A value that
// names another chat is refused (403); a number is an offset (jobs log), not a chat. null = fine.
export function queryGate(url, chat) {
	let q; try { q = new URL(url, 'http://x').searchParams; } catch { return null; }
	for (const k of ['from', 'watcher']) for (const v of q.getAll(k)) if (v && v !== chat && !/^\d+$/.test(v)) return { status: 403, msg: 'this token belongs to another chat\n', why: `?${k}= another chat` };
	return null;
}
// set when the door's listener failed (the port is taken): hostCtlStart then gives no chat a token or an entry pointing at nothing
export const doorStatus = { failed: false };

// The TCP door's listener around server.mjs's request handler (Windows host mode only; cfg = ctlTcp() from lib/config.mjs). `door.server` is null when off.
// door.gate(req): null for a request that did not come in on the door, else { chat } (go on; `chat` is also set on req.ctlChat) or { status, msg } (refuse it).
export function openDoor(handle, cfg, { http, who, tokens = ctlTokens, log = console }) {
	const door = { server: null, who: { ...who, ip: 'ctl-tcp' }, gate: () => null, listen() {}, close() {} };
	if (!cfg.on) return door;
	const server = door.server = http.createServer(handle);
	server.maxConnections = 64; server.headersTimeout = 15_000;
	door.gate = (req) => {
		if (req.socket.server !== server) return null;
		let g = doorGate(req, tokens);
		if (g.chat) g = queryGate(req.url, g.chat) || g;
		if (g.chat) req.ctlChat = g.chat; else log.warn(`[ctl-tcp] refused ${req.socket.remoteAddress}: ${g.why}`);
		return g;
	};
	door.listen = () => {
		server.on('error', (e) => { doorStatus.failed = true; log.warn(`[ctl-tcp] cannot listen on ${cfg.bind}:${cfg.port}: ${e.message}; control door off`); });
		server.listen(cfg.port, cfg.bind, () => { doorStatus.failed = false; log.log(`control door (per-chat tokens) on ${cfg.bind}:${cfg.port}`); });
	};
	door.close = () => server.close();
	return door;
}
