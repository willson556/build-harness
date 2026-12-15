// A WebSocket on one side, a plain byte stream on the other (virtual desktops, lib/desktop.mjs: noVNC in the page speaks RFB
// inside WebSocket frames, Xvnc speaks it raw on a unix socket). Just enough of RFC 6455 for that: the handshake, masked client
// frames (any length, fragmented or not), ping/pong and close. Every data frame's payload goes upstream as bytes; every upstream
// chunk goes back as one binary frame. No websockify process and no npm dependency.
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const MAX_FRAME = 16 << 20; // a client frame bigger than this closes the socket (1009): RFB from noVNC is small
const REASONS = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 426: 'Upgrade Required', 500: 'Internal Server Error', 503: 'Service Unavailable' };

// an HTTP answer on a socket that asked to upgrade (the upgrade never happens)
export function refuse(socket, status, msg = '') {
	const body = Buffer.from(String(msg || REASONS[status] || 'refused') + '\n');
	try { socket.end(`HTTP/1.1 ${status} ${REASONS[status] || 'Refused'}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n` + body); } catch {}
	setTimeout(() => { try { socket.destroy(); } catch {} }, 1000).unref();
}

export const acceptKey = (key) => createHash('sha1').update(String(key) + GUID).digest('base64');

// a frame from the server: never masked
export function frame(payload, opcode = 2) {
	const n = payload.length;
	const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : Buffer.alloc(10);
	if (n >= 65536) { head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
	return Buffer.concat([head, payload]);
}

// Parses client frames from a stream of chunks. onFrame(opcode, payload, fin) for each whole frame; throws {code} on a protocol error.
export class FrameReader {
	constructor(onFrame, { max = MAX_FRAME } = {}) { this.onFrame = onFrame; this.max = max; this.buf = Buffer.alloc(0); }
	push(chunk) {
		this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
		for (;;) {
			const b = this.buf;
			if (b.length < 2) return;
			const fin = (b[0] & 0x80) !== 0, rsv = b[0] & 0x70, opcode = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
			if (rsv) throw Object.assign(new Error('reserved bits set (no extensions were agreed)'), { code: 1002 });
			if (!masked) throw Object.assign(new Error('client frames must be masked'), { code: 1002 });
			let len = b[1] & 0x7f, off = 2;
			if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
			else if (len === 127) {
				if (b.length < 10) return;
				const big = b.readBigUInt64BE(2);
				if (big > BigInt(this.max)) throw Object.assign(new Error('frame too big'), { code: 1009 });
				len = Number(big); off = 10;
			}
			if (len > this.max) throw Object.assign(new Error('frame too big'), { code: 1009 });
			if (opcode >= 8 && (len > 125 || !fin)) throw Object.assign(new Error('bad control frame'), { code: 1002 });
			if (b.length < off + 4 + len) return;
			const mask = b.subarray(off, off + 4), data = Buffer.from(b.subarray(off + 4, off + 4 + len));
			for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
			this.buf = b.subarray(off + 4 + len);
			this.onFrame(opcode, data, fin);
		}
	}
}

/* Completes the upgrade on `socket` and pipes it to `upstream` (a net.Socket, already connecting or connected).
   Returns false (having answered with an HTTP error) when the request is not a usable WebSocket handshake.
   opts.onClose() runs once when either side ends. opts.pingMs keeps idle proxies (and phones) from dropping it. */
export function bridge(req, socket, head, upstream, { onClose, pingMs = 25_000 } = {}) {
	// the viewer may have gone while the server was getting the desktop ready: nothing to bridge, nobody to count
	if (socket.destroyed || !socket.writable) { upstream.destroy(); return false; }
	const key = req.headers['sec-websocket-key'];
	if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || !/^[A-Za-z0-9+/]{22}==$/.test(key)) { refuse(socket, 400, 'not a WebSocket handshake'); upstream.destroy(); return false; }
	if (String(req.headers['sec-websocket-version']) !== '13') { refuse(socket, 426, 'WebSocket version 13 only'); upstream.destroy(); return false; }
	const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map((s) => s.trim()).filter(Boolean);
	const proto = offered.includes('binary') ? 'binary' : null;
	if (offered.length && !proto) { refuse(socket, 400, 'only the "binary" subprotocol is spoken here'); upstream.destroy(); return false; }
	socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${acceptKey(key)}`, ...(proto ? [`Sec-WebSocket-Protocol: ${proto}`] : []), '', ''].join('\r\n'));
	socket.setNoDelay(true);
	let closed = false, why = '';
	// the keepalive starts before any frame is read: a close frame riding in with the handshake (head) runs done() at once, and done()
	// used to reach a ping declared further down (TDZ: the throw was swallowed by feed, so upstream and onClose never ran)
	const ping = setInterval(() => { try { socket.write(frame(Buffer.alloc(0), 9)); } catch {} }, pingMs); ping.unref();
	const done = (reason) => {
		if (closed) return; closed = true; clearInterval(ping);
		if (typeof reason === 'string') why ||= reason;
		try { upstream.destroy(); } catch {}
		setTimeout(() => { try { socket.destroy(); } catch {} }, 500).unref();
		onClose?.(why || 'closed');
	};
	const close = (code = 1000, reason = '') => {
		if (closed) return;
		why ||= reason || `closed (${code})`;
		const p = Buffer.alloc(2); p.writeUInt16BE(code);
		try { socket.write(frame(p, 8)); socket.end(); } catch {}
		done(why);
	};
	// backpressure both ways: pause the fast side until the slow one drains (one waiting listener per side, never a pile)
	let upWait = false, downWait = false;
	const reader = new FrameReader((op, data) => {
		if (op === 0 || op === 1 || op === 2) { if (data.length && !upstream.write(data) && !upWait) { upWait = true; socket.pause(); upstream.once('drain', () => { upWait = false; socket.resume(); }); } }
		else if (op === 8) close(1000, 'viewer sent a close frame');
		else if (op === 9) { try { socket.write(frame(data, 10)); } catch {} }
		// a pong answers our keepalive ping: nothing to do. This branch was once only a comment, so every pong fell through to the
		// line below and the viewer was cut 25 s in (the first ping), over and over (journal: "after 25 s: bad opcode 10", 2026-11-30)
		else if (op === 10) { /* pong */ }
		else close(1002, `bad opcode ${op}`);
	});
	const feed = (chunk) => { try { reader.push(chunk); } catch (e) { close(e.code || 1002, `bad frame: ${e.message}`); } };
	socket.on('data', feed);
	if (head?.length) feed(head);
	upstream.on('data', (chunk) => { if (closed) return; if (!socket.write(frame(chunk)) && !downWait) { downWait = true; upstream.pause(); socket.once('drain', () => { downWait = false; upstream.resume(); }); } });
	upstream.on('end', () => close(1000, 'desktop side ended')); upstream.on('close', () => close(1000, 'desktop side closed')); upstream.on('error', (e) => close(1011, `desktop side error: ${e.code || e.message}`));
	socket.on('end', () => done('viewer connection ended (FIN)')); socket.on('close', (hadErr) => done(hadErr ? 'viewer connection reset' : 'viewer connection closed')); socket.on('error', (e) => done(`viewer socket error: ${e.code || e.message}`));
	return true;
}
