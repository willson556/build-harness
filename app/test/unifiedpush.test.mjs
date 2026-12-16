// lib/unifiedpush.mjs (the Android app's push) + its device entries in lib/push.mjs + the widget feed. No fixed sleeps or ports:
// a local http server on port 0 is the fake endpoint, allowed through UNIFIEDPUSH_ALLOW_HTTP (the test-only config switch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createECDH, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UnifiedPush, checkEndpoint, notifyBody, BODY_MAX, FIT } from '../lib/unifiedpush.mjs';
import { unifiedpushConfig } from '../lib/config.mjs';
import { Push } from '../lib/push.mjs';
import { WidgetFeed, widgetSnapshot } from '../lib/widget.mjs';

const CFG = { hosts: ['ntfy.example.com'], allowHttp: false };
const EP = 'https://ntfy.example.com/upAbC123?up=1';

// the app's side of RFC 8291 (aes128gcm), written from the RFC with node:crypto only: the test's own keys decrypt what the fake endpoint got
function appKeys() { const e = createECDH('prime256v1'); e.generateKeys(); const auth = randomBytes(16); return { e, auth, p256dh: e.getPublicKey().toString('base64url'), authB64: auth.toString('base64url') }; }
function decrypt(body, k) {
	const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
	assert.equal(idlen, 65); assert.equal(rs, 4096); assert.ok(ct.length <= rs);
	const ikm = Buffer.from(hkdfSync('sha256', k.e.computeSecret(asPub), k.auth, Buffer.concat([Buffer.from('WebPush: info\0'), k.e.getPublicKey(), asPub]), 32));
	const cek = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)), nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
	const d = createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(-16));
	const pt = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
	assert.equal(pt[pt.length - 1], 2, 'last-record delimiter');
	return pt.subarray(0, -1).toString('utf8');
}
const K = appKeys(), KEYS = { p256dh: K.p256dh, auth: K.authB64 };

test('config: a comma list of hosts, empty = off, http only with the test switch', () => {
	assert.deepEqual(unifiedpushConfig({}), { hosts: [], allowHttp: false });
	assert.deepEqual(unifiedpushConfig({ UNIFIEDPUSH_HOSTS: ' Ntfy.Example.com, ,b.example:8443', UNIFIEDPUSH_ALLOW_HTTP: '1' }), { hosts: ['ntfy.example.com', 'b.example:8443'], allowHttp: true });
});

test('endpoint guard: https only, host on the list, no login in the URL, 400 otherwise', () => {
	assert.equal(checkEndpoint(EP, CFG).hostname, 'ntfy.example.com');
	for (const bad of ['http://ntfy.example.com/x', 'https://evil.example/x', 'https://ntfy.example.com.evil.example/x', 'https://u:p@ntfy.example.com/x', 'not a url', '', 'https://127.0.0.1/x', 'ftp://ntfy.example.com/x'])
		assert.throws(() => checkEndpoint(bad, CFG), (e) => e.status === 400, bad);
	assert.equal(checkEndpoint('https://b.example:8443/x', { hosts: ['b.example:8443'] }).host, 'b.example:8443');
	assert.throws(() => checkEndpoint('https://b.example:9/x', { hosts: ['b.example:8443'] }), (e) => e.status === 400, 'a host with a port is matched with its port');
	assert.equal(checkEndpoint('http://ntfy.example.com/x', { ...CFG, allowHttp: true }).protocol, 'http:');
});

test('notify body: the flat wire format, the APNs rich fields as `build`, under the 4096-byte limit', () => {
	const card = { reqId: 'r1', question: 'Pick', options: ['a', 'b'], multi: false, count: 1 };
	const o = notifyBody({ title: 'Home: chat', body: 'Needs you: pick', url: '/#/s/abc', tag: 'abc', badge: 2, rich: { sid: 'abc', kind: 'ask', chat: 'chat', project: 'Home', text: 'Which one?', card } });
	assert.deepEqual(o, { t: 'notify', title: 'Home: chat', body: 'Needs you: pick', url: '/#/s/abc', tag: 'abc', badge: 2, build: { sid: 'abc', kind: 'ask', chat: 'chat', project: 'Home', text: 'Which one?', card } });
	assert.deepEqual(notifyBody({ title: 'T', body: 'B' }), { t: 'notify', title: 'T', body: 'B', url: '/' });
	const big = notifyBody({ title: 'T', body: 'é'.repeat(3000), url: '/', rich: { sid: 's', text: 'x'.repeat(9000) } });
	assert.ok(Buffer.byteLength(JSON.stringify(big)) <= FIT);
	const cut = notifyBody({ title: 'T', body: 'B', url: '/', rich: { sid: 's', kind: 'ask', text: 'x'.repeat(9000), card } });
	assert.deepEqual(cut.build.card, card, 'the card survives, the expanded text is cut'); assert.ok(cut.build.text.endsWith('…') && Buffer.byteLength(JSON.stringify(cut)) <= FIT);
});

