// lib/feed.mjs: the Feed itself (roadmap stage 2): ping listeners, send, dropping dead and overfull subscribers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Feed } from '../lib/feed.mjs';
const sub = (o = {}) => { const s = { got: [], writableEnded: false, destroyed: false, writableLength: 0, write(d) { if (s.boom) throw new Error('boom'); s.got.push(d); return true; }, destroy() { s.destroyed = true; }, ...o }; return s; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('onPing listeners run on every ping, in order, and a throwing one does not stop the others or the changed line', async () => {
	const f = new Feed({ delay: 20 }), calls = [], s = sub(); f.subscribe(s);
	f.onPing(() => calls.push('board')).onPing(() => { throw new Error('x'); }).onPing(() => calls.push('follows'));
	const err = console.error; const logged = []; console.error = (...a) => logged.push(a.join(' '));
	try { f.ping(); f.ping(); } finally { console.error = err; }
	assert.deepEqual(calls, ['board', 'follows', 'board', 'follows'], 'every call, not just the first of a window');
	assert.equal(logged.length, 2); assert.match(logged[0], /ping listener: x/);
	await sleep(60); assert.deepEqual(s.got, ['data: {"t":"changed"}\n\n']);
});

test('send writes one JSON line to everyone; dead, throwing and overfull subscribers are dropped', () => {
	const f = new Feed({ maxQueued: 100 }), ok = sub(), ended = sub({ writableEnded: true }), bad = sub({ boom: true }), full = sub({ writableLength: 101 });
	for (const s of [ok, ended, bad, full]) f.subscribe(s);
	f.send({ t: 'tools', account: 'a' });
	assert.deepEqual(ok.got, ['data: {"t":"tools","account":"a"}\n\n']);
	assert.equal(f.size, 1); assert.ok(full.destroyed, 'the overfull page is cut loose');
	assert.equal(f.subscribe(ok) instanceof Function, true); f.unsubscribe(ok); assert.equal(f.size, 0);
});

test('restart is one line at once', () => { const f = new Feed(), s = sub(); f.subscribe(s); f.restart(); assert.deepEqual(s.got, ['data: {"t":"restart"}\n\n']); });
