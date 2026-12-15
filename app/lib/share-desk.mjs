/* Desktops on public share links (Ben, 2026-12-03; proposal docs/research/2026-12-03-public-desktop-share-proposal.md). He chose:
   "same performance as the regular desktop view, but view only, no controls"; shown "only while the display is attached and active"
   = linked to the shared chat, running, AND recently used (he has it open, or Claude acted on it in the last 10 minutes); each tunnel
   machine or RDP/VNC session confirmed once past a warning; a Pause button.

   A viewer's picture is noVNC over a WebSocket on the PUBLIC listener (SHARE_PORT), /s/<token>/desk/<handle>/ws, piped through
   lib/rfb-viewonly.mjs (input, clipboard and resizing never pass). <handle> is opaque (a hash of the token and the desktop), so the
   page never learns a desktop number or a machine's name.

   A stream lives only while ALL hold, re-judged on every share change, every desktop change and every 2 s: public links on, the
   token still the chat's, Show desktops on, not paused, the desktop still the chat's (forChat), confirmed if it is a tunnel machine
   or an RDP/VNC session, and in use. The moment one fails the socket is closed; the page shows why from its next /data poll. */
import { createHash } from 'node:crypto';
import net from 'node:net';
import { bridge, refuse } from './wsbridge.mjs';
import { viewOnly } from './rfb-viewonly.mjs';

export const ACTIVE_MS = 10 * 60_000;
const LIMITS = { perDesk: 5, total: 10, perIp: 2, triesPerMin: 30, handshakeMs: 10_000 };

// what a confirmation is tied to: that exact machine (its relay id: a copycat inheriting the name does not get it) or that session
// of a desktop (its start time: a later desktop on the same number does not get it)
// (an RDP/VNC session: its own start, since remote_connect reuses a host's desktop for a new session)
export const deskKey = (d) => (d.kind === 'tunnel' ? `tunnel:${d.tunnel?.id || d.id}` : d.remote ? `remote:${d.id}:${d.remote.at || d.created || 0}` : `own:${d.id}:${d.created || 0}`);
// an IPv6 caller counts by its /64 (one host can hold a whole one), IPv4 by its address
// (expanded first, so "2001:db8::1" and "2001:db8::2" are one caller; an IPv4-mapped address is its IPv4)
export function who64(ip) {
	ip = String(ip).toLowerCase().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1').split('%')[0];
	if (!ip.includes(':')) return ip;
	const [a, b] = ip.split('::'), head = a ? a.split(':') : [], tail = b !== undefined && b ? b.split(':') : [];
	const groups = b === undefined ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
	return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}
export const needsOk = (d) => d.kind === 'tunnel' || Boolean(d.remote) || Boolean(d.docked); // docked: another chat's desktop (or his own) docked in this one
const LABEL = { tunnel: 'Remote machine', remote: 'Remote desktop', own: 'Desktop' };
const kindOf = (d) => (d.kind === 'tunnel' ? 'tunnel' : d.remote ? 'remote' : 'own');

