// The view-only RFB proxy for public share links (lib/rfb-viewonly.mjs): a scripted desktop checks byte for byte what passes each
// way (one byte at a time too), and a real Xvnc checks that real Tight/ZRLE traffic stays in step and that input never lands.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { viewOnly, ServerFilter, ClientFilter, PIXEL_FORMAT, ENC } from '../lib/rfb-viewonly.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'rfbvo-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const rect = (x, y, w, h, enc, body = Buffer.alloc(0)) => Buffer.concat([u16(x), u16(y), u16(w), u16(h), i32(enc), body]);
const fbu = (...rects) => Buffer.concat([Buffer.from([0, 0]), u16(rects.length), ...rects]);
const enc = (...list) => Buffer.concat([Buffer.from([2, 0]), u16(list.length), ...list.map(i32)]);

// a rich update: every allowed rectangle kind, with Tight in each of its shapes
const TIGHT = [
	rect(0, 0, 10, 10, ENC.tight, Buffer.from([0x80, 1, 2, 3])), // fill
	rect(0, 0, 10, 10, ENC.tight, Buffer.concat([Buffer.from([0x90, 0x85, 0x01]), Buffer.alloc(133, 7)])), // JPEG, 2-byte length 133
	rect(0, 0, 2, 2, ENC.tight, Buffer.concat([Buffer.from([0x00, 0x05]), Buffer.alloc(5)])), // basic copy: 2*2*3 = 12 bytes → compressed, length 5
	rect(0, 0, 1, 3, ENC.tight, Buffer.concat([Buffer.from([0x00]), Buffer.alloc(9, 2)])), // basic copy: 9 bytes < 12, sent plain
	rect(0, 0, 16, 4, ENC.tight, Buffer.concat([Buffer.from([0x40, 1, 1]), Buffer.alloc(6, 3), Buffer.alloc(8, 4)])), // palette of 2: 1 bit a pixel, 2*4 = 8 bytes plain
	rect(0, 0, 8, 8, ENC.tight, Buffer.concat([Buffer.from([0x40, 1, 3]), Buffer.alloc(12, 3), Buffer.from([0x0a]), Buffer.alloc(10)])), // palette of 4: 64 bytes → length 10
	rect(0, 0, 8, 8, ENC.tight, Buffer.concat([Buffer.from([0x40, 2]), Buffer.from([0xff, 0x01]), Buffer.alloc(255)])), // gradient, length 255
];
const RICH = fbu(rect(0, 0, 2, 2, ENC.raw, Buffer.alloc(16, 9)), rect(5, 5, 4, 4, ENC.copyRect, Buffer.from([0, 1, 0, 2])), ...TIGHT,
	rect(0, 0, 4, 4, ENC.zrle, Buffer.concat([u32(6), Buffer.alloc(6, 8)])), rect(1, 1, 3, 2, ENC.cursor, Buffer.alloc(3 * 2 * 4 + 2, 5)),
	rect(0, 0, 800, 600, ENC.extDesktopSize, Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.alloc(16, 1)])), rect(0, 0, 800, 600, ENC.desktopSize));