// a fake ntfy: records each request, answers with the next status in `answers`
function fake(answers) {
	const seen = [];
	const srv = http.createServer((req, res) => { const b = []; req.on('data', (c) => { b.push(c); }); req.on('end', () => { seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(b) }); res.writeHead(answers.shift() ?? 200, answers.location ? { location: answers.location } : {}); res.end(); }); });
	return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, base: `http://127.0.0.1:${srv.address().port}` })));
}

test('real POST to a local endpoint: body, headers, ok / gone / error / redirect refused', async () => {
	const f = await fake([200, 410, 404, 503, 302]);
	try {
		const host = new URL(f.base).host;
		const up = new UnifiedPush({ hosts: [host], allowHttp: true });
		const dev = { token: `${f.base}/upX?up=1`, env: 'unifiedpush', ...KEYS };
		const r1 = await up.send(dev, { title: 'T', body: 'B', url: '/#/s/1', tag: 'one', badge: 1 });
		assert.deepEqual(r1, { ok: true, status: 200, reason: '', gone: false });
		assert.equal(f.seen[0].url, '/upX?up=1'); assert.equal(f.seen[0].headers['content-encoding'], 'aes128gcm'); assert.ok(!f.seen[0].body.toString('latin1').includes('"title"'), 'not plaintext'); assert.equal(f.seen[0].headers.urgency, 'high'); assert.equal(f.seen[0].headers.ttl, '3600');
		assert.deepEqual(JSON.parse(decrypt(f.seen[0].body, K)), { t: 'notify', title: 'T', body: 'B', url: '/#/s/1', tag: 'one', badge: 1 });
		assert.equal((await up.send(dev, { title: 'x' })).gone, true, '410 = gone');
		assert.equal((await up.send(dev, { title: 'x' })).gone, true, '404 = gone');
		const r4 = await up.send(dev, { title: 'x' }); assert.equal(r4.ok, false); assert.equal(r4.gone, false); assert.equal(r4.status, 503);
		const r5 = await up.send(dev, { title: 'x' }); assert.equal(r5.ok, false); assert.match(r5.reason, /redirect/);
		const snap = { v: 1, at: 5, rows: [{ id: 'a', title: 'A', project: 'P', state: 'need', at: 1, preview: 'hi' }], pinned: { need: 1, run: 0, unread: 0 }, shown: { need: 1, run: 0, unread: 0 } };
		f.srv.closeAllConnections(); const f2 = await fake([200]); try {
			const up2 = new UnifiedPush({ hosts: [new URL(f2.base).host], allowHttp: true });
			const r = await up2.sendBackground({ token: `${f2.base}/w`, ...KEYS }, { widget: snap });
			assert.equal(r.ok, true); assert.equal(f2.seen[0].headers.urgency, 'low');
			assert.deepEqual(JSON.parse(decrypt(f2.seen[0].body, K)), { t: 'widget', ...snap });
		} finally { f2.srv.close(); }
		assert.equal((await up.send({ token: 'https://evil.example/x', ...KEYS }, { title: 'x' })).ok, false, 'a stored endpoint off the list is never contacted');
	} finally { f.srv.close(); }
});

