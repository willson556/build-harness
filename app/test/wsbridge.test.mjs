// lib/wsbridge.mjs end to end: a real HTTP upgrade on a free port, a TCP echo server as the desktop side, and a client that behaves
// like a browser (answers every ping with a pong). The bridge once had only a comment where the pong branch should be, so the first
// pong closed the socket with "bad opcode 10" and every viewer was cut 25 s in (the first keepalive ping), then reconnected.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { bridge } from '../lib/wsbridge.mjs';

const mask = (payload, op = 2, key = Buffer.from([9, 8, 7, 6])) => {
	const n = payload.length, body = Buffer.from(payload);
	for (let i = 0; i < n; i++) body[i] ^= key[i & 3];
	return Buffer.concat([Buffer.from([0x80 | op, 0x80 | n]), key, body]); // n < 126 in these tests
};
// server frames are never masked; yields {op, data} for each whole frame in buf, and the rest
function serverFrames(buf) {
	const out = [];
	for (;;) {
		if (buf.length < 2) break;
		let len = buf[1] & 0x7f, off = 2;
		if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
		else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); off = 10; }
		if (buf.length < off + len) break;
		out.push({ op: buf[0] & 0x0f, data: buf.subarray(off, off + len) });
		buf = buf.subarray(off + len);
	}
	return { out, rest: buf };
}

const servers = [], sockets = [];
after(() => { for (const c of sockets) c.destroy(); for (const s of servers) { s.closeAllConnections?.(); s.close(); } });
const listen = (srv) => new Promise((r) => { servers.push(srv); srv.listen(0, '127.0.0.1', () => r(srv.address().port)); });

// one bridged connection: returns the client socket, an event log, and helpers to wait for frames / the server's close
async function setup(pingMs, withHandshake = Buffer.alloc(0)) {
	const echo = net.createServer((s) => { sockets.push(s); s.pipe(s); }); const echoPort = await listen(echo);
	const closed = []; let onClosed; const closedP = new Promise((r) => { onClosed = r; });
	const ups = [];
	const srv = http.createServer((q, s) => s.end());
	srv.on('upgrade', (req, socket, head) => { const up = net.connect(echoPort, '127.0.0.1'); ups.push(up); bridge(req, socket, head, up, { pingMs, onClose: (why) => { closed.push(why); onClosed(why); } }); });
	const port = await listen(srv);
	const c = net.connect(port, '127.0.0.1'); sockets.push(c);
	await new Promise((r) => c.once('connect', r));
	// one write: anything in withHandshake reaches the bridge as `head`, in the same packet as the request
	c.write(Buffer.concat([Buffer.from(`GET /x HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: binary\r\n\r\n`), withHandshake]));
	const st = { head: '', buf: Buffer.alloc(0), frames: [], pings: 0, waiters: [] };
	c.on('data', (chunk) => {
		if (!st.head.includes('\r\n\r\n')) {
			const all = Buffer.concat([Buffer.from(st.head, 'latin1'), chunk]); const i = all.indexOf('\r\n\r\n');
			if (i < 0) { st.head = all.toString('latin1'); return; }
			st.head = all.subarray(0, i + 4).toString('latin1'); chunk = all.subarray(i + 4);
		}
		const { out, rest } = serverFrames(Buffer.concat([st.buf, chunk])); st.buf = rest;
		for (const f of out) {
			st.frames.push(f);
			if (f.op === 9) { st.pings++; c.write(mask(f.data, 10)); } // what every browser does with a ping
		}
		st.waiters = st.waiters.filter((w) => !w());
	});
	const until = (pred, ms = 3000) => new Promise((res, rej) => {
		if (pred()) return res();
		const t = setTimeout(() => rej(new Error(`timed out; frames: ${st.frames.map((f) => f.op).join(',')}; closed: ${closed.join(' | ')}`)), ms);
		st.waiters.push(() => { if (!pred()) return false; clearTimeout(t); res(); return true; });
	});
	return { c, st, until, closed, closedP, ups };
}

test('a viewer that answers pings stays connected and its data still flows', async () => {
	const { c, st, until, closed } = await setup(30);
	await until(() => st.head.startsWith('HTTP/1.1 101'));
	assert.match(st.head, /Sec-WebSocket-Protocol: binary/);
	await until(() => st.pings >= 4); // four pings, four pongs back: the old code was gone after the first
	assert.deepEqual(closed, [], 'the bridge closed on a pong');
	c.write(mask(Buffer.from([10]), 10)); // an unsolicited pong is allowed too (RFC 6455 5.5.3)
	c.write(mask(Buffer.from('hello'), 2));
	await until(() => st.frames.some((f) => f.op === 2 && f.data.toString() === 'hello'));
	assert.deepEqual(closed, []);
	assert.ok(!st.frames.some((f) => f.op === 8), 'no close frame from the server');
	c.write(mask(Buffer.from([0x03, 0xe8]), 8)); // the viewer leaves
	await until(() => st.frames.some((f) => f.op === 8));
	assert.deepEqual(closed, ['viewer sent a close frame']);
	c.destroy();
});

test('a client ping gets a pong with the same payload; an unknown opcode closes with 1002', async () => {
	const { c, st, until, closedP } = await setup(60_000);
	await until(() => st.head.startsWith('HTTP/1.1 101'));
	c.write(mask(Buffer.from('abc'), 9));
	await until(() => st.frames.some((f) => f.op === 10));
	assert.equal(st.frames.find((f) => f.op === 10).data.toString(), 'abc');
	c.write(mask(Buffer.from('x'), 3)); // 3 is a reserved data opcode
	await until(() => st.frames.some((f) => f.op === 8));
	assert.equal(st.frames.find((f) => f.op === 8).data.readUInt16BE(0), 1002);
	assert.equal(await closedP, 'bad opcode 3');
	c.destroy();
});

test('a close frame in the same packet as the handshake still ends the bridge (onClose runs, the desktop side is closed)', async () => {
	const { c, closedP, ups } = await setup(60_000, mask(Buffer.from([0x03, 0xe8]), 8));
	const why = await Promise.race([closedP, new Promise((r) => setTimeout(() => r('onClose never ran'), 3000))]);
	assert.equal(why, 'viewer sent a close frame');
	assert.ok(ups[0].destroyed, 'the desktop side was left open');
	c.destroy();
});
