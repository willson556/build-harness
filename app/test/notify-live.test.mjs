// lib/config.mjs: only the live service (BUILD_LIVE=1, outside node --test) may reach the phone, through notifyPhone().
import { it as test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isLive, isTest, notifyPhone } from '../lib/config.mjs';
import { startServer, notifyStub, probe, settled } from './lib/envprobe.mjs';

test('LIVE needs BUILD_LIVE=1 and is never true under node --test; TEST is a marked throwaway instance', () => {
	assert.equal(isLive({}), false);
	assert.equal(isLive({ BUILD_LIVE: '1' }), true);
	assert.equal(isLive({ BUILD_LIVE: '0' }), false); assert.equal(isLive({ BUILD_LIVE: 'true' }), false);
	assert.equal(isLive({ BUILD_LIVE: '1', NODE_TEST_CONTEXT: 'child-v8' }), false);
	assert.equal(isLive({ BUILD_LIVE: '1', BUILD_TEST_INSTANCE: '/tmp/x' }), false); assert.equal(isLive({ BUILD_LIVE: '1', RESTRICT_CWD: '/tmp/x' }), false);
	assert.equal(isTest({}), false); assert.equal(isTest({ BUILD_TEST_INSTANCE: '/tmp/x' }), true); assert.equal(isTest({ RESTRICT_CWD: '/tmp/x' }), true);
	assert.equal(isLive(), false, 'this process runs under node --test');
});

test('notifyPhone: spawns notify with the argv as given when live; skips (and says so once per call site) when not; the switch wins', () => {
	const calls = []; const run = (cmd, args, opt) => { calls.push([cmd, args, opt]); return { on() {}, unref() {} }; };
	const logs = []; const log = console.log; console.log = (m) => logs.push(m);
	try {
		assert.equal(notifyPhone(['-t', 'T', 'body'], { why: 'site a', env: { BUILD_LIVE: '1', NOTIFY_CMD: 'notify' }, run }), true);
		assert.deepEqual(calls[0], ['notify', ['-t', 'T', 'body'], { stdio: 'ignore', detached: true }]);
		assert.equal(notifyPhone(['x'], { why: 'site a', switch: 'BOARD_NOTIFY', env: { BUILD_LIVE: '1', NOTIFY_CMD: 'notify', BOARD_NOTIFY: '0' }, run }), false);
		assert.equal(calls.length, 1);
		for (let i = 0; i < 3; i++) assert.equal(notifyPhone(['x'], { why: 'site b', env: {}, run }), false);
		assert.equal(notifyPhone(['x'], { why: 'site c', env: { BUILD_LIVE: '1', NOTIFY_CMD: 'notify', NODE_TEST_CONTEXT: '1' }, run }), false);
		assert.equal(calls.length, 1);
	} finally { console.log = log; }
	assert.deepEqual(logs, ['[notify skipped: not live] site b', '[notify skipped: not live] site c']);
});

test('notifyPhone swallows a missing notify binary and a throwing spawn, logging once', () => {
	const logs = []; const log = console.log; console.log = (m) => logs.push(m);
	try {
		let handler; const run = () => ({ on: (e, f) => { handler = f; }, unref() {} });
		assert.equal(notifyPhone(['x'], { why: 'site d', env: { BUILD_LIVE: '1', NOTIFY_CMD: 'notify' }, run }), true);
		handler(new Error('spawn notify ENOENT')); handler(new Error('spawn notify ENOENT'));
		assert.equal(notifyPhone(['x'], { why: 'site e', env: { BUILD_LIVE: '1', NOTIFY_CMD: 'notify' }, run: () => { throw new Error('boom'); } }), false);
	} finally { console.log = log; }
	assert.deepEqual(logs, ['[notify failed] site d: spawn notify ENOENT', '[notify failed] site e: boom']);
});