test('widget body: 16 long rows still fit the budget after encryption (and as base64)', async () => {
	const rows = Array.from({ length: 16 }, (_, i) => ({ id: `${i}`.padStart(36, 'x'), title: 'T'.repeat(80), project: 'P'.repeat(40), account: 'personal', pinned: i < 8, state: 'run', at: 1, preview: 'p'.repeat(160) }));
	let body;
	const up = new UnifiedPush(CFG, { post: async (u, h, b) => { body = b; return { status: 200 }; } });
	await up.sendBackground({ token: EP, ...KEYS }, { widget: widgetSnapshot(rows.map((r) => ({ ...r, last: 1 }))) });
	assert.ok(Buffer.byteLength(body) <= 3003 && Math.ceil(body.length / 3) * 4 <= BODY_MAX, `${body.length} bytes, ${Math.ceil(body.length / 3) * 4} as base64`);
	const plain = decrypt(body, K); assert.ok(Buffer.byteLength(plain) <= FIT); assert.equal(JSON.parse(plain).t, 'widget');
});

function rig(extra = {}) {
	const d = mkdtempSync(path.join(os.tmpdir(), 'up-')); const got = [], web = [], apnsGot = [];
	const up = { validate: (u) => checkEndpoint(u, CFG), send: async (dev, m) => { got.push(['send', dev.token, m.title]); return up.reply; }, sendBackground: async (dev, data) => { got.push(['bg', dev.token, Object.keys(data)]); return up.reply; }, reply: { ok: true, status: 200 } };
	const apns = { send: async (dev) => { apnsGot.push(dev.token); return { ok: true, status: 200 }; }, sendBackground: async () => ({ ok: true }) };
	const p = new Push({ file: path.join(d, 'push.json'), subject: 'https://x', send: async (s) => { web.push(s.endpoint); }, up, apns: extra.noApns ? null : apns, ...(extra.noUp ? { up: null } : {}) });
	return { d, p, up, got, web, apnsGot, done: () => rmSync(d, { recursive: true }) };
}

test('push: an unifiedpush device is kept as-is, sent through the UnifiedPush sender, APNs devices through APNs', async () => {
	const r = rig();
	try {
		r.p.subscribeApp('ab'.repeat(32), 'production', 'iPhone app');
		r.p.subscribeApp(EP, 'unifiedpush', undefined, KEYS);
		assert.equal(r.p.data.apps.at(-1).token, EP, 'URL kept verbatim (case, query)'); assert.equal(r.p.data.apps.at(-1).device, 'Android app');
		assert.equal(await r.p.send({ title: 'hello' }), 2);
		assert.deepEqual(r.got, [['send', EP, 'hello']]); assert.deepEqual(r.apnsGot, ['ab'.repeat(32)]);
		assert.equal(await r.p.sendBackground({ widget: { v: 1 } }), 2); assert.deepEqual(r.got[1], ['bg', EP, ['widget']]);
		assert.equal(r.p.list().find((x) => x.token === undefined && x.env === 'unifiedpush', undefined, KEYS).kind, 'app');
		assert.equal(r.p.canSendApp(), true);
	} finally { r.done(); }
});

test('push: Android registration refused with a 400 when off or off the allow-list; gone (404/410) drops the device', async () => {
	const off = rig({ noUp: true });
	try { assert.throws(() => off.p.subscribeApp(EP, 'unifiedpush', undefined, KEYS), (e) => e.status === 400 && /UNIFIEDPUSH_HOSTS/.test(e.message)); } finally { off.done(); }
	const r = rig();
	try {
		assert.throws(() => r.p.subscribeApp('https://evil.example/x', 'unifiedpush', undefined, KEYS), (e) => e.status === 400);
		assert.throws(() => r.p.subscribeApp('http://ntfy.example.com/x', 'unifiedpush', undefined, KEYS), (e) => e.status === 400);
		assert.throws(() => r.p.subscribeApp('ab'.repeat(32), 'bogus'), (e) => e.status === 400);
		r.p.subscribeApp(EP, 'unifiedpush', undefined, KEYS);
		r.up.reply = { ok: false, status: 503, reason: '' };
		assert.equal(await r.p.send({ title: 'x' }), 0); assert.equal(r.p.lastAppFailed, true); assert.equal(r.p.hasApp(), true);
		r.up.reply = { ok: false, status: 410, reason: '', gone: true };
		assert.equal(await r.p.send({ title: 'x' }), 0); assert.equal(r.p.hasApp(), false, 'dropped');
	} finally { r.done(); }
});