export class ShareDesks {
	constructor({ shares, desktops, activeMs = ACTIVE_MS, limits = {}, log = console, now = () => Date.now() }) {
		Object.assign(this, { shares, desktops, activeMs, log, now, limits: { ...LIMITS, ...limits } });
		this.conns = new Set(); // { sid, id, ip, at, sock }
		this.tries = new Map(); // ip -> { at, n }
		shares.onChange = () => this.recheck();
		desktops.publicInfo = (id) => this.info(id);
		// a desktop stopped, taken out of the chat or left idle: re-judged at once (once per tick however many changes come)
		const prev = desktops.onChange; let soon = false;
		desktops.onChange = (d) => { prev(d); if (!soon && this.conns.size) { soon = true; queueMicrotask(() => { soon = false; this.recheck(); }); } };
		this.timer = null; // runs only while someone watches (tick)
	}
	tick() {
		if (this.conns.size && !this.timer) { this.timer = setInterval(() => this.recheck(), 2000); this.timer.unref?.(); }
		else if (!this.conns.size && this.timer) { clearInterval(this.timer); this.timer = null; }
	}
	handle(token, d) { return createHash('sha256').update(`${token}:${deskKey(d)}`).digest('hex').slice(0, 16); }
	active(d) { return (d.viewers || 0) > 0 || (d.agentAt && this.now() - d.agentAt < this.activeMs); }
	/* every desktop of a shared chat with its public state: live | idle | hidden (waits for his confirmation) | paused | off (Show
	   desktops is off, or links are off) */
	judge(sid) {
		const l = this.shares.of(sid);
		if (!l) return [];
		const on = this.shares.enabled && l.desk;
		return this.desktops.forChat(sid, true).filter((d) => d.kind === 'own' || d.kind === 'tunnel').map((d) => {
			const key = deskKey(d), ok = !needsOk(d) || Boolean(l.deskOk?.[key]);
			const state = !on ? 'off' : !ok ? 'hidden' : l.paused ? 'paused' : this.active(d) ? 'live' : 'idle';
			return { d, key, ok, state, handle: this.handle(l.token, d) };
		});
	}
	// what the public page is told (in /data): only desktops he let through, by handle and a generic label; null = none at all
	forPage(sid) {
		const l = this.shares.of(sid);
		if (!l?.desk) return null;
		const shown = this.judge(sid).filter((j) => j.ok && j.state !== 'off');
		if (!shown.length) return null;
		const n = {}; const count = (k) => shown.filter((j) => kindOf(j.d) === k).length;
		return shown.map((j) => { const k = kindOf(j.d); n[k] = (n[k] || 0) + 1; return { id: j.handle, label: LABEL[k] + (count(k) > 1 ? ` ${n[k]}` : ''), width: j.d.width || null, height: j.d.height || null, state: j.state }; });
	}
	// for the chat's settings sheet: each of its desktops, its state and whether it waits for his confirmation (key = what to confirm)
	mine(sid) {
		return this.judge(sid).map((j) => ({ id: j.d.id, name: j.d.kind === 'tunnel' ? j.d.display : j.d.remote ? `${j.d.remote.protocol.toUpperCase()} · ${j.d.remote.host}` : j.d.label || `Desktop :${j.d.id}`,
			kind: kindOf(j.d), state: j.state, needsOk: needsOk(j.d), ok: j.ok, key: j.key, viewers: [...this.conns].filter((c) => c.sid === sid && c.id === j.d.id).length }));
	}
	// for Ben's own views (Desktops.pub().public): which shared chats show this desktop, in what state, and who is watching
	info(id) {
		id = String(id);
		const r = this.desktops.recs.get(id); if (!r) return null;
		const sids = [...new Set([r.session, ...this.desktops.chatsOf(id)].filter(Boolean))]; // the chat that started it, and the ones it is docked in
		const chats = [];
		for (const sid of sids) {
			const l = this.shares.of(sid); if (!l?.desk || !this.shares.enabled) continue;
			const j = this.judge(sid).find((x) => x.d.id === id); if (!j) continue;
			chats.push({ session: sid, state: j.state, key: j.key, needsOk: needsOk(j.d), viewers: [...this.conns].filter((c) => c.sid === sid && c.id === id).length });
		}
		if (!chats.length) return null;
		return { viewers: chats.reduce((a, c) => a + c.viewers, 0), chats };
	}
	watching(id) { return [...this.conns].filter((c) => c.id === String(id)).length; }
	// close every stream that may no longer run
	recheck() {
		this.tick();
		for (const c of [...this.conns]) {
			const j = this.judge(c.sid).find((x) => x.d.id === c.id);
			const why = !this.shares.of(c.sid) || this.shares.of(c.sid).token !== c.token || !this.shares.enabled ? 'link off' : !j ? 'not this chat\'s desktop any more' : j.state !== 'live' ? j.state : null;
			if (why) this.cut(c, why);
		}
	}
	// a bridged stream's own onClose does the counting; one still waiting for its desktop is just dropped
	cut(c, why) {
		if (c.cutting) return; c.cutting = true;
		this.log.log(`[share] desk ${c.id} viewer cut (${c.ip}): ${why}`);
		if (!c.bridged) { this.conns.delete(c); this.tick(); }
		try { c.sock.destroy(); } catch {}
		if (!c.bridged) this.changed(c.id);
	}
	changed(id) { const r = this.desktops.recs.get(String(id)); if (r) this.desktops.changed(r); }

