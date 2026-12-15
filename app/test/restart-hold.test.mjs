// Characterisation of the restart hold in ChatManager (watchRestart, restartHeld, restartBlocks, restartGoing, setRestartHold,
// restartInfo, restartNow/halt, releaseRestart, resumeAfterRestart): `node --test app/test/restart-hold.test.mjs`. Stub views, a real data dir.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const { ChatManager } = await import('../lib/chat.mjs');

function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'restart-hold-'));
	const file = path.join(dir, 'restart-pending.json');
	const mgr = Object.create(ChatManager.prototype);
	const log = { pings: 0, slots: 0, feed: 0, viewed: [] };
	mgr.dataDir = dir; mgr.views = new Map(); mgr.pingFeed = () => { log.pings++; }; mgr.releaseSlots = () => { log.slots++; };
	mgr.feed = { restart: () => { log.feed++; } }; mgr.busy = () => [];
	mgr.store = { data: { sessions: {} } };
	mgr.view = async (id) => { log.viewed.push(id); };
	const view = (id, queued) => { const v = { id, queued, saved: 0, pushed: 0, saveQueue() { this.saved++; }, pushStatus() { this.pushed++; } }; mgr.views.set(id, v); return v; };
	const pend = (x = {}) => writeFileSync(file, JSON.stringify({ until: Date.now() + 60_000, since: 1, by: '/x/deploy/deploy.sh', from: '', ...x }));
	return { mgr, dir, file, log, view, pend };
}

test('restartHeld: off with no deploy, on while the file is fresh, on while halting; the on-to-off edge releases chips', () => {
	const { mgr, view, log } = setup();
	assert.equal(mgr.restartHeld(), false);
	mgr.restart = { until: Date.now() + 5000 };
	assert.equal(mgr.restartHeld(), true);
	const v = view('a', [{ id: '1', reason: 'restart' }, { id: '2', reason: 'held' }]);
	mgr.restart = { until: Date.now() - 1 };
	assert.equal(mgr.restartHeld(), false);
	assert.deepEqual(v.queued.map((q) => q.reason), ['after', 'held'], 'a restart chip is released, a held one is not');
	assert.equal(v.saved, 1); assert.equal(v.pushed, 1); assert.equal(log.slots, 1); assert.equal(log.pings, 1);
	mgr.restartHeld(); assert.equal(log.slots, 1, 'no second release without a new edge');
	mgr.halting = true; assert.equal(mgr.restartHeld(), true);
});

test('restartBlocks: by default every chat; with the hold off only the requesting chat or a deploy that is going', () => {
	const { mgr, pend } = setup();
	const a = { id: 'a' }, b = { id: 'b' };
	assert.equal(mgr.restartBlocks(a), false, 'no deploy');
	mgr.restart = { until: Date.now() + 60_000, from: 'a' };
	assert.equal(mgr.restartBlocks(a), true); assert.equal(mgr.restartBlocks(b), true); assert.equal(mgr.restartBlocks(), true);
	mgr.restartHold = false;
	assert.equal(mgr.restartBlocks(a), true, 'the requesting chat stays held'); assert.equal(mgr.restartBlocks(b), false); assert.equal(mgr.restartBlocks(), false);
	pend({ going: true }); assert.equal(mgr.restartBlocks(b), true, 'installing: held for all');
});

test('restartGoing: reads the file itself (going or now), halting counts', () => {
	const { mgr, pend } = setup();
	assert.equal(mgr.restartGoing(), false);
	pend(); assert.equal(mgr.restartGoing(), false);
	pend({ going: true }); assert.equal(mgr.restartGoing(), true);
	pend({ now: true }); assert.equal(mgr.restartGoing(), true);
	mgr.halting = true; assert.equal(mgr.restartGoing(), true);
});

test('setRestartHold(false) while a deploy waits releases the restart chips at once; not while it is going', () => {
	const { mgr, view, pend, log } = setup();
	const v = view('a', [{ id: '1', reason: 'restart' }]);
	pend(); mgr.restart = { until: Date.now() + 60_000 }; mgr.restartHeld();
	mgr.setRestartHold(false);
	assert.equal(mgr.restartHold, false); assert.equal(v.queued[0].reason, 'after'); assert.equal(log.slots, 1);
	const w = view('b', [{ id: '2', reason: 'restart' }]);
	pend({ going: true }); mgr.setRestartHold(true); mgr.setRestartHold(false);
	assert.equal(w.queued[0].reason, 'restart', 'installing: nothing is released');
});

test('restartInfo and restartPing', () => {
	const { mgr, log } = setup();
	assert.deepEqual(mgr.restartInfo(), { pending: false, going: false, now: false, since: null, by: null, from: null, hold: true, busy: [] });
	mgr.restart = { until: Date.now() + 5000, since: 7, by: '/a/b/deploy.sh', from: 'c1', going: true };
	assert.deepEqual(mgr.restartInfo(), { pending: true, going: true, now: false, since: 7, by: 'b', from: 'c1', hold: true, busy: [] });
	mgr.restartPing(); assert.equal(log.feed, 1);
});