test('the desktop side: every allowed rectangle passes unchanged; clipboard and bell are dropped; one byte at a time too', () => {
	const cut = Buffer.concat([Buffer.from([3, 0, 0, 0]), u32(6), Buffer.from('secret')]);
	const fence = Buffer.concat([Buffer.from([248, 0, 0, 0]), u32(0x80000000), Buffer.from([2, 9, 9])]);
	const last = Buffer.concat([Buffer.from([0, 0, 0xff, 0xff]), rect(0, 0, 1, 1, ENC.tight, Buffer.from([0x80, 1, 2, 3])), rect(0, 0, 0, 0, ENC.lastRect)]);
	const stream = Buffer.concat([RICH, cut, Buffer.from([2]), fence, Buffer.from([150]), last, RICH]);
	const want = Buffer.concat([RICH, fence, Buffer.from([150]), last, RICH]);
	for (const step of [stream.length, 7, 1]) {
		const f = new ServerFilter(), out = [];
		for (let i = 0; i < stream.length; i += step) out.push(...f.feed(stream.subarray(i, i + step)));
		assert.ok(Buffer.concat(out).equals(want), `chunks of ${step}`);
		assert.ok(!Buffer.concat(out).includes('secret'));
	}
});
test('the desktop side: anything not asked for closes the connection', () => {
	for (const [what, b] of [['Hextile', fbu(rect(0, 0, 1, 1, 5, Buffer.alloc(1)))], ['DesktopName', fbu(rect(0, 0, 0, 0, -307, u32(0)))], ['TightPNG sub-encoding', fbu(rect(0, 0, 1, 1, ENC.tight, Buffer.from([0xa0])))],
		['an unknown message', Buffer.from([77])], ['a colour map', Buffer.from([1, 0, 0, 0, 0, 0])], ['a long fence', Buffer.concat([Buffer.from([248, 0, 0, 0]), u32(0), Buffer.from([65])])]])
		assert.throws(() => new ServerFilter().feed(b), /not allowed|unknown|too long/, what);
});
test('the viewer side: picture requests pass, encodings are narrowed, input of every kind is dropped', () => {
	const f = new ClientFilter();
	const fbur = Buffer.from([3, 1, 0, 0, 0, 0, 3, 32, 2, 88]);
	const pf = Buffer.concat([Buffer.from([0, 0, 0, 0]), PIXEL_FORMAT]);
	const all = [ENC.tight, 5, ENC.zrle, ENC.copyRect, ENC.raw, -26, -254, ENC.desktopSize, ENC.lastRect, -258, -261, ENC.extDesktopSize, -309, ENC.fence, ENC.contUpdates, -307, 0xc0a1e5ce | 0, -316, 0x574d5664, ENC.cursor];
	const input = Buffer.concat([Buffer.from([4, 1, 0, 0]), u32(0x61), Buffer.from([5, 1, 0, 10, 0, 10]), Buffer.from([6, 0, 0, 0]), u32(4), Buffer.from('pass'), Buffer.concat([Buffer.from([251, 0]), u16(100), u16(100), Buffer.from([1, 0]), Buffer.alloc(16)])]);
	const cu = Buffer.from([150, 1, 0, 0, 0, 0, 3, 32, 2, 88]);
	const fence = Buffer.concat([Buffer.from([248, 0, 0, 0]), u32(1), Buffer.from([0])]);
	const stream = Buffer.concat([pf, enc(...all), fbur, input, cu, fence, fbur]);
	const up = []; for (let i = 0; i < stream.length; i++) up.push(...f.feed(stream.subarray(i, i + 1)));
	assert.ok(Buffer.concat(up).equals(Buffer.concat([enc(ENC.tight, ENC.zrle, ENC.copyRect, ENC.raw, -26, -254, ENC.desktopSize, ENC.lastRect, ENC.extDesktopSize, ENC.fence, ENC.contUpdates, ENC.cursor), fbur, cu, fence, fbur])));
	assert.equal(f.dropped, 4);
	assert.ok(!Buffer.concat(up).includes('pass'));
	assert.throws(() => new ClientFilter().feed(Buffer.concat([Buffer.from([0, 0, 0, 0, 8, 8, 0, 1]), Buffer.alloc(12)])), /pixel format/);
	assert.throws(() => new ClientFilter().feed(Buffer.from([255, 0, 0, 0])), /not allowed/);
});