	// the share listener's 'upgrade' handler: /s/<token>/desk/<handle>/ws
	upgrade(req, socket, head, trusted) {
		socket.on('error', () => {});
		const ip = trusted(req);
		if (!ip) { try { socket.destroy(); } catch {} return; }
		const who = who64(ip), now = this.now();
		let t = this.tries.get(who); if (!t || now - t.at > 60_000) { t = { at: now, n: 0 }; this.tries.set(who, t); }
		if (++t.n > this.limits.triesPerMin) return refuse(socket, 503, 'Too many tries. Wait a minute.');
		if (this.tries.size > 1000) for (const [k, v] of this.tries) if (now - v.at > 60_000) this.tries.delete(k);
		const m = /^\/s\/([0-9a-f]{32})\/desk\/([0-9a-f]{16})\/ws$/.exec(String(req.url || '').split('?')[0]);
		const sid = m && this.shares.session(m[1]);
		const j = sid && this.judge(sid).find((x) => x.handle === m[2]);
		if (!j) return refuse(socket, 404, 'Not found.');
		if (j.state !== 'live') return refuse(socket, 409, j.state);
		const id = j.d.id, open = [...this.conns];
		if (open.length >= this.limits.total || open.filter((c) => c.id === id).length >= this.limits.perDesk) return refuse(socket, 503, 'Too many people are watching. Try again later.');
		if (open.filter((c) => c.ip === who).length >= this.limits.perIp) return refuse(socket, 503, 'This address is watching enough already.');
		const c = { sid, id, ip: who, at: now, token: m[1], sock: socket };
		this.conns.add(c); this.tick(); // counted before the desktop's socket is ready, so parallel tries cannot all slip under the limits
		this.desktops.ensure(id).then(() => {
			if (!this.conns.has(c) || c.cutting || socket.destroyed) { this.conns.delete(c); this.tick(); return; }
			const up = net.connect(this.desktops.sock(id));
			// a viewer that has not finished the RFB handshake in 10 s gives its slot back (review: slots held by half-open sockets)
			const filt = viewOnly(up, { name: 'Shared desktop', handshakeMs: this.limits.handshakeMs, onError: (e) => this.log.warn(`[share] desk ${id} viewer (${who}): ${e.message}`) });
			// counted BEFORE bridge(): it can call onClose before it returns (a close frame in the first packet), which must find it counted
			c.bridged = true; c.opened = true; this.desktops.publicOpen?.(id);
			const closed = (why) => {
				if (!this.conns.delete(c)) return;
				if (c.opened) { c.opened = false; this.desktops.publicClose?.(id); }
				this.log.log(`[share] desk ${id} viewer left (${who}) after ${Math.round((this.now() - c.at) / 1000)} s: ${why}`);
				this.tick(); this.changed(id);
			};
			if (!bridge(req, socket, head, filt, { onClose: closed })) return closed('handshake refused');
			this.log.log(`[share] desk ${id} viewer on (${who}) in chat ${sid.slice(0, 8)}`);
			this.changed(id);
		}, (e) => { this.conns.delete(c); this.tick(); refuse(socket, e.status === 404 ? 404 : 503, 'The desktop is not available.'); });
	}
}
