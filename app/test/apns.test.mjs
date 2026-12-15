// lib/apns.mjs + the app tokens in lib/push.mjs (Ben, 2026-11-30: native app notifications). No network: requests are injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Apns, providerToken, apnsPayload, findKey } from '../lib/apns.mjs';
import { Push } from '../lib/push.mjs';

const TOKEN = 'ab'.repeat(32);

test('the provider token is an ES256 JWT for the team and key that verifies with the public key', () => {
	const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
	const jwt = providerToken({ key: privateKey, keyId: 'ABCDEFGHIJ', teamId: 'TEAMID1234', now: 1_800_000_000_000 });
	const [h, c, s] = jwt.split('.');
	assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'ABCDEFGHIJ' });
	assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url')), { iss: 'TEAMID1234', iat: 1_800_000_000 });
	assert.equal(verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), true);
});

test('findKey: the AuthKey_<id>.p8 in the folder, its id from the name, the team and topic from the settings', () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'apns-'));
	try {
		assert.equal(findKey({}, d), null);
		writeFileSync(path.join(d, 'AuthKey_S43NM825K4.p8'), 'x');
		assert.equal(findKey({}, d), null, 'no team and app configured: no APNs');
		assert.equal(findKey({ APNS_TOPIC: 'x.y' }, d), null, 'a topic without a team is not enough');
		assert.deepEqual(findKey({ APNS_TEAM: 'TEAMID1234', APNS_TOPIC: 'com.example.build' }, d), { file: path.join(d, 'AuthKey_S43NM825K4.p8'), keyId: 'S43NM825K4', teamId: 'TEAMID1234', topic: 'com.example.build' });
	} finally { rmSync(d, { recursive: true }); }
});

test('payload: alert, sound, badge, thread, and the page path the tap opens', () => {
	assert.deepEqual(apnsPayload({ title: 'Home: chat', body: 'Needs you: pick', url: '/#/s/abc', tag: 'abc', badge: 2 }),
		{ aps: { alert: { title: 'Home: chat', body: 'Needs you: pick' }, sound: 'default', 'thread-id': 'abc', badge: 2 }, url: '/#/s/abc' });
});

test('send: the right host, headers and outcome; a dead token is "gone"; a rejected provider token is renewed', async () => {
	const seen = []; let reply = { status: 200 };
	const a = new Apns({ keyId: 'K', teamId: 'T', topic: 'com.example.build' }, { request: async (env, h, body) => { seen.push({ env, h, body: JSON.parse(body) }); return reply; } });
	let r = await a.send({ token: TOKEN, env: 'development' }, { title: 't', body: 'b', url: '/#/s/x', tag: 'x' });
	assert.equal(r.ok, true);
	assert.equal(seen[0].env, 'development');
	assert.equal(seen[0].h[':path'], `/3/device/${TOKEN}`);
	assert.equal(seen[0].h['apns-topic'], 'com.example.build');
	assert.equal(seen[0].h['apns-push-type'], 'alert');
	assert.equal(seen[0].h['apns-collapse-id'], 'x');
	assert.equal((await a.send({ token: TOKEN, env: 'production' }, { title: 't' }), seen[1].env), 'production');
	reply = { status: 410, reason: 'Unregistered' }; r = await a.send({ token: TOKEN }, {}); assert.deepEqual([r.ok, r.gone], [false, true]);
	reply = { status: 400, reason: 'BadDeviceToken' }; r = await a.send({ token: TOKEN }, {}); assert.equal(r.gone, true);
	reply = { status: 403, reason: 'ExpiredProviderToken' }; a.token(); r = await a.send({ token: TOKEN }, {}); assert.equal(a.jwt, null);
	reply = { status: 429, reason: 'TooManyRequests' }; r = await a.send({ token: TOKEN }, {}); assert.deepEqual([r.ok, r.gone], [false, false]);
});

