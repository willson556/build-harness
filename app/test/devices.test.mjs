// Paired devices (lib/devices.mjs), the pairing QR (lib/qr.mjs) and the remote listener's helpers (lib/remote-access.mjs); docs/features/remote-access.md.
// Codes: single use, CODE_MS expiry, burnt after CODE_TRIES wrong tries, a global rate limit and lockout. Tokens: only hashes on disk
// (mode 600), valid until revoked (no expiry), revoke() ends every socket the device used. The server-level checks are remote-access.test.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { Devices, CODE_MS, CODE_TRIES, RATE, MAX_DEVICES, normCode, newCode, cleanName, uaName, deviceCookie, clearDeviceCookie, DEVICE_COOKIE, COOKIE_MAX_AGE } from '../lib/devices.mjs';
import { qrMatrix, qrSvg } from '../lib/qr.mjs';
import { remoteAccess, mayPair, mayManage, pairUrls, pairReach, OPEN_REMOTE } from '../lib/remote-access.mjs';
import { PAIR_LINK } from '../routes/devices.mjs';

const made = []; after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'build-devices-')); made.push(d); return d; };
const clock = (t = 1_800_000_000_000) => { const c = () => c.t; c.t = t; return c; };
const make = (now = clock(), file = path.join(dir(), 'devices.json')) => ({ dv: new Devices({ file, now, saveDelayMs: 5 }), now, file });
const cookieOf = (token) => `other=1; ${DEVICE_COOKIE}=${token}`;
const fakeSocket = () => { const s = new EventEmitter(); s.destroyed = false; s.destroy = () => { if (s.destroyed) return; s.destroyed = true; s.emit('close'); }; return s; };

test('codes: 8 Crockford characters, typed in any case, O as 0 and I/L as 1', () => {
	for (let i = 0; i < 200; i++) assert.match(newCode(), /^[0-9A-HJKMNP-TV-Z]{8}$/);
	assert.equal(newCode(Buffer.alloc(5)), '00000000');
	assert.equal(newCode(Buffer.from([255, 255, 255, 255, 255])), 'ZZZZZZZZ');
	assert.equal(normCode(' ab0o-1il2 '), 'AB001112');
	assert.equal(cleanName(' My\nPhone\u0000 '), 'My Phone');
	assert.equal(cleanName('x'.repeat(99)).length, 60);
	assert.equal(uaName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'iPhone');
	assert.equal(uaName('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari'), 'Android phone');
	assert.equal(uaName(''), 'A device');
});