// a scripted desktop on a unix socket: records what reaches it, plays `then` after the viewer's first update request
function fakeDesktop(sockPath, then) {
	const got = { bytes: Buffer.alloc(0) };
	const srv = net.createServer((s) => {
		got.sock = s;
		s.write('RFB 003.008\n');
		let phase = 0;
		s.on('data', (c) => {
			got.bytes = Buffer.concat([got.bytes, c]);
			if (phase === 0 && got.bytes.length >= 12) { phase = 1; s.write(Buffer.from([1, 1])); }
			if (phase === 1 && got.bytes.length >= 13) { phase = 2; s.write(u32(0)); }
			if (phase === 2 && got.bytes.length >= 14) { phase = 3; got.shared = got.bytes[13]; const name = Buffer.from('vm104 secret-host'); s.write(Buffer.concat([u16(800), u16(600), Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]), u32(name.length), name])); }
			if (phase === 3 && got.bytes.includes(Buffer.from([3, 1, 0, 0, 0, 0]))) { phase = 4; s.write(then); }
		});
	});
	return new Promise((ok) => srv.listen(sockPath, () => ok({ srv, got })));
}
async function viewerHandshake(d) {
	const got = []; d.on('data', (c) => got.push(c));
	const until = async (n) => { for (let i = 0; i < 200 && Buffer.concat(got).length < n; i++) await sleep(5); return Buffer.concat(got); };
	assert.equal((await until(12)).subarray(0, 12).toString(), 'RFB 003.008\n');
	d.write('RFB 003.008\n'); assert.deepEqual([...(await until(14)).subarray(12, 14)], [1, 1]);
	d.write(Buffer.from([1])); assert.equal((await until(18)).readUInt32BE(14), 0);
	d.write(Buffer.from([0])); // ClientInit asking for an EXCLUSIVE connection: must not reach the desktop as such
	const init = (await until(18 + 24)).subarray(18);
	return { got, until, init };
}
test('end to end with a scripted desktop: shared upstream, forced pixel format, generic name, input dropped, clipboard dropped', async () => {
	const sock = path.join(dir, 'fake.sock');
	const cut = Buffer.concat([Buffer.from([3, 0, 0, 0]), u32(9), Buffer.from('hunter2!!')]);
	const { srv, got } = await fakeDesktop(sock, Buffer.concat([RICH, cut]));
	const d = viewOnly(net.connect(sock), { name: 'Shared desktop' });
	const v = await viewerHandshake(d);
	assert.equal(v.init.readUInt16BE(0), 800); assert.ok(v.init.subarray(4, 20).equals(PIXEL_FORMAT));
	const nl = v.init.readUInt32BE(20); const all = await v.until(18 + 24 + nl); assert.equal(all.subarray(42, 42 + nl).toString(), 'Shared desktop');
	d.write(Buffer.concat([Buffer.from([4, 1, 0, 0]), u32(0x61), Buffer.from([5, 1, 0, 1, 0, 1]), Buffer.from([3, 1, 0, 0, 0, 0, 3, 32, 2, 88])]));
	const total = 18 + 24 + nl + RICH.length;
	const out = await v.until(total);
	assert.ok(out.subarray(18 + 24 + nl).equals(RICH), 'the update arrives unchanged');
	await sleep(50);
	assert.ok(!Buffer.concat(v.got).includes('hunter2'), 'the clipboard never reaches the viewer');
	assert.equal(got.shared, 1, 'upstream ClientInit is shared');
	const after = got.bytes.subarray(14);
	assert.ok(after.subarray(0, 20).equals(Buffer.concat([Buffer.from([0, 0, 0, 0]), PIXEL_FORMAT])), 'the proxy sets the pixel format first');
	assert.ok(after.subarray(20).equals(Buffer.from([3, 1, 0, 0, 0, 0, 3, 32, 2, 88])), 'only the update request reached the desktop');
	d.destroy(); srv.close();
});
test('a desktop that wants a password, or speaks garbage, ends the viewer', async () => {
	const sock = path.join(dir, 'pw.sock');
	const srv = net.createServer((s) => { s.write('RFB 003.008\n'); s.once('data', () => s.write(Buffer.from([1, 2]))); });
	await new Promise((ok) => srv.listen(sock, ok));
	let err = null; const d = viewOnly(net.connect(sock), { onError: (e) => { err = e; } });
	await new Promise((ok) => d.on('close', ok));
	assert.match(err.message, /password/);
	srv.close();
});