test('watchRestart reads the file now and says so on the feed', () => {
	const { mgr, pend, log } = setup();
	pend({ since: 5 });
	mgr.watchRestart();
	assert.equal(mgr.restart.since, 5); assert.equal(mgr.restartWas, true); assert.equal(log.feed, 1);
});

test('restartNow: a waiting deploy is told "now"; going or halting answers going; none halts through run()', async () => {
	const { mgr, file, pend, log } = setup();
	pend();
	assert.deepEqual(await mgr.restartNow(async () => {}), { how: 'deploy' });
	assert.equal(JSON.parse(readFileSync(file, 'utf8')).now, true); assert.equal(mgr.restart.now, true); assert.equal(log.feed, 1);
	clearTimeout(mgr.nowTimer);
	pend({ going: true }); assert.deepEqual(await mgr.restartNow(async () => {}), { how: 'going' });
	// no deploy: halt
	const s = setup(); let ran = 0;
	assert.deepEqual(await s.mgr.restartNow(async () => { ran++; }), { how: 'restart' });
	assert.equal(ran, 1); assert.equal(s.mgr.halting, true); assert.equal(s.mgr.restartHeld(), true);
	clearTimeout(s.mgr.haltTimer);
	assert.deepEqual(await s.mgr.restartNow(async () => { ran++; }), { how: 'going' }); assert.equal(ran, 1);
	// run() failing undoes the halt
	const f = setup();
	await assert.rejects(f.mgr.restartNow(async () => { throw new Error('boom'); }), /boom/);
	assert.equal(f.mgr.halting, false);
	// an expired file is dropped, then halt
	const g = setup(); g.pend({ until: Date.now() - 1000 });
	assert.deepEqual(await g.mgr.restartNow(async () => {}), { how: 'restart' }); assert.equal(existsSync(g.file), false); clearTimeout(g.mgr.haltTimer);
});

test('resumeAfterRestart loads chats with restart chips (or system wake-ups), and sends them at once when the hold is off', async () => {
	const { mgr, log, view } = setup();
	mgr.store.data.sessions = { a: { queued: [{ reason: 'restart' }] }, b: { queued: [{ reason: 'after', system: true }] }, c: { queued: [{ reason: 'after' }] }, d: {} };
	const v = view('a', [{ id: '1', reason: 'restart' }]);
	await mgr.resumeAfterRestart();
	assert.deepEqual(log.viewed, ['a', 'b']); assert.equal(mgr.restartWas, false, 'with no deploy the pretend-on state is released at once');
	assert.equal(v.queued[0].reason, 'after', 'no deploy waits any more: released');
	// a deploy waiting with the hold on keeps them
	const s = setup(); s.mgr.restart = { until: Date.now() + 60_000 }; const w = s.view('a', [{ id: '1', reason: 'restart' }]);
	await s.mgr.resumeAfterRestart(); assert.equal(w.queued[0].reason, 'restart');
	// hold off, deploy waiting, not going: released
	s.mgr.restartHold = false; s.mgr.restartWas = false; await s.mgr.resumeAfterRestart(); assert.equal(w.queued[0].reason, 'after');
});

test('busy: a meeting being recorded is busy (a panel with a source on, or a line in the last 3 minutes); a silent meeting with no source is not', async () => {
	const { meetingsBusy, MEETING_QUIET_MS } = await import('../lib/restart-hold.mjs');
	const { Mics } = await import('../lib/mics.mjs');
	const now = 10_000_000, mics = new Mics({ now: () => now });
	const mgr = { views: new Map(), store: { session: (id) => ({ host: { title: 'Site walk' } })[id] }, mics,
		meeting: { m: new Map([['host', { heardAt: 0 }], ['chatty', { heardAt: now - 60_000 }], ['quiet', { heardAt: now - MEETING_QUIET_MS - 1 }], ['working', { heardAt: now }]]) } };
	mics.report('host', { kind: 'meeting', client: 'c1', ua: 'Mozilla Chrome/1 Macintosh', mic: true, call: false }); // a parked live meeting, nobody speaking yet
	const out = meetingsBusy(mgr, [{ id: 'working', title: 'A chat', why: 'working' }], now);
	assert.deepEqual(out.map((b) => b.id), ['working', 'host', 'chatty'], 'the chat already listed is not listed twice; the silent one with no source is left out');
	assert.deepEqual(out[1], { id: 'host', title: 'Site walk', why: 'a meeting is being recorded' });
	assert.equal(out[2].title, 'Meeting');
	mics.report('host', { kind: 'meeting', client: 'c1', mic: false, call: false }); // the source goes off
	assert.deepEqual(meetingsBusy(mgr, [], now).map((b) => b.id), ['chatty', 'working']);
	assert.deepEqual(meetingsBusy({ views: new Map() }, [], now), [], 'no meeting module: nothing added');
});