test('push.mjs: app tokens are kept, sent to first, dropped when dead, and an iPhone Web Push copy stays quiet while the app has one', async () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'push-'));
	try {
		const web = [], app = []; let appReply = { ok: true, status: 200 };
		const p = new Push({ file: path.join(d, 'push.json'), subject: 'https://x', send: async (sub) => { web.push(sub.endpoint); }, apns: { send: async (dev, msg) => { app.push([dev.token, msg.title]); return appReply; } } });
		assert.throws(() => p.subscribeApp('nothex', 'development'), /not an APNs device token/);
		assert.throws(() => p.subscribeApp(TOKEN, 'staging'), /env must be/);
		p.subscribe({ endpoint: 'https://web.push/iphone', keys: { p256dh: 'p', auth: 'a' } }, 'iPhone');
		p.subscribe({ endpoint: 'https://web.push/mac', keys: { p256dh: 'p', auth: 'a' } }, 'Mac');
		assert.equal(await p.send({ title: 'one' }), 2, 'no app yet: both web devices');
		p.subscribeApp(TOKEN.toUpperCase(), 'development', 'iPhone app'); p.subscribeApp(TOKEN, 'development', 'iPhone app');
		assert.equal(p.data.apps.length, 1, 'one per token');
		assert.equal(p.hasApp(), true);
		web.length = 0;
		assert.equal(await p.send({ title: 'two' }), 2, 'the app and the Mac');
		assert.deepEqual(app, [[TOKEN, 'two']]); assert.deepEqual(web, ['https://web.push/mac']);
		const ids = p.list(); assert.equal(ids.filter((x) => x.kind === 'app').length, 1);
		appReply = { ok: false, status: 410, reason: 'Unregistered', gone: true };
		await p.send({ title: 'three' });
		assert.equal(p.hasApp(), false, 'a dead token is dropped');
		p.subscribeApp(TOKEN, 'production'); const id = p.list().find((x) => x.kind === 'app').id;
		assert.equal(p.removeId(id), 1); assert.equal(p.hasApp(), false);
	} finally { rmSync(d, { recursive: true }); }
});

test('review fixes: a topic mismatch keeps the token; an APNs failure lets the iPhone Web Push copy through and flags it; at most 10 app tokens', async () => {
	let reply = { status: 400, reason: 'DeviceTokenNotForTopic' };
	const a = new Apns({ keyId: 'K', teamId: 'T', topic: 'wrong.topic' }, { request: async () => reply });
	const err = console.error; console.error = () => {};
	try { assert.equal((await a.send({ token: TOKEN }, {})).gone, false); } finally { console.error = err; }
	const d = mkdtempSync(path.join(os.tmpdir(), 'push-'));
	try {
		const web = []; let appReply = { ok: false, status: 500, reason: 'InternalServerError', gone: false };
		const p = new Push({ file: path.join(d, 'push.json'), subject: 'https://x', send: async (sub) => { web.push(sub.endpoint); }, apns: { send: async () => appReply } });
		p.subscribe({ endpoint: 'https://web.push/iphone', keys: { p256dh: 'p', auth: 'a' } }, 'iPhone');
		p.subscribeApp(TOKEN, 'production');
		console.error = () => {};
		try { assert.equal(await p.send({ title: 'x' }), 1, 'Apple failed: the iPhone Web Push copy goes'); } finally { console.error = err; }
		assert.deepEqual(web, ['https://web.push/iphone']); assert.equal(p.lastAppFailed, true);
		appReply = { ok: true, status: 200 }; web.length = 0;
		assert.equal(await p.send({ title: 'y' }), 1); assert.deepEqual(web, []); assert.equal(p.lastAppFailed, false);
		for (let i = 0; i < 15; i++) p.subscribeApp(i.toString(16).padStart(2, '0').repeat(32), 'development');
		assert.equal(p.data.apps.length, 10);
	} finally { rmSync(d, { recursive: true }); }
});