// a throwaway server and the two module senders, with a notify stub on PATH that records calls
async function sharePush(env, pushes = 0) {
	const stub = notifyStub(), s = await startServer({ env, stub });
	try {
		const id = (await s.call('POST', '/api/sessions', { cwd: `${s.D}/scratch` })).json.id;
		await s.call('PUT', '/api/share', { enabled: true });
		const url = (await s.call('POST', `/api/sessions/${id}/share`, {})).json.url;
		await s.call('POST', `/api/sessions/${id}/share`, { suggest: true });
		const r = await s.share(`/s/${url.split('/').pop()}/suggest`, { name: 'Sam', text: 'try this' });
		assert.equal(r.status, 200);
		await settled(stub, pushes);
		return { calls: stub.calls(), id, log: s.log() };
	} finally { s.stop(); stub.rm(); }
}

// each test has its own server and stub, on its own ports and dirs: side by side
describe('live push', { concurrency: true }, () => {
test('a server without BUILD_LIVE never runs notify: share suggestion push and board push stay silent', async () => {
	const o = await sharePush(() => ({}));
	assert.deepEqual(o.calls, []);
	assert.match(o.log, /\[notify skipped: not live\] share suggestion push/);
	const stub = notifyStub();
	try { await probe('board', {}, stub); await probe('voice', {}, stub); assert.deepEqual(stub.calls(), []); } finally { stub.rm(); }
});

test('with BUILD_LIVE=1 the share suggestion push runs notify exactly once, with the same argv as before', async () => {
	const o = await sharePush(() => ({ BUILD_LIVE: '1', NOTIFY_CMD: 'notify', PUSH_SUBJECT: 'https://build.example' }), 1);
	assert.equal(o.calls.length, 1);
	assert.deepEqual(o.calls[0], ['-t', 'Suggestion: a shared chat', '--click', `https://build.example/#/s/${o.id}`, 'Someone calling themselves “Sam” suggested a message from the public link. Open the chat to send, edit or dismiss it.']);
});

test('with BUILD_LIVE=1 the board and voice senders run notify once each; their switches still turn them off', async () => {
	const stub = notifyStub();
	try {
		await probe('board', { BUILD_LIVE: '1', NOTIFY_CMD: 'notify' }, stub, 1); assert.deepEqual(stub.calls(), [['-t', 'board probe', 'body']]);
		await probe('voice', { BUILD_LIVE: '1', NOTIFY_CMD: 'notify' }, stub, 2); assert.equal(stub.calls().length, 2); assert.equal(stub.calls()[1][1], 'Claude answered');
		await probe('board', { BUILD_LIVE: '1', NOTIFY_CMD: 'notify', BOARD_NOTIFY: '0' }, stub); await probe('voice', { BUILD_LIVE: '1', NOTIFY_CMD: 'notify', VOICE_NOTIFY: '0' }, stub);
		assert.equal(stub.calls().length, 2);
	} finally { stub.rm(); }
});
});

test('notifyPhone: NTFY_URL posts the body with title= and click= query parameters and the token; NOTIFY_CMD is run as given; neither set sends nothing (said once)', async () => {
	const posts = []; const post = async (u, o) => { posts.push([String(u), o.method, o.headers, o.body]); return { ok: true }; };
	assert.equal(notifyPhone(['-t', 'T', '--click', 'https://x/#/s/1', 'body', 'text'], { why: 'n1', env: { BUILD_LIVE: '1', NTFY_URL: 'https://ntfy.example/topic', NTFY_TOKEN: 'tk' }, post }), true);
	assert.deepEqual(posts, [['https://ntfy.example/topic?title=T&click=https%3A%2F%2Fx%2F%23%2Fs%2F1', 'POST', { Authorization: 'Bearer tk' }, 'body text']]);
	const calls = []; const run = (cmd, args) => { calls.push([cmd, args]); return { on() {}, unref() {} }; };
	assert.equal(notifyPhone(['x'], { why: 'n2', env: { BUILD_LIVE: '1', NOTIFY_CMD: 'my-notify' }, run }), true);
	assert.deepEqual(calls, [['my-notify', ['x']]]);
	const logs = []; const log = console.log; console.log = (m) => logs.push(m);
	try { for (let i = 0; i < 3; i++) assert.equal(notifyPhone(['x'], { why: 'n3', env: { BUILD_LIVE: '1' }, run, post }), false); } finally { console.log = log; }
	assert.equal(logs.length, 1); assert.match(logs[0], /neither NTFY_URL nor NOTIFY_CMD/);
	assert.equal(calls.length, 1); assert.equal(posts.length, 1);
});