test('pair with the typed code or the QR secret: single use, a token comes back once, the cookie is httpOnly and SameSite=Lax', async () => {
	const { dv } = make();
	const c = dv.mint();
	assert.match(c.code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
	assert.match(c.secret, /^[A-Za-z0-9_-]{22}$/);
	const r = await dv.redeem({ code: c.code.toLowerCase().replace('-', ' '), name: 'Phone', ip: '192.168.1.7' });
	assert.match(r.token, /^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/);
	assert.deepEqual(Object.keys(r.device).sort(), ['createdAt', 'id', 'lastIp', 'lastUsedAt', 'name']);
	await assert.rejects(dv.redeem({ code: c.code }), { status: 403 }, 'the code is spent');
	await assert.rejects(dv.redeem({ secret: c.secret }), { status: 403 }, 'and so is its QR form');
	const c2 = dv.mint(); await dv.redeem({ secret: c2.secret, ua: 'Mozilla/5.0 (iPad; CPU OS 18_0)' });
	assert.equal(dv.list().at(-1).name, 'iPad');
	const cookie = deviceCookie(r.token, false);
	assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Lax/); assert.match(cookie, /Path=\//); assert.doesNotMatch(cookie, /Secure/);
	assert.match(deviceCookie(r.token, true), /; Secure$/); assert.match(cookie, new RegExp(`Max-Age=${COOKIE_MAX_AGE}`));
	assert.match(clearDeviceCookie(true), /Max-Age=0; Secure/);
});

test('a code runs out after CODE_MS; a new code replaces the old one; cancel() gives up only the code it names', async () => {
	const { dv, now } = make();
	const a = dv.mint(); now.t += CODE_MS + 1;
	await assert.rejects(dv.redeem({ code: a.code }), { status: 403 });
	assert.equal(dv.live(), null);
	const b = dv.mint(), c = dv.mint();
	await assert.rejects(dv.redeem({ code: b.code }), { status: 403 }, 'only the newest code is live');
	assert.equal(dv.cancel(b.secret), false, 'a late close of an older sheet does not cancel the newer code'); assert.equal(dv.cancel(), false); assert.equal(dv.cancel('x'.repeat(22)), false);
	assert.ok(dv.live());
	assert.equal(dv.cancel(c.secret), true); await assert.rejects(dv.redeem({ code: c.code }), { status: 403 });
	const d = dv.mint(); now.t += CODE_MS - 1000; assert.ok((await dv.redeem({ code: d.code })).token);
});

test(`${CODE_TRIES} wrong typed codes burn the typed form only (its QR secret still pairs); wrong QR secrets and tries with nothing to guess never count`, async () => {
	const { dv, now } = make();
	const c = dv.mint();
	for (let i = 0; i < CODE_TRIES; i++) { await assert.rejects(dv.redeem({ code: 'ZZZZ-ZZZZ' }), { status: 403 }); now.t += 7000; }
	await assert.rejects(dv.redeem({ code: c.code }), { status: 403 }, 'the typed form is burnt');
	for (let i = 0; i < 20; i++) await assert.rejects(dv.redeem({ code: 'ZZZZ-ZZZZ' }), { status: 403 });
	assert.equal(dv.limited(), 0, 'tries at a burnt typed form are not counted');
	assert.ok((await dv.redeem({ secret: c.secret })).token, 'typed-guess spam cannot kill the owner\u2019s QR code');
	// junk typed codes count; QR secret guesses do not (128 bits: an attacker cannot burn the owner's QR code)
	const d = dv.mint(); now.t += 61_000;
	for (let i = 0; i < 50; i++) await assert.rejects(dv.redeem({ secret: 'x'.repeat(21) + (i % 10) }), { status: 403 });
	for (const bad of [{}, { code: 'short' }, { code: 12345678 }, { secret: 'not base64url!!!!!!!!!' }]) { await assert.rejects(dv.redeem(bad), { status: 403 }); now.t += 7000; }
	assert.ok((await dv.redeem({ secret: d.secret })).token, '3 junk typed tries and 51 wrong secrets: the QR code still pairs');
	// with no code live there is nothing to guess: not counted, so it cannot lock the owner out in advance
	for (let i = 0; i < 40; i++) await assert.rejects(dv.redeem({ code: 'ZZZZ-ZZZZ' }), { status: 403 });
	assert.equal(dv.limited(), 0);
	assert.ok((await dv.redeem({ code: dv.mint().code })).token);
});

test('rate limit on typed codes: RATE.perMin tries a minute, then 429 with retry-after; RATE.failMax failures lock it for the window; the QR secret is never held up', async () => {
	const { dv, now } = make();
	const wrong = async (n) => { for (let i = 0; i < n; i++) { if (!dv.code?.code) dv.mint(); await assert.rejects(dv.redeem({ code: 'ZZZZ-ZZZZ' }), { status: 403 }); } };
	await wrong(RATE.perMin); // two codes burnt in the minute
	const c = dv.mint();
	const e = await dv.redeem({ code: 'ZZZZ-ZZZZ' }).catch((x) => x);
	assert.equal(e.status, 429); assert.ok(e.retryAfter > 0 && e.retryAfter <= 60);
	await assert.rejects(dv.redeem({ code: c.code }), { status: 429 }, 'even the right typed code waits while limited');
	assert.ok((await dv.redeem({ secret: c.secret })).token, 'the QR secret pairs straight through the limit');
	const c2 = dv.mint(); now.t += 60_001; assert.ok((await dv.redeem({ code: c2.code })).token, 'after the minute the right code works');
	// lockout: failMax failures spread over the window (under the per-minute rate)
	const { dv: d2, now: n2 } = make();
	for (let i = 0; i < RATE.failMax; i++) { if (!d2.code?.code) d2.mint(); await assert.rejects(d2.redeem({ code: 'ZZZZ-ZZZZ' }), { status: 403 }); n2.t += 20_000; }
	const k = d2.mint(), locked = await d2.redeem({ code: k.code }).catch((x) => x);
	assert.equal(locked.status, 429, 'locked even for the right typed code'); assert.ok(locked.retryAfter > 60);
	assert.ok((await d2.redeem({ secret: k.secret })).token, 'but not for the QR code');
	n2.t += RATE.failWindowMs; assert.ok((await d2.redeem({ code: d2.mint().code })).token, 'the lock ages out');
});

test('tokens: verify() takes the cookie, only SHA-256 hashes on disk (mode 600), valid until revoked (no expiry)', async () => {
	const { dv, now, file } = make();
	const { token, device } = await dv.redeem({ code: dv.mint().code, name: 'Phone' });
	assert.equal(dv.verify(cookieOf(token), '192.168.1.9').device.id, device.id);
	assert.equal(dv.verify(cookieOf(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))), null, 'one character off');
	assert.equal(dv.verify(cookieOf('AAAAAAAAAAAAAAAA.' + token.split('.')[1])), null, 'unknown id');
	assert.equal(dv.verify('nothing=here'), null); assert.equal(dv.verify(undefined), null);
	assert.equal(dv.verify(`${DEVICE_COOKIE}=junk; ${DEVICE_COOKIE}=${token}`).device.id, device.id, 'a second cookie of the name is tried');
	const disk = readFileSync(file, 'utf8');
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.ok(!disk.includes(token.split('.')[1]), 'the secret is not on disk');
	assert.ok(disk.includes(createHash('sha256').update(token.split('.')[1]).digest('hex')), 'its SHA-256 is');
	now.t += 5 * 365 * 86400_000; assert.ok(dv.verify(cookieOf(token)), 'five years later it still works (until revoked)');
	// a new instance (a restart) reads the same file
	const again = new Devices({ file, now });
	assert.equal(again.verify(cookieOf(token)).device.name, 'Phone');
});

