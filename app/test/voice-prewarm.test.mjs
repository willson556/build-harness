// Voice pre-warm (2026-11-19): ChatManager.prewarm wakes an asleep chat's process ahead of his words, and Voice.warm shares one
// wake per chat. Stand-in views and managers: no claude process is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatManager } from '../lib/chat.mjs';
import { Voice } from '../lib/voice.mjs';

const prewarm = ChatManager.prototype.prewarm;
function mgr({ meta = {}, mayRun } = {}) {
	const m = { woke: 0, store: { session: () => meta }, mayRun, held: false, restartBlocks() { return this.held; } };
	m.ensureLive = async (v) => { m.woke++; await new Promise((r) => setTimeout(r, 20)); v.live = { working: false, lastActivity: 0 }; return v.live; };
	return m;
}

test('an asleep chat is woken, and its new process counts as active', async () => {
	const m = mgr(), v = { cwd: '/x' };
	assert.equal(await prewarm.call(m, v), 'woke');
	assert.equal(m.woke, 1);
	assert.ok(Date.now() - v.live.lastActivity < 1000);
});
test('a live idle chat is only marked active; a working one is left alone', async () => {
	const m = mgr(), v = { live: { working: false, lastActivity: 0 } };
	assert.equal(await prewarm.call(m, v), 'live'); assert.equal(m.woke, 0); assert.ok(v.live.lastActivity > 0);
	v.live = { working: true, lastActivity: 5 };
	assert.equal(await prewarm.call(m, v), 'live'); assert.equal(v.live.lastActivity, 5);
});
test('a wake already under way is joined, not repeated', async () => {
	const m = mgr(), v = { waking: new Promise((r) => setTimeout(r, 10)) };
	assert.equal(await prewarm.call(m, v), 'live'); assert.equal(m.woke, 0);
});
test('never while a move, a login switch or a send is starting it; never where the instance may not run', async () => {
	for (const v of [{ starting: true }, { moving: Promise.resolve() }, { switching: true }]) assert.equal(await prewarm.call(mgr(), v), 'busy');
	assert.equal(await prewarm.call(mgr({ meta: { pendingMove: { cwd: '/y' } } }), {}), 'busy');
	const m = mgr({ mayRun: () => false });
	assert.equal(await prewarm.call(m, { cwd: '/elsewhere' }), 'refused'); assert.equal(m.woke, 0);
});
test('nothing is started while a deploy waits to restart', async () => {
	const m = mgr(); m.held = true;
	assert.equal(await prewarm.call(m, { cwd: '/x' }), 'held'); assert.equal(m.woke, 0);
});
test('a failed wake under way is reported, not thrown', async () => {
	const v = { waking: Promise.reject(new Error('x')) };
	assert.equal(await prewarm.call(mgr(), v), 'error');
});
test('a process still exiting (v.closing) does not stop the wake: wake() waits for it', async () => {
	const m = mgr(), v = { closing: Promise.resolve() };
	assert.equal(await prewarm.call(m, v), 'woke');
});
test('Voice.warm: two calls at once share one wake; errors are answered, not thrown', async () => {
	let n = 0;
	const chat = { prewarm: async (v) => { n++; await new Promise((r) => setTimeout(r, 20)); v.live = {}; return 'woke'; } };
	const voice = new Voice({ chat, store: {}, file: join(mkdtempSync(join(tmpdir(), 'vpw-')), 'voice.json'), account: 'personal', projects: () => [] });
	voice.interpret = async () => ({ cmd: null }); // not the real model: no network
	const v = {};
	const [a, b] = await Promise.all([voice.warm(v), voice.warm(v)]);
	assert.equal(n, 1); assert.equal(a.state, 'woke'); assert.equal(b.state, 'woke'); assert.equal(v.prewarming, null);
	chat.prewarm = async () => { throw new Error('nope'); };
	assert.equal((await voice.warm({})).state, 'error: nope');
});