test('push: only Android devices (no APNs at all): the widget feed still runs and sends', async () => {
	const r = rig({ noApns: true });
	try {
		r.p.subscribeApp(EP, 'unifiedpush', undefined, KEYS);
		assert.equal(r.p.canSendApp(), true);
		let t = 0; const feed = new WidgetFeed({ list: async () => [{ id: 'a', title: 'A', state: 'running', last: 1 }], push: r.p, settleMs: 1, gapMs: 1, now: () => (t += 1000) });
		await feed.tick();
		assert.deepEqual(r.got.map((g) => g[0]), ['bg']);
	} finally { r.done(); }
});

test('push: install / replaces make a re-registration replace the install\'s entry; sign-out removes it; iPhone behaviour unchanged', async () => {
	const r = rig();
	try {
		const E = (n) => `https://ntfy.example.com/up${n}?up=1`;
		assert.equal(r.p.subscribeApp(E(1), 'unifiedpush', 'Android app', { ...KEYS, install: 'inst-A' }), 0);
		assert.equal(r.p.subscribeApp(E(2), 'unifiedpush', 'Android app', { ...KEYS, install: 'inst-A' }), 1, 'same install: the older endpoint is replaced');
		assert.deepEqual(r.p.data.apps.map((a) => a.token), [E(2)]); assert.equal(r.p.data.apps[0].install, 'inst-A');
		r.p.subscribeApp(E(9), 'unifiedpush', 'Android app', { ...KEYS, install: 'inst-B' });
		assert.equal(r.p.data.apps.length, 2, 'another install keeps its own entry');
		assert.equal(r.p.subscribeApp(E(3), 'unifiedpush', 'Android app', { ...KEYS, replaces: E(2) }), 1, 'replaces: by the previous endpoint, with no install id');
		assert.deepEqual(r.p.data.apps.map((a) => a.token).sort(), [E(3), E(9)].sort());
		assert.equal(r.p.subscribeApp(E(3), 'unifiedpush', undefined, KEYS), 0, 'the same token again: a refresh, nothing replaced');
		assert.equal(r.p.data.apps.length, 2);
		// a refused registration removes nothing
		assert.throws(() => r.p.subscribeApp('https://evil.example/x', 'unifiedpush', 'x', { ...KEYS, install: 'inst-B', replaces: E(3) }), (e) => e.status === 400);
		assert.equal(r.p.data.apps.length, 2);
		assert.throws(() => r.p.subscribeApp(E(4), 'unifiedpush', 'x', { ...KEYS, install: 'bad id!' }), (e) => e.status === 400);
		// an iPhone token is untouched by an Android install id, and the iPhone path without the options is as before
		r.p.subscribeApp('ab'.repeat(32), 'production', 'iPhone app');
		r.p.subscribeApp(E(5), 'unifiedpush', 'Android app', { ...KEYS, install: 'inst-B' });
		assert.equal(r.p.data.apps.length, 3); assert.ok(r.p.data.apps.some((a) => a.token === 'ab'.repeat(32)));
		// sign-out
		assert.equal(r.p.unsubscribeApp(E(5)), 1); assert.equal(r.p.unsubscribeApp(E(5)), 0, 'repeating is harmless');
		assert.equal(r.p.unsubscribeApp('ab'.repeat(32).toUpperCase()), 1, 'APNs tokens match case-insensitively, as they are stored');
		assert.deepEqual(r.p.data.apps.map((a) => a.token), [E(3)]);
	} finally { r.done(); }
});

test('endpoint host not allowed: the message says what to do and names the allowed hosts', () => {
	assert.throws(() => checkEndpoint('https://ntfy.sh/up1', { hosts: ['a.example', 'b.example'] }), (e) => e.status === 400 && /ntfy\.sh/.test(e.message) && /default server to one of a\.example, b\.example/.test(e.message));
	assert.throws(() => checkEndpoint('https://ntfy.sh/up1', { hosts: ['a.example'] }), (e) => /default server to a\.example, then/.test(e.message));
});