test('last used: in memory at once, on disk batched (not one write per request)', async () => {
	const now = clock(), file = path.join(dir(), 'devices.json');
	const dv = new Devices({ file, now, touchMs: 60_000, saveDelayMs: 5 });
	const { token } = await dv.redeem({ code: dv.mint().code, ip: '192.168.1.2' });
	const t0 = JSON.parse(readFileSync(file, 'utf8')).devices[0].lastUsedAt;
	now.t += 1000; dv.verify(cookieOf(token), '192.168.1.3');
	assert.equal(dv.list()[0].lastUsedAt, t0 + 1000); assert.equal(dv.list()[0].lastIp, '192.168.1.3');
	await new Promise((r) => setTimeout(r, 30)); await dv.writing;
	assert.equal(JSON.parse(readFileSync(file, 'utf8')).devices[0].lastUsedAt, t0, 'within touchMs: not written');
	now.t += 61_000; dv.verify(cookieOf(token), '192.168.1.4');
	await new Promise((r) => setTimeout(r, 30)); await dv.writing;
	assert.equal(JSON.parse(readFileSync(file, 'utf8')).devices[0].lastIp, '192.168.1.4', 'past touchMs: written soon after');
});

test('revoke: the token stops working and every socket that device used is destroyed (not other devices’)', async () => {
	const { dv, file } = make();
	const a = await dv.redeem({ code: dv.mint().code, name: 'A' }), b = await dv.redeem({ code: dv.mint().code, name: 'B' });
	const sa1 = fakeSocket(), sa2 = fakeSocket(), sb = fakeSocket(), keep = fakeSocket();
	dv.track(a.device.id, sa1); dv.track(a.device.id, sa2); dv.track(a.device.id, sa2); dv.track(a.device.id, keep); dv.track(b.device.id, sb);
	assert.equal(sa2.listenerCount('close'), 1, 'one listener per socket');
	assert.equal(dv.open(a.device.id), 3);
	assert.equal(await dv.revoke(a.device.id, { keep }), true);
	assert.ok(sa1.destroyed && sa2.destroyed, 'its streams ended'); assert.equal(keep.destroyed, false, 'the answering socket is left to close itself'); assert.equal(sb.destroyed, false);
	assert.equal(dv.verify(cookieOf(a.token)), null); assert.ok(dv.verify(cookieOf(b.token)));
	assert.equal(await dv.revoke(a.device.id), false);
	assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).devices.map((d) => d.name), ['B'], 'on disk at once');
	sb.destroy(); assert.equal(dv.open(b.device.id), 0, 'a closed socket is forgotten');
	assert.equal((await dv.rename(b.device.id, '  Tablet ')).name, 'Tablet');
	await assert.rejects(dv.rename(b.device.id, '   '), { status: 400 });
	assert.equal(await dv.rename('AAAAAAAAAAAAAAAA', 'x'), null);
});

