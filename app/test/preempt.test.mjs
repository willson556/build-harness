// ChatManager.message(…, {when: 'interrupt'}): a message from another chat preempts a busy chat (stops its turn and goes
// first) instead of waiting in the queue. A stand-in view and process; no server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';

function setup({ working = true, pending = 0 } = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'preempt-'));
	const store = { data: { sessions: {}, unpinnedAt: 1 }, session: () => ({}), upsertSession() {}, saveSoon() {} };
	const mgr = new ChatManager({ store, dataDir: dir });
	const sent = [], notes = [];
	const v = { id: 'aaaaaaaa-1111-4222-8333-444444444444', cwd: dir, queued: [], starting: false, saveQueue() {}, pushStatus() {}, emit(e) { if (e.t === 'note') notes.push(e.text); } };
	const live = { working, pending: new Map(Array.from({ length: pending }, (_, i) => [String(i), { kind: 'question' }])), interrupts: 0,
		// what the real CLI does: the turn ends with a result, and afterTurn() drains the queue
		q: { interrupt: async () => { live.interrupts++; live.working = false; mgr.drain(v); } } };
	v.live = live; mgr.views.set(v.id, v);
	mgr.deliver = async (_v, item) => { sent.push(item.text); if (live.working === false) live.working = true; };
	return { mgr, v, live, sent, notes, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('interrupt stops the running turn and goes first; what else waited stays queued, not held', async () => {
	const t = setup();
	await t.mgr.message(t.v, { text: 'older', when: 'after' });
	const r = await t.mgr.message(t.v, { text: 'urgent', when: 'interrupt' });
	assert.equal(t.live.interrupts, 1);
	assert.equal(r.preempted, true);
	assert.deepEqual(t.sent, ['urgent']);
	assert.deepEqual(t.v.queued.map((q) => [q.text, q.reason]), [['older', 'after']]);
	assert.ok(t.notes.some((n) => /another chat/.test(n)));
	t.done();
});

test('after still waits behind the turn; now still goes into it', async () => {
	const t = setup();
	const a = await t.mgr.message(t.v, { text: 'later', when: 'after' });
	assert.equal(a.queued, true); assert.equal(t.live.interrupts, 0); assert.deepEqual(t.sent, []);
	await t.mgr.message(t.v, { text: 'mid', when: 'now' });
	assert.deepEqual(t.sent, ['mid']); assert.equal(t.live.interrupts, 0);
	t.done();
});

test('a chat waiting for Ben (question card) is not interrupted: the message goes into its turn', async () => {
	const t = setup({ pending: 1 });
	const r = await t.mgr.message(t.v, { text: 'urgent', when: 'interrupt' });
	assert.equal(t.live.interrupts, 0);
	assert.equal(r.preempted, false); assert.equal(r.queued, false); assert.match(r.why, /answer from Ben/);
	assert.deepEqual(t.v.queued, []); assert.deepEqual(t.sent, ['urgent']);
	t.done();
});

test('while a deploy holds new turns, nothing is interrupted', async () => {
	const t = setup();
	t.mgr.restart = { until: Date.now() + 60_000 }; t.mgr.restartWas = true;
	const r = await t.mgr.message(t.v, { text: 'urgent', when: 'interrupt' });
	assert.equal(t.live.interrupts, 0); assert.equal(r.preempted, false); assert.match(r.why, /restart/);
	t.mgr.restart = null;
	t.done();
});

test('an idle chat just gets it', async () => {
	const t = setup({ working: false });
	const r = await t.mgr.message(t.v, { text: 'hello', when: 'interrupt' });
	assert.equal(t.live.interrupts, 0); assert.equal(r.queued, false); assert.deepEqual(t.sent, ['hello']);
	t.done();
});

test('a process still waking up: waits for its turn to begin, then interrupts it', async () => {
	const t = setup({ working: false });
	t.v.starting = true;
	setTimeout(() => { t.v.starting = false; t.live.working = true; }, 120);
	const r = await t.mgr.message(t.v, { text: 'urgent', when: 'interrupt' });
	assert.equal(t.live.interrupts, 1); assert.equal(r.preempted, true); assert.deepEqual(t.sent, ['urgent']);
	t.done();
});

test('the turn has just ended but the queue is not drained yet: it goes first, not behind', async () => {
	const t = setup({ working: false });
	t.v.queued.push({ id: 'o1', text: 'older', images: [], files: [], reason: 'after' });
	t.mgr.drain = (v) => { t.drained = v.queued.map((q) => q.text); }; // afterTurn() has not drained yet: see what it would pick
	const r = await t.mgr.message(t.v, { text: 'urgent', when: 'interrupt' });
	assert.equal(t.live.interrupts, 0); assert.equal(r.preempted, false);
	assert.deepEqual(t.drained, ['urgent', 'older']); assert.deepEqual(t.sent, []);
	t.done();
});

test('a wake slower than the wait: queued first, never a mid-turn word of the first message', async () => {
	const t = setup({ working: false });
	t.v.starting = true; t.live.working = false;
	t.mgr.drain = () => {}; t.mgr.preemptWaitMs = 200;
	const r = await t.mgr.message(t.v, { text: 'urgent', when: 'interrupt' });
	assert.equal(r.queued, true); assert.match(r.why, /starting/); assert.deepEqual(t.sent, []);
	assert.equal(t.v.queued[0].text, 'urgent');
	t.done();
});

test('jump the queue: the ⤒ on a waiting chip stops the turn and sends that one next, ahead of the others', async () => {
	const t = setup();
	await t.mgr.message(t.v, { text: 'first', when: 'after' });
	await t.mgr.message(t.v, { text: 'second', when: 'after' });
	const r = await t.mgr.jump(t.v, t.v.queued[1].id);
	assert.equal(t.live.interrupts, 1); assert.equal(r.preempted, true); assert.equal(r.sent, true);
	assert.deepEqual(t.sent, ['second']); assert.deepEqual(t.v.queued.map((q) => [q.text, q.reason]), [['first', 'after']]);
	assert.ok(t.notes.some((n) => /queued message goes first/.test(n)));
	t.done();
});

test('jump: refused over a question card or a deploy hold, unknown id is 404, idle chat just sends it', async () => {
	const t = setup({ pending: 1 });
	await t.mgr.message(t.v, { text: 'x', when: 'after' });
	await assert.rejects(t.mgr.jump(t.v, t.v.queued[0].id), (e) => e.status === 409);
	await assert.rejects(t.mgr.jump(t.v, 'nope'), (e) => e.status === 404);
	t.live.pending.clear(); t.mgr.restart = { until: Date.now() + 60_000 }; t.mgr.restartWas = true;
	await assert.rejects(t.mgr.jump(t.v, t.v.queued[0].id), (e) => e.status === 409 && /restart/.test(e.message));
	t.mgr.restart = null; t.mgr.restartWas = false;
	assert.equal(t.live.interrupts, 0);
	t.live.working = false;
	const r = await t.mgr.jump(t.v, t.v.queued[0].id);
	assert.equal(r.sent, true); assert.deepEqual(t.sent, ['x']); assert.equal(t.live.interrupts, 0);
	t.done();
});

test('a chat waiting inside send_message_with_reply is not cut by a message sent back to it', async () => {
	const t = setup();
	t.live.openTools = new Map([['toolu_1', 'mcp__buildctl__send_message_with_reply']]);
	const r = await t.mgr.message(t.v, { text: 'answer for you', when: 'interrupt' });
	assert.equal(t.live.interrupts, 0); assert.equal(r.preempted, false); assert.match(r.why, /reply from another chat/);
	t.live.openTools = new Map([['toolu_2', 'Bash']]);
	const r2 = await t.mgr.message(t.v, { text: 'urgent', when: 'interrupt' });
	assert.equal(t.live.interrupts, 1); assert.equal(r2.preempted, true);
	t.done();
});

// 2026-11-19 (Ben: "it shouldn't exactly interrupt. it should send it so that it sees it on next convenient running turn")
import { sendWhen } from '../tools/build-mcp.mjs';
test('the tools send now by default; interrupt only with cut: true; after as queue', () => {
	assert.deepEqual(sendWhen(undefined), { when: 'now' });
	assert.deepEqual(sendWhen('now'), { when: 'now' });
	assert.deepEqual(sendWhen('after'), { when: 'after', queue: true });
	assert.deepEqual(sendWhen('interrupt'), { when: 'interrupt', cut: true });
});

test('an interrupt that may not cut (question card, reply wait) goes into the running turn instead of waiting behind it', async () => {
	const t = setup({ pending: 1 });
	const r = await t.mgr.message(t.v, { text: 'urgent', when: 'interrupt' });
	assert.equal(t.live.interrupts, 0); assert.equal(r.preempted, false); assert.equal(r.queued, false);
	assert.match(r.why, /answer from Ben; it went into the running turn/);
	assert.deepEqual(t.sent, ['urgent']); assert.deepEqual(t.v.queued, []);
	t.done();
});
