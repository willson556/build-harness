/* A view-only RFB proxy for public share links (Ben, 2026-12-03: "same performance as the regular desktop view, but view only, no
   controls"). It sits between a public viewer (noVNC over a WebSocket on the share listener, lib/share-desk.mjs) and a desktop's
   unix socket (Xvnc, x0vncserver or `tunnel vnc`), and ends RFB on both sides:
   - Upstream it is the client: RFB 3.8 (or 3.7), security None, ClientInit with shared=1 (a viewer can never ask for an exclusive
     connection and cut Ben off), then its OWN SetPixelFormat (32 bpp, depth 24, true colour).
   - Downstream it is the server: RFB 3.8, security None, a ServerInit with the desktop's size, that pixel format and a generic name
     (the real one can carry a host name).
   - Viewer → desktop: only SetPixelFormat (the forced one, dropped: it is already in force), SetEncodings (narrowed to ALLOWED_ENC),
     FramebufferUpdateRequest, EnableContinuousUpdates and Fence go through. Key, pointer, clipboard, resize and anything else are
     dropped; a message whose length cannot be known closes the connection.
   - Desktop → viewer: every message is parsed to its end; FramebufferUpdate rectangles must use an encoding in ALLOWED_ENC (they are
     passed through as bytes, never decoded); ServerCutText (the desktop's clipboard) and Bell are dropped; anything else closes.
   So no input can reach the desktop and no clipboard can leave it, whatever the page runs. */
import { Duplex } from 'node:stream';

// encodings the viewer may get: Raw, CopyRect, Tight, ZRLE (parsed by length), JPEG quality and compression levels, DesktopSize,
// LastRect, Cursor, ExtendedDesktopSize, Fence, ContinuousUpdates. Not: DesktopName (a host name), clipboard, QEMU keys, xvp,
// extended mouse buttons, Hextile/RRE/Zlib/TightPNG/JPEG/H.264 (more to parse, nothing gained over Tight).
export const ENC = { raw: 0, copyRect: 1, tight: 7, zrle: 16, desktopSize: -223, lastRect: -224, cursor: -239, extDesktopSize: -308, fence: -312, contUpdates: -313 };
// what a FramebufferUpdate rectangle may be (the rest of the list only switches features on)
const RECT_ENC = new Set([ENC.raw, ENC.copyRect, ENC.tight, ENC.zrle, ENC.desktopSize, ENC.lastRect, ENC.cursor, ENC.extDesktopSize]);
export const allowedEnc = (e) => Object.values(ENC).includes(e) || (e >= -32 && e <= -23) || (e >= -256 && e <= -247);
// the one pixel format: what noVNC sends (little endian, red in the low byte); Tight then sends 3-byte pixels
export const PIXEL_FORMAT = Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]);
const BPP = 4, TPIXEL = 3;
export const MAX_DESK = 16384; // a width or height past this is not a desktop

const bad = (msg) => Object.assign(new Error(msg), { rfb: true });

/* A queue of chunks with byte-exact reads. `pass(n, keep)` moves the next n bytes out (kept or thrown away) as they arrive, so a
   big rectangle streams through without being gathered first. */
class Q {
	constructor() { this.chunks = []; this.len = 0; }
	push(b) { if (b.length) { this.chunks.push(b); this.len += b.length; } }
	peek(n) { // the first n bytes as one buffer, or null
		if (this.len < n) return null;
		if (this.chunks[0].length >= n) return this.chunks[0].subarray(0, n);
		const out = Buffer.allocUnsafe(n); let o = 0;
		for (const c of this.chunks) { const k = Math.min(c.length, n - o); c.copy(out, o, 0, k); o += k; if (o === n) break; }
		return out;
	}
	take(n, out) { // remove up to n bytes; append them to out (an array) when given; returns how many
		let left = Math.min(n, this.len);
		const got = left;
		while (left) {
			const c = this.chunks[0];
			if (c.length <= left) { this.chunks.shift(); if (out) out.push(c); left -= c.length; }
			else { if (out) out.push(c.subarray(0, left)); this.chunks[0] = c.subarray(left); left = 0; }
		}
		this.len -= got;
		return got;
	}
}

// Tight's compact length: 1 to 3 bytes; returns [length, bytes used] or null when not all there yet
function compact(q, off) {
	const b = q.peek(Math.min(off + 3, q.len));
	if (!b || b.length <= off) return null;
	let n = b[off] & 0x7f;
	if (!(b[off] & 0x80)) return [n, 1];
	if (b.length <= off + 1) return null;
	n |= (b[off + 1] & 0x7f) << 7;
	if (!(b[off + 1] & 0x80)) return [n, 2];
	if (b.length <= off + 2) return null;
	return [n | (b[off + 2] << 14), 3];
}