test('a failed write is not swallowed: pairing is rolled back, a revoke still refuses the device and says the save failed', async () => {
	const d = dir(), file = path.join(d, 'devices.json'), now = clock();
	const dv = new Devices({ file, now });
	const { token, device } = await dv.redeem({ code: dv.mint().code, name: 'Kept' });
	dv.file = path.join(d, 'no-such-folder', 'devices.json'); // every write fails from here on
	const e = await dv.redeem({ code: dv.mint().code, name: 'Lost' }).catch((x) => x);
	assert.equal(e.status, 500); assert.match(e.message, /nothing was paired/);
	assert.deepEqual(dv.list().map((x) => x.name), ['Kept'], 'rolled back');
	const r = await dv.revoke(device.id).catch((x) => x);
	assert.equal(r.status, 500); assert.match(r.message, /saving the list failed/);
	assert.equal(dv.verify(cookieOf(token)), null, 'refused from now on anyway');
	await assert.rejects(dv.rename('AAAAAAAAAAAAAAAA', 'x').then(() => { throw Object.assign(new Error('x'), { status: 'none' }); }), { status: 'none' }, 'an unknown id is still null, not a write');
	dv.file = file; await dv.save(); assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).devices, [], 'the next write that works carries the removal');
});

test('a corrupt or hand-edited file is not a crash: bad rows are dropped, a broken file set aside', () => {
	const d = dir(), file = path.join(d, 'devices.json');
	writeFileSync(file, JSON.stringify({ devices: [{ id: 'short', hash: 'x' }, { id: 'AAAAAAAAAAAAAAAA', hash: 'a'.repeat(64), name: 'ok' }, null] }));
	assert.deepEqual(new Devices({ file }).list().map((x) => x.name), ['ok']);
	writeFileSync(file, '{not json');
	assert.equal(new Devices({ file }).size, 0);
});

test('QR: known-good matrices (each decoded by jsQR when written), sizes, finder patterns, too long refused', () => {
	const fp = (t) => { const m = qrMatrix(t); return [m.version, m.mask, createHash('sha256').update(m.modules.map((r) => r.map((c) => (c ? 1 : 0)).join('')).join('\n')).digest('hex').slice(0, 16)]; };
	assert.deepEqual(fp('http://192.168.1.20:3011/pair#AbCdEfGhIjKlMnOpQrStUv'), [4, 4, '6a7cf81bcfc7f0f9']);
	assert.deepEqual(fp('https://build.example.com:3011/pair#0123456789abcdefghij_-'), [4, 2, 'cb8420472176e3b6']);
	assert.deepEqual(fp('x'), [1, 4, '1968f60e71355997']);
	assert.deepEqual(fp('A'.repeat(150)), [8, 3, '6083ea84067d0179']);
	for (const [len, ver] of [[14, 1], [15, 2], [213, 10]]) { const m = qrMatrix('a'.repeat(len)); assert.equal(m.version, ver, `length ${len}`); assert.equal(m.size, ver * 4 + 17); }
	const m = qrMatrix('http://192.168.1.20:3011/pair/#AbCdEfGhIjKlMnOpQrStUv');
	for (const [x, y] of [[0, 0], [m.size - 7, 0], [0, m.size - 7]]) { assert.equal(m.modules[y][x], true); assert.equal(m.modules[y + 1][x + 1], false); assert.equal(m.modules[y + 3][x + 3], true); }
	assert.throws(() => qrMatrix('a'.repeat(214)), /too long/);
	const svg = qrSvg('hello');
	assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 29 29"/); assert.doesNotMatch(svg, /<script|on\w+=/);
	assert.ok(PAIR_LINK.test('http://192.168.1.20:3011/pair/#AbCdEfGhIjKlMnOpQrStUv'));
	for (const bad of ['javascript:alert(1)//pair/#AbCdEfGhIjKlMnOpQrStUv', 'http://a/pair/#short', 'http://u@a/pair/#AbCdEfGhIjKlMnOpQrStUv', 'http://a b/pair/#AbCdEfGhIjKlMnOpQrStUv']) assert.equal(PAIR_LINK.test(bad), false, bad);
});