// ---- a real Xvnc ----
const has = (c) => { try { execFileSync('sh', ['-c', `command -v ${c}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const X = has('Xvnc') && has('xdotool') && has('xauth');
test('real Xvnc: Tight and ZRLE updates stay in step through the proxy while the screen changes; pointer input never lands', { skip: !X && 'no Xvnc/xdotool', timeout: 30_000 }, async () => {
	const n = 700 + (process.pid % 200), sock = path.join(dir, 'x.sock'), auth = path.join(dir, 'x.auth');
	const cookie = execFileSync('sh', ['-c', 'od -An -N16 -tx1 /dev/urandom | tr -d " \\n"'], { encoding: 'utf8' });
	execFileSync('xauth', ['-f', auth, 'add', `:${n}`, '.', cookie]);
	const xv = spawn('Xvnc', [`:${n}`, '-auth', auth, '-geometry', '640x400', '-depth', '24', '-rfbport', '-1', '-rfbunixpath', sock, '-rfbunixmode', '0600', '-SecurityTypes', 'None', '-AlwaysShared', '-nolisten', 'tcp'], { stdio: 'ignore' });
	after(() => { try { xv.kill(); } catch {} });
	for (let i = 0; i < 100 && !existsSync(sock); i++) await sleep(50);
	const env = { ...process.env, DISPLAY: `:${n}`, XAUTHORITY: auth };
	const xdo = (...a) => execFileSync('xdotool', a, { env, encoding: 'utf8' });
	xdo('mousemove', '20', '20');
	for (const encs of [[ENC.tight, ENC.copyRect, ENC.raw, -27, -254, ENC.cursor, ENC.extDesktopSize, ENC.lastRect, ENC.fence, ENC.contUpdates, -307, 0xc0a1e5ce | 0], [ENC.zrle, ENC.raw, ENC.cursor, ENC.desktopSize]]) {
		let err = null;
		const d = viewOnly(net.connect(sock), { onError: (e) => { err = e; } });
		const v = await viewerHandshake(d);
		const nl = v.init.readUInt32BE(20); await v.until(42 + nl);
		const start = 42 + nl;
		d.write(Buffer.concat([Buffer.from([0, 0, 0, 0]), PIXEL_FORMAT, enc(...encs)]));
		const ask = (inc) => d.write(Buffer.from([3, inc, 0, 0, 0, 0, 2, 128, 1, 144]));
		ask(0);
		const colours = ['red', 'navy', 'green', 'white', 'black', 'orange'];
		for (let i = 0; i < 18; i++) {
			execFileSync('xsetroot', ['-solid', colours[i % colours.length]], { env });
			if (i % 3 === 0) spawn('xeyes', ['-geometry', `${100 + i * 10}x${80 + i * 5}+${i * 15}+${i * 9}`], { env, stdio: 'ignore', detached: false }).unref();
			d.write(Buffer.from([5, 1, 0, 200, 0, 200])); // a pointer move to 200,200: must not land
			await sleep(60); ask(1);
		}
		await sleep(300);
		assert.equal(err, null, `the proxy kept in step (${encs[0] === ENC.tight ? 'Tight' : 'ZRLE'})`);
		assert.ok(!d.destroyed, 'still connected');
		const bytes = Buffer.concat(v.got).length - start;
		assert.ok(bytes > 2000, `updates came through (${bytes} bytes)`);
		assert.match(xdo('getmouselocation'), /x:20 y:20/, 'the pointer never moved');
		d.destroy();
	}
});
test('before the handshake ends, a flood from the viewer or a silent desktop closes the stream', async () => {
	const sock = path.join(dir, 'silent.sock');
	const srv = net.createServer((s) => { s.on('error', () => {}); }); // never says a word
	await new Promise((ok) => srv.listen(sock, ok));
	let err = null; const d = viewOnly(net.connect(sock), { onError: (e) => { err = e; } });
	d.on('error', () => {});
	for (let i = 0; i < 100 && !d.destroyed; i++) d.write(Buffer.alloc(1024));
	await sleep(50);
	assert.ok(d.destroyed && /too much/.test(err?.message), `flood refused (${err?.message})`);
	let err2 = null; const d2 = viewOnly(net.connect(sock), { handshakeMs: 150, onError: (e) => { err2 = e; } });
	await new Promise((ok) => d2.on('close', ok));
	assert.match(err2.message, /too long/);
	srv.close();
});