/* The size of one rectangle's payload after its 12-byte header, given the bytes queued after that header. Returns
   { head, body } = bytes to read now (fixed part) and then stream through; or null when more must arrive first. */
export function rectSize(enc, w, h, q) {
	switch (enc) {
		case ENC.raw: return { head: 0, body: w * h * BPP };
		case ENC.copyRect: return { head: 4, body: 0 };
		case ENC.desktopSize: case ENC.lastRect: return { head: 0, body: 0 };
		case ENC.cursor: return { head: 0, body: w * h * BPP + ((w + 7) >> 3) * h };
		case ENC.extDesktopSize: { const b = q.peek(1); return b ? { head: 4 + 16 * b[0], body: 0 } : null; }
		case ENC.zrle: { const b = q.peek(4); return b ? { head: 4, body: b.readUInt32BE(0) } : null; }
		case ENC.tight: {
			const b = q.peek(1); if (!b) return null;
			const ctl = b[0] >> 4;
			if (ctl === 0x08) return { head: 1 + TPIXEL, body: 0 }; // fill
			if (ctl === 0x09) { const c = compact(q, 1); return c ? { head: 1 + c[1], body: c[0] } : null; } // JPEG
			if (ctl > 0x09) throw bad(`Tight sub-encoding ${ctl} is not allowed`);
			let off = 1, rowSize = w * TPIXEL;
			if (ctl & 0x04) { // an explicit filter
				const f = q.peek(2); if (!f) return null;
				off = 2;
				if (f[1] === 1) { // palette
					const p = q.peek(3); if (!p) return null;
					const colors = p[2] + 1; off = 3 + colors * TPIXEL;
					rowSize = colors <= 2 ? (w + 7) >> 3 : w;
				} else if (f[1] !== 0 && f[1] !== 2) throw bad(`Tight filter ${f[1]} is unknown`);
			}
			const size = rowSize * h;
			if (size < 12) return { head: off + size, body: 0 }; // sent plain
			const c = compact(q, off); return c ? { head: off + c[1], body: c[0] } : null;
		}
		default: throw bad(`encoding ${enc} was not asked for`);
	}
}

/* Parses the desktop's messages (after ServerInit) and keeps the ones a viewer may have. feed(chunk) returns the buffers to send on. */
export class ServerFilter {
	constructor() { this.q = new Q(); this.st = { k: 'msg' }; }
	feed(chunk) {
		this.q.push(chunk);
		const out = [];
		for (;;) {
			const s = this.st, q = this.q;
			if (s.k === 'pass') { // stream a payload through (or drop it)
				s.n -= q.take(s.n, s.keep ? out : null);
				if (s.n) return out;
				this.st = s.next; continue;
			}
			if (s.k === 'msg') {
				const t = q.peek(1); if (!t) return out;
				switch (t[0]) {
					case 0: { const b = q.peek(4); if (!b) return out; q.take(4, out); this.st = { k: 'rect', left: b.readUInt16BE(2) }; continue; } // FramebufferUpdate
					case 2: q.take(1); continue; // Bell: dropped
					case 3: { const b = q.peek(8); if (!b) return out; q.take(8); this.st = { k: 'pass', n: Math.abs(b.readInt32BE(4)), keep: false, next: { k: 'msg' } }; continue; } // ServerCutText: dropped
					case 150: q.take(1, out); continue; // EndOfContinuousUpdates
					case 248: { const b = q.peek(9); if (!b) return out; if (b[8] > 64) throw bad('fence payload too long'); this.st = { k: 'pass', n: 9 + b[8], keep: true, next: { k: 'msg' } }; continue; }
					default: throw bad(`server message ${t[0]} is not allowed`);
				}
			}
			if (s.k === 'rect') {
				if (!s.left) { this.st = { k: 'msg' }; continue; }
				const hd = q.peek(12); if (!hd) return out;
				const w = hd.readUInt16BE(4), h = hd.readUInt16BE(6), enc = hd.readInt32BE(8);
				if (!RECT_ENC.has(enc)) throw bad(`rectangle encoding ${enc} is not allowed`);
				// size the payload with the header still queued: a view that starts after it
				const view = { peek: (n) => { const b = q.peek(12 + n); return b ? b.subarray(12) : null; }, len: q.len - 12 };
				const sz = rectSize(enc, w, h, view);
				if (!sz || q.len < 12 + sz.head) return out;
				q.take(12 + sz.head, out);
				const after = enc === ENC.lastRect ? { k: 'msg' } : { k: 'rect', left: s.left === 0xffff ? 0xffff : s.left - 1 };
				this.st = sz.body ? { k: 'pass', n: sz.body, keep: true, next: after } : after;
				continue;
			}
		}
	}
}