test('push: p256dh and auth are required for a UnifiedPush device (400), validated, stored, and encrypted bodies go to the endpoint', async () => {
	const r = rig();
	try {
		for (const bad of [{}, { p256dh: K.p256dh }, { auth: K.authB64 }, { p256dh: K.p256dh, auth: 'AAAA' }, { p256dh: 'AAAA', auth: K.authB64 }, { p256dh: Buffer.alloc(65, 1).toString('base64url'), auth: K.authB64 }])
			assert.throws(() => r.p.subscribeApp(EP, 'unifiedpush', 'x', bad), (e) => e.status === 400 && /p256dh/.test(e.message), JSON.stringify(bad));
		assert.equal(r.p.data.apps.length, 0);
		r.p.subscribeApp(EP, 'unifiedpush', 'Android app', KEYS);
		assert.deepEqual([r.p.data.apps[0].p256dh, r.p.data.apps[0].auth], [K.p256dh, K.authB64]);
		const f = await fake([200]);
		try {
			const up = new UnifiedPush({ hosts: [new URL(f.base).host], allowHttp: true });
			assert.equal((await up.send({ token: `${f.base}/u`, ...KEYS }, { title: 'secret title', body: 'secret body', url: '/#/s/1' })).ok, true);
			assert.deepEqual(JSON.parse(decrypt(f.seen[0].body, K)), { t: 'notify', title: 'secret title', body: 'secret body', url: '/#/s/1' });
			assert.ok(!f.seen[0].body.includes('secret'));
			const other = appKeys(); assert.throws(() => decrypt(f.seen[0].body, other), 'another key cannot read it');
			const gone = await up.send({ token: `${f.base}/u` }, { title: 'x' }); assert.equal(gone.gone, true, 'an entry without keys is dropped, not retried');
		} finally { f.srv.close(); }
	} finally { r.done(); }
});

test('endpoint allow-list: host:443 matches an https URL with the default port, an entry without a port allows any port (documented)', () => {
	assert.equal(checkEndpoint('https://b.example/x', { hosts: ['b.example:443'] }).hostname, 'b.example');
	assert.equal(checkEndpoint('https://b.example:443/x', { hosts: ['b.example:443'] }).hostname, 'b.example');
	assert.throws(() => checkEndpoint('https://b.example:8443/x', { hosts: ['b.example:443'] }), (e) => e.status === 400);
	assert.equal(checkEndpoint('https://b.example:8443/x', { hosts: ['b.example'] }).port, '8443', 'no port in the entry: any port');
});

test('push: a hung UnifiedPush endpoint never holds up APNs (parallel, APNs not behind it), results still counted', async () => {
	const r = rig(); let release; const hung = new Promise((res) => { release = res; });
	try {
		r.up.send = async (dev) => { r.got.push(['up-start']); await hung; return { ok: true, status: 200 }; };
		r.p.subscribeApp(EP, 'unifiedpush', 'Android app', KEYS); r.p.subscribeApp('ab'.repeat(32), 'production', 'iPhone app');
		const done = r.p.send({ title: 'x' }, { detail: true });
		await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
		assert.deepEqual(r.apnsGot, ['ab'.repeat(32)], 'APNs was sent while the endpoint is still hanging'); assert.deepEqual(r.got, [['up-start']]);
		release(); const out = await done;
		assert.equal(out.sent, 2); assert.deepEqual(out.results.map((x) => x.ok), [true, true]); assert.equal(r.p.lastAppFailed, false);
	} finally { r.done(); }
});

test('push: lastAppFailed is the APNs outcome when an iPhone is registered (what master did), an Android outcome only for an Android-only install', async () => {
	const r = rig(); const T = 'ab'.repeat(32);
	try {
		r.p.subscribeApp(EP, 'unifiedpush', 'Android app', KEYS); r.p.subscribeApp(T, 'production', 'iPhone app');
		r.up.reply = { ok: false, status: 503, reason: '' };
		await r.p.send({ title: 'x' }); assert.equal(r.p.lastAppFailed, false, 'Android failing, iPhone reached: the iPhone Web Push copy stays quiet');
		r.up.reply = { ok: true, status: 200 }; r.p.apns.send = async () => ({ ok: false, status: 500, reason: 'x' });
		await r.p.send({ title: 'x' }); assert.equal(r.p.lastAppFailed, true, 'APNs failing while Android is fine: as master (the iPhone falls back)');
		r.p.unsubscribeApp(T); r.up.reply = { ok: false, status: 503, reason: '' };
		await r.p.send({ title: 'x' }); assert.equal(r.p.lastAppFailed, true, 'Android-only and failing');
		r.up.reply = { ok: true, status: 200 }; await r.p.send({ title: 'x' }); assert.equal(r.p.lastAppFailed, false);
	} finally { r.done(); }
});