test('remote access helpers: who may pair or manage, the open paths, the QR addresses', () => {
	assert.equal(mayPair({ local: true }), true); assert.equal(mayPair({ direct: true }), true);
	for (const w of [{ remote: true, device: { id: 'x' } }, { ctl: true, local: true }, { ip: '203.0.113.9' }, { remote: true, local: true }]) assert.equal(mayPair(w), false, JSON.stringify(w));
	assert.equal(mayManage({ local: true }, 'a'), true); assert.equal(mayManage({ ip: '203.0.113.9' }, 'a'), true);
	assert.equal(mayManage({ remote: true, device: { id: 'a' } }, 'a'), true); assert.equal(mayManage({ remote: true, device: { id: 'b' } }, 'a'), false); assert.equal(mayManage({ ctl: true, local: true }, 'a'), false);
	for (const p of ['/pair/', '/pair', '/pair/pair.js', '/pair/pair.css', '/tokens.css', '/fonts/barlow-latin-400-normal.woff2', '/favicon.ico', '/favicon.svg', '/icon-180.png', '/api/app/info', '/api/devices/pair']) assert.ok(OPEN_REMOTE.test(p), p);
	for (const p of ['/', '/app.js', '/js/core.js', '/api/sessions', '/api/devices', '/api/devices/pair-code', '/api/devices/pair/', '/pair/../app.js', '/pair/x/y.js', '/healthz', '/api/feed', '/uploads/a.png', '/api/app/info/x', '/%70air/']) assert.ok(!OPEN_REMOTE.test(p), p);
	const ifaces = () => ({ lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }], eth0: [{ family: 'IPv4', address: '192.168.1.20', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }], wg0: [{ family: 'IPv4', address: '172.16.5.2', internal: false }] });
	assert.deepEqual(pairUrls({ urls: ['http://pc.lan:3011'], port: 3011, ifaces }), ['http://pc.lan:3011']);
	assert.deepEqual(pairUrls({ port: 3011, host: '0.0.0.0', ifaces }), ['http://192.168.1.20:3011', 'http://172.16.5.2:3011']);
	assert.deepEqual(pairUrls({ port: 3011, host: '192.168.1.20', ifaces }), ['http://192.168.1.20:3011']);
	assert.deepEqual(pairUrls({ port: 3011, host: '127.0.0.1', ifaces }), []);
	assert.deepEqual(pairUrls({ port: 3011, host: '0.0.0.0', inDocker: true, ifaces }), [], 'in Docker the container cannot see the PC’s addresses');
	assert.deepEqual(pairUrls({ port: 0, ifaces }), []);
});