/* Parses the viewer's messages; returns { up: buffers for the desktop } (input is dropped). */
export class ClientFilter {
	constructor() { this.q = new Q(); this.st = { k: 'msg' }; this.dropped = 0; }
	feed(chunk) {
		this.q.push(chunk);
		const up = [];
		for (;;) {
			const s = this.st, q = this.q;
			if (s.k === 'pass') { s.n -= q.take(s.n, s.keep ? up : null); if (s.n) return up; this.st = { k: 'msg' }; continue; }
			const t = q.peek(1); if (!t) return up;
			switch (t[0]) {
				case 0: { const b = q.peek(20); if (!b) return up; if (!b.subarray(4, 20).equals(PIXEL_FORMAT)) throw bad('only the standard pixel format is offered'); q.take(20); continue; } // already in force
				case 2: { // SetEncodings: narrowed to the allowed list
					const b = q.peek(4); if (!b) return up;
					const n = b.readUInt16BE(2); if (n > 256) throw bad('too many encodings');
					const all = q.peek(4 + 4 * n); if (!all) return up;
					const keep = [];
					for (let i = 0; i < n; i++) { const e = all.readInt32BE(4 + 4 * i); if (allowedEnc(e)) keep.push(e); }
					if (!keep.includes(ENC.raw)) keep.push(ENC.raw);
					const msg = Buffer.alloc(4 + 4 * keep.length); msg[0] = 2; msg.writeUInt16BE(keep.length, 2);
					keep.forEach((e, i) => msg.writeInt32BE(e, 4 + 4 * i));
					q.take(4 + 4 * n); up.push(msg); continue;
				}
				case 3: { if (q.len < 10) return up; q.take(10, up); continue; } // FramebufferUpdateRequest
				case 4: { if (q.len < 8) return up; q.take(8); this.dropped++; continue; } // KeyEvent: dropped
				case 5: { if (q.len < 6) return up; q.take(6); this.dropped++; continue; } // PointerEvent: dropped
				case 6: { const b = q.peek(8); if (!b) return up; q.take(8); this.dropped++; this.st = { k: 'pass', n: Math.abs(b.readInt32BE(4)), keep: false }; continue; } // ClientCutText: dropped
				case 150: { if (q.len < 10) return up; q.take(10, up); continue; } // EnableContinuousUpdates
				case 248: { const b = q.peek(9); if (!b) return up; if (b[8] > 64) throw bad('fence payload too long'); this.st = { k: 'pass', n: 9 + b[8], keep: true }; continue; }
				case 251: { const b = q.peek(8); if (!b) return up; q.take(8); this.dropped++; this.st = { k: 'pass', n: 16 * b[6], keep: false }; continue; } // SetDesktopSize: dropped
				default: throw bad(`viewer message ${t[0]} is not allowed`);
			}
		}
	}
}

/* The proxy as a Duplex for lib/wsbridge.mjs's bridge(): what the viewer writes goes in, what it should get comes out.
   `up` is a connected (or connecting) socket to the desktop. name: what the viewer's ServerInit calls the desktop. */
