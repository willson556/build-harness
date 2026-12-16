// lib/config.mjs: only the live service (BUILD_LIVE=1, outside node --test) counts as live. build has no phone sender of its own (ntfy and NOTIFY_CMD were removed 2026-12-15):
// the second half proves a live-like server with the old settings and a `notify` binary on PATH never runs it.
import { it as test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as config from '../lib/config.mjs';
import { isLive, isTest } from '../lib/config.mjs';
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
	const stub = notifyStub();
	try { await probe('board', {}, stub); await probe('voice', {}, stub); assert.deepEqual(stub.calls(), []); } finally { stub.rm(); }
});

test('a live-like server with the old NOTIFY_CMD / NTFY_URL settings never runs notify and never calls out: share, board and voice senders do nothing outside the router', async () => {
	const o = await sharePush(() => ({ BUILD_LIVE: '1', NOTIFY_CMD: 'notify', NTFY_URL: 'http://127.0.0.1:9/never', NTFY_TOKEN: 'x', PUSH_SUBJECT: 'https://build.example' }), 0);
	assert.deepEqual(o.calls, []);
	const stub = notifyStub();
	try {
		for (const w of ['board', 'voice']) await probe(w, { BUILD_LIVE: '1', NOTIFY_CMD: 'notify', NTFY_URL: 'http://127.0.0.1:9/never' }, stub, 0);
		assert.deepEqual(stub.calls(), []);
	} finally { stub.rm(); }
});
});

test('config has no phone sender left (notifyPhone, NTFY_*, NOTIFY_CMD are gone)', () => {
	assert.equal(config.notifyPhone, undefined);
});