test('remote caller: never local, gate and forwarded headers dropped unless from TRUSTED_PROXY, REMOTE_ALLOW narrows, origin is same-origin', async () => {
	const { dv } = make();
	const { token } = await dv.redeem({ code: dv.mint().code });
	const RA = remoteAccess({ devices: dv, trusted: ['127.0.0.1'], allow: [] });
	const req = (peer, headers = {}, method = 'GET') => ({ method, socket: Object.assign(new EventEmitter(), { remoteAddress: peer }), headers: { host: '192.168.1.20:3011', ...headers } });
	const r1 = req('192.168.1.7', { 'x-forwarded-for': '203.0.113.1', 'x-build-gate': 'x'.repeat(40), 'x-forwarded-proto': 'https', cookie: cookieOf(token) });
	const w1 = RA.caller(r1);
	assert.deepEqual({ ...w1, device: Boolean(w1.device) }, { ip: '192.168.1.7', ok: true, local: false, remote: true, https: false, device: true });
	assert.equal('x-build-gate' in r1.headers || 'x-forwarded-for' in r1.headers, false);
	const w2 = RA.caller(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.1, 192.168.1.8', 'x-forwarded-proto': 'https' }));
	assert.equal(w2.ip, '192.168.1.8'); assert.equal(w2.https, true); assert.equal(w2.local, false); assert.equal(w2.device, null);
	const narrow = remoteAccess({ devices: dv, allow: ['192.168.1.0/24'] });
	assert.equal(narrow.caller(req('192.168.1.7')).ok, true); assert.equal(narrow.caller(req('172.16.0.7', { cookie: cookieOf(token) })).ok, false);
	const self = { https: false };
	assert.equal(RA.originOk(req('x', { origin: 'http://192.168.1.20:3011' }, 'POST'), self), true);
	assert.equal(RA.originOk(req('x', { origin: 'HTTP://192.168.1.20:3011' }, 'POST'), self), true);
	for (const o of ['http://192.168.1.20:3009', 'https://192.168.1.20:3011', 'http://evil.example', 'null']) assert.equal(RA.originOk(req('x', { origin: o }, 'POST'), self), false, o);
	assert.equal(RA.originOk(req('x', {}, 'POST'), self), false, 'a POST must carry an Origin');
	assert.equal(RA.originOk(req('x', {}, 'GET'), self), true);
	assert.equal(RA.wsOk(req('x', {}, 'GET'), self), false, 'a WebSocket must carry one');
	assert.equal(RA.originOk(req('x', { origin: 'https://192.168.1.20:3011' }, 'POST'), { https: true }), true);
});

test('the device cap is checked before the code is used up: remove one and the same code still pairs (security review, 2026-12-15)', async () => {
	const { dv } = make();
	for (let i = 0; i < MAX_DEVICES; i++) dv.byId.set(`X${i}`, { id: `X${i}`, hash: '00', name: `d${i}`, createdAt: i, lastUsedAt: i, lastIp: '' });
	const c = dv.mint();
	await assert.rejects(dv.redeem({ secret: c.secret }), (e) => e.status === 409 && /Remove one on the PC first/.test(e.message));
	assert.ok(dv.live(), 'the code is still live');
	dv.byId.delete('X0');
	const r = await dv.redeem({ secret: c.secret, name: 'New' });
	assert.equal(r.device.name, 'New'); assert.equal(dv.live(), null, 'and now it is used');
});

test('onPair runs after every pairing with the device (never its token); a hook that throws or rejects does not undo the pairing', async () => {
	const { dv } = make(), seen = [], logs = [];
	dv.log = (m) => logs.push(m);
	dv.onPair = (d) => { seen.push(d); throw new Error('boom'); };
	const a = await dv.redeem({ secret: dv.mint().secret, name: 'Phone', ip: '192.168.1.9' });
	assert.equal(seen.length, 1); assert.deepEqual(Object.keys(seen[0]).sort(), ['createdAt', 'id', 'lastIp', 'lastUsedAt', 'name']);
	assert.deepEqual([seen[0].name, seen[0].lastIp, seen[0].id], ['Phone', '192.168.1.9', a.device.id]);
	dv.onPair = async () => { throw new Error('later'); };
	const b = await dv.redeem({ secret: dv.mint().secret, name: 'Tablet' });
	await new Promise((r) => setImmediate(r));
	assert.ok(dv.verify(cookieOf(a.token)) && dv.verify(cookieOf(b.token)), 'both paired');
	assert.ok(logs.some((m) => /pair hook: boom/.test(m)) && logs.some((m) => /pair hook: later/.test(m)), logs.join('\n'));
});

test('pairReach: the scheme and port a phone opens, never the container port when the installer said otherwise (installer review, 2026-12-15)', () => {
	assert.deepEqual(pairReach({ urls: ['https://pc.lan:8443', 'http://192.168.1.20:3011'], port: 3011, inDocker: true, publishedPort: 4011 }), { scheme: 'https', port: 8443, base: 'https://pc.lan:8443' }, 'REMOTE_URLS first');
	assert.deepEqual(pairReach({ urls: ['https://pc.lan'], port: 3011, inDocker: true }), { scheme: 'https', port: 443, base: 'https://pc.lan' }, 'the scheme default port');
	assert.deepEqual(pairReach({ urls: [], port: 3011, inDocker: true, publishedPort: 4011 }), { scheme: 'http', port: 4011, base: '' }, 'Docker: BUILD_REMOTE_PORT');
	assert.deepEqual(pairReach({ urls: [], port: 3011, inDocker: true, publishedPort: 4011, tls: true }), { scheme: 'https', port: 4011, base: '' }, 'the lan profile: Caddy on that port, https');
	assert.deepEqual(pairReach({ urls: [], port: 3011, inDocker: true }), { scheme: 'http', port: 3011, base: '' }, 'Docker defaults: 3011 published as 3011');
	assert.deepEqual(pairReach({ urls: [], port: 3011, inDocker: false, publishedPort: 4011, tls: true }), { scheme: 'http', port: 3011, base: '' }, 'native: the listener itself');
	assert.deepEqual(pairReach({ urls: ['not a url', 'ftp://x'], port: 3011 }), { scheme: 'http', port: 3011, base: '' });
});