export const HANDSHAKE_MAX = 64 * 1024; // bytes either side may queue before the handshakes are done (review: a viewer could flood)
export function viewOnly(up, { name = 'Desktop', onError = () => {}, handshakeMs = 10_000 } = {}) {
	const dq = new Q(), vq = new Q(); // bytes from the desktop / the viewer while handshaking
	let phase = 'up-version', ver = 8, init = null, sf = null, cf = null, waiting = null;
	const fail = (e) => { clearTimeout(hsTimer); onError(e); d.destroy(); };
	const hsTimer = handshakeMs ? setTimeout(() => { if (phase !== 'run') fail(bad('the RFB handshake took too long')); }, handshakeMs) : null;
	hsTimer?.unref?.();
	const toUp = (bufs) => { let ok = true; for (const b of bufs) ok = up.write(b) && ok; return ok; };
	const toViewer = (bufs) => { let ok = true; for (const b of bufs) ok = d.push(b) && ok; if (!ok) up.pause(); };
	const step = () => { // the handshakes, driven by whatever has arrived on either side
		for (;;) {
			if (phase === 'up-version') {
				const b = dq.peek(12); if (!b) return;
				const m = /^RFB 003\.(\d{3})\n$/.exec(b.toString('latin1')); if (!m) throw bad('not an RFB server');
				const minor = Number(m[1]); if (minor < 7) throw bad(`RFB 3.${minor} is too old`);
				ver = minor >= 8 ? 8 : 7; dq.take(12); up.write(`RFB 003.00${ver}\n`); phase = 'up-sec'; continue;
			}
			if (phase === 'up-sec') {
				const b = dq.peek(1); if (!b) return;
				if (b[0] === 0) throw bad('the desktop refused the connection');
				const all = dq.peek(1 + b[0]); if (!all) return;
				if (!all.subarray(1).includes(1)) throw bad('the desktop wants a password');
				dq.take(1 + b[0]); up.write(Buffer.from([1])); phase = ver === 8 ? 'up-result' : 'up-init'; if (ver === 7) up.write(Buffer.from([1])); continue;
			}
			if (phase === 'up-result') { const b = dq.peek(4); if (!b) return; if (b.readUInt32BE(0) !== 0) throw bad('the desktop refused the connection'); dq.take(4); up.write(Buffer.from([1])); phase = 'up-init'; continue; } // ClientInit: shared
			if (phase === 'up-init') {
				const b = dq.peek(24); if (!b) return;
				const nl = b.readUInt32BE(20); if (nl > 4096) throw bad('desktop name too long');
				if (dq.len < 24 + nl) return;
				const w = b.readUInt16BE(0), h = b.readUInt16BE(2);
				if (!w || !h || w > MAX_DESK || h > MAX_DESK) throw bad('bad desktop size');
				dq.take(24 + nl);
				const sp = Buffer.alloc(20); sp[0] = 0; PIXEL_FORMAT.copy(sp, 4); up.write(sp); // our pixel format, before any viewer message
				const nm = Buffer.from(String(name).slice(0, 60), 'utf8');
				init = Buffer.concat([Buffer.from([w >> 8, w & 255, h >> 8, h & 255]), PIXEL_FORMAT, Buffer.from([0, 0, 0, 0]), nm]); init.writeUInt32BE(nm.length, 20);
				d.push(Buffer.from('RFB 003.008\n')); phase = 'v-version'; continue;
			}
			if (phase === 'v-version') {
				const b = vq.peek(12); if (!b) return;
				if (!/^RFB 003\.00[78]\n$/.test(b.toString('latin1'))) throw bad('viewer speaks another RFB version');
				vq.take(12); d.push(Buffer.from([1, 1])); phase = 'v-sec'; continue;
			}
			if (phase === 'v-sec') { const b = vq.peek(1); if (!b) return; if (b[0] !== 1) throw bad('viewer picked another security type'); vq.take(1); d.push(Buffer.from([0, 0, 0, 0])); phase = 'v-init'; continue; }
			if (phase === 'v-init') {
				if (!vq.take(1)) return; // ClientInit: its shared flag is ignored (upstream is always shared)
				d.push(init); phase = 'run'; clearTimeout(hsTimer); sf = new ServerFilter(); cf = new ClientFilter();
				const fromDesk = [], fromViewer = []; dq.take(dq.len, fromDesk); vq.take(vq.len, fromViewer);
				for (const c of fromDesk) toViewer(sf.feed(c));
				for (const c of fromViewer) toUp(cf.feed(c));
				return;
			}
		}
	};
	const d = new Duplex({
		read() { up.resume(); },
		write(chunk, enc, cb) {
			try {
				if (phase !== 'run') { vq.push(chunk); if (vq.len > HANDSHAKE_MAX) throw bad('too much from the viewer before the handshake'); step(); return cb(); }
				if (toUp(cf.feed(chunk))) cb(); else { waiting = cb; up.once('drain', () => { const w = waiting; waiting = null; w?.(); }); }
			} catch (e) { fail(e); cb(); }
		},
		final(cb) { up.end(); cb(); },
		destroy(err, cb) { clearTimeout(hsTimer); up.destroy(); cb(err); },
	});
	up.on('data', (c) => {
		try { if (phase !== 'run') { dq.push(c); if (dq.len > HANDSHAKE_MAX) throw bad('too much from the desktop before the handshake'); step(); } else toViewer(sf.feed(c)); }
		catch (e) { fail(e); }
	});
	up.on('end', () => d.push(null));
	up.on('error', (e) => d.destroy(e));
	up.on('close', () => { if (!d.destroyed) d.destroy(); });
	d.dropped = () => cf?.dropped || 0;
	return d;
}
