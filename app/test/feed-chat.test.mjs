// Characterisation of ChatManager's feed (roadmap stage 2): pingFeed() debounces into one {"t":"changed"} line after 150 ms,
// restartPing() writes {"t":"restart"} at once, a subscriber that is ended or destroyed or throws is dropped, the others keep
// receiving. Stand-in subscribers; no server. (test/feed-wire.test.mjs covers the same over HTTP.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';

const mk = () => { const dir = mkdtempSync(path.join(tmpdir(), 'feed-chat-')); const store = { data: { sessions: {} }, session: () => null, upsertSession() {}, saveSoon() {} }; return { mgr: new ChatManager({ store, dataDir: dir }), done: () => rmSync(dir, { recursive: true, force: true }) }; };
const sub = () => { const s = { got: [], writableEnded: false, destroyed: false, write(d) { if (s.boom) throw new Error('boom'); s.got.push(d); return true; } }; return s; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const subsOf = (mgr) => mgr.feedSubs;

test('pingFeed: many calls inside the window make one changed line, after about 150 ms', async () => {
	const { mgr, done } = mk(); const a = sub(), b = sub(); subsOf(mgr).add(a); subsOf(mgr).add(b);
	mgr.pingFeed(); mgr.pingFeed(); mgr.pingFeed();
	assert.equal(a.got.length, 0, 'not at once'); await sleep(60); assert.equal(a.got.length, 0, 'not after 60 ms');
	await sleep(200); assert.deepEqual(a.got, ['data: {"t":"changed"}\n\n']); assert.deepEqual(b.got, a.got);
	mgr.pingFeed(); await sleep(250); assert.equal(a.got.length, 2, 'a later ping starts a new window');
	done();
});

test('restartPing writes at once; dead and throwing subscribers are dropped, the rest stay', async () => {
	const { mgr, done } = mk(); const ok = sub(), ended = sub(), gone = sub(), bad = sub();
	ended.writableEnded = true; gone.destroyed = true; bad.boom = true;
	for (const s of [ok, ended, gone, bad]) subsOf(mgr).add(s);
	mgr.restartPing();
	assert.deepEqual(ok.got, ['data: {"t":"restart"}\n\n']); assert.equal(ended.got.length + gone.got.length, 0);
	assert.deepEqual([...subsOf(mgr)], [ok], 'the three dead ones are gone');
	bad.boom = false; mgr.pingFeed(); await sleep(250); assert.equal(ok.got.length, 2);
	done();
});
