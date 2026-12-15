// lib/concierge-notes.mjs: follow updates start a concierge turn like dispatch's status updates (2026-12-10)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConciergeNotes, followRow } from '../lib/concierge-notes.mjs';
import { updateNote } from '../lib/concierge.mjs';
import { Follows } from '../lib/follows.mjs';

const ME = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';

function rig({ live = true, talkingMs = Infinity } = {}) {
	let t = 1_000_000; const sent = [], views = [];
	const v = { id: ME, live: live ? {} : null, talk: talkingMs };
	const n = new ConciergeNotes({ concierge: () => ME, view: async (id, o) => { views.push(o); return o.wake || v.live ? v : { ...v, live: null }; }, send: async (_v, text) => { sent.push(text); }, note: updateNote,
		talking: (x) => x.talk, now: () => t, batchMs: 60_000 });
	return { n, v, sent, views, tick: (ms) => (t += ms), flush: async () => { clearTimeout(n.timer); n.timer = null; await n.flush(); clearTimeout(n.timer); n.timer = null; } };
}
const fin = (chat, extra = {}) => followRow({ kind: 'finished', chat, title: 'Timesheet', project: 'tools', text: 'finished. Done: filed the hours (sent them).' }, extra.answer || '', extra.at ?? 100);

test('a follow update becomes the same status note as a dispatch, and wakes an asleep concierge', async () => {
	const r = rig({ live: false });
	assert.ok(r.n.add(fin(B, { answer: 'Filed 38 hours for week 49.\n\nDone: filed the hours' }), 'follow'));
	await r.flush();
	assert.equal(r.sent.length, 1);
	assert.match(r.sent[0], /^\[Status update from build, not from Ben\./);
	assert.match(r.sent[0], /- "Timesheet" \(tools\): finished\. Done: filed the hours \(sent them\)\. Its final answer:\n {4}Filed 38 hours/);
	assert.match(r.sent[0], /Tell Ben what came of it in one or two plain spoken sentences/);
	assert.deepEqual(r.views, [{ wake: true }]);
});

test('board rows alone still need a live concierge (recent_updates covers the rest)', async () => {
	const r = rig({ live: false });
	r.n.add({ card: 'abcd1234', chat: B, title: 'X', state: 'finished, waiting for review', result: 'Done: x' }, 'board');
	await r.flush();
	assert.equal(r.sent.length, 0);
	assert.equal(r.n.rows.size, 0);
});

test('several updates are one note, one row per chat, the newest kept', async () => {
	const r = rig();
	r.n.add(followRow({ kind: 'asking', chat: B, title: 'One', text: 'is asking Ben something (a question card or an approval) and waits for their answer.' }), 'follow');
	r.n.add(fin(B), 'follow');
	r.n.add(followRow({ kind: 'failed', chat: C, title: 'Two', text: 'its turn failed: boom' }), 'follow');
	await r.flush();
	assert.equal(r.sent.length, 1);
	assert.equal((r.sent[0].match(/^- /gm) || []).length, 2);
	assert.match(r.sent[0], /"Timesheet" \(tools\): finished/);
	assert.match(r.sent[0], /"Two": its turn failed: boom/);
});

test('a dispatched card that is also followed is told once per turn (same batch: the board row; later batch: dropped)', async () => {
	const board = { card: 'abcd1234', chat: B, title: 'Timesheet', project: 'tools', state: 'finished, waiting for review', result: 'Done: filed', answer: 'Filed 38 hours.', at: 100 };
	const r = rig();
	r.n.add(fin(B), 'follow'); r.n.add(board, 'board');
	await r.flush();
	assert.equal(r.sent.length, 1); assert.match(r.sent[0], /finished, waiting for review\. Its final answer/);
	assert.doesNotMatch(r.sent[0], /"at"|source/);
	// the other order, across batches
	const r2 = rig();
	r2.n.add(board, 'board'); await r2.flush();
	assert.equal(r2.n.add(fin(B), 'follow'), false, 'the same finish');
	assert.equal(r2.n.add(fin(B, { at: 40_100 }), 'follow'), true, 'a follow-up turn that ended 40 s later is news');
	// a board row in the batch is not replaced by the follow row saying the same
	const r3 = rig();
	r3.n.add(board, 'board'); assert.equal(r3.n.add(fin(B), 'follow'), false);
	// the board reports a touched card again: the same turn is not told twice, by either source
	const r4 = rig();
	r4.n.add(board, 'board'); await r4.flush(); assert.equal(r4.n.add({ ...board, state: 'done' }, 'board'), false);
	// a question asked again in the same turn is news
	const ask = followRow({ kind: 'asking', chat: C, title: 'Q', text: 'is asking Ben something' }, '', 100);
	r4.n.add(ask, 'follow'); await r4.flush(); assert.equal(r4.n.add(ask, 'follow'), true);
	// the board read lastResultAt a moment before a failed turn's end was written: still the same turn
	const r5 = rig();
	r5.n.add({ ...board, at: 100 }, 'board'); await r5.flush(); assert.equal(r5.n.add(fin(B, { at: 2100 }), 'follow'), false);
});

test('nothing lost on the way: rows added during a flush, a failed send, a restart', async () => {
	// a row added while the concierge loads is kept for the next note, not cleared with the batch; no second flush meanwhile
	let release; const sent = [];
	const n = new ConciergeNotes({ concierge: () => ME, view: () => new Promise((r) => { release = () => r({ id: ME, live: {} }); }), send: async (_v, t) => { sent.push(t); }, note: updateNote, batchMs: 60_000 });
	n.add(fin(B), 'follow');
	const f1 = n.flush(); await new Promise((r) => setImmediate(r));
	n.add(followRow({ kind: 'failed', chat: C, title: 'Two', text: 'its turn failed: boom' }), 'follow');
	await n.flush(); // a second flush while the first waits: does nothing
	release(); await f1; clearTimeout(n.timer); n.timer = null;
	assert.equal(sent.length, 1); assert.doesNotMatch(sent[0], /boom/);
	assert.deepEqual([...n.rows.keys()], [C], 'the late row waits');
	const f2 = n.flush(); release(); await f2; clearTimeout(n.timer);
	assert.equal(sent.length, 2); assert.match(sent[1], /boom/);
	// a send that fails keeps its rows (and does not count them as told)
	let fail = true; const got = [];
	const m = new ConciergeNotes({ concierge: () => ME, view: async () => ({ id: ME, live: {} }), send: async (_v, t) => { if (fail) throw new Error('busy'); got.push(t); }, note: updateNote, batchMs: 60_000 });
	m.add(fin(B), 'follow');
	await assert.rejects(m.flush()); clearTimeout(m.timer); m.timer = null;
	assert.equal(m.rows.size, 1);
	fail = false; await m.flush(); clearTimeout(m.timer);
	assert.equal(got.length, 1); assert.equal(m.rows.size, 0);
	// follow rows wait in the file until sent; load() puts them back after a restart
	const dir = mkdtempSync(path.join(os.tmpdir(), 'cnotes-file-')), file = path.join(dir, 'n.json'), out = [];
	const a = new ConciergeNotes({ concierge: () => ME, view: async () => null, send: async () => {}, note: updateNote, file, batchMs: 60_000 });
	a.add(fin(B), 'follow'); a.add({ card: 'abcd1234', chat: C, title: 'X', state: 'done', at: 5 }, 'board'); await a.saving; clearTimeout(a.timer);
	const b2 = new ConciergeNotes({ concierge: () => ME, view: async () => ({ id: ME, live: null }), send: async (_v, t) => { out.push(t); }, note: updateNote, file, batchMs: 60_000 });
	await b2.load(); clearTimeout(b2.timer); b2.timer = null;
	assert.deepEqual([...b2.rows.keys()], [B], 'only the follow row was kept');
	await b2.flush(); await b2.saving; clearTimeout(b2.timer);
	assert.equal(out.length, 1);
	const b3 = new ConciergeNotes({ concierge: () => ME, view: async () => null, send: async () => {}, note: updateNote, file, batchMs: 60_000 });
	await b3.load(); clearTimeout(b3.timer); assert.equal(b3.rows.size, 0, 'sent rows leave the file');
	rmSync(dir, { recursive: true, force: true });
});

test('never about the concierge itself', async () => {
	const r = rig();
	assert.equal(r.n.add(fin(ME), 'follow'), false);
	assert.equal(r.n.add({ card: 'x', chat: ME, state: 'done' }, 'board'), false);
});

test('waits while Ben is talking to it by voice, at most holdMaxMs', async () => {
	const r = rig({ talkingMs: 1000 });
	r.n.add(fin(B), 'follow');
	await r.flush(); assert.equal(r.sent.length, 0, 'held while he speaks');
	r.tick(10_000); await r.flush(); assert.equal(r.sent.length, 0, 'still talking');
	r.v.talk = 20_000; r.tick(1000); await r.flush(); assert.equal(r.sent.length, 1, 'goes once he stopped');
	const r2 = rig({ talkingMs: 0 });
	r2.n.add(fin(B), 'follow'); await r2.flush(); r2.tick(31_000); await r2.flush();
	assert.equal(r2.sent.length, 1, 'never held for more than 30 s');
});

test('Follows: a wakeAll watcher gets every update as urgent, still capped', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'cnotes-'));
	const states = new Map(), got = []; let t = 1_000_000;
	const f = new Follows({ file: path.join(dir, 'f.json'), state: (id) => states.get(id) || null, card: () => null, deliver: async (w, items, o) => { got.push({ w, kinds: items.map((i) => i.kind), urgent: o.urgent }); }, now: () => t, batchMs: 0, wakeAll: (w) => w === ME });
	const st = (id, x) => states.set(id, { state: 'idle', asks: 0, busy: false, lastResultAt: 0, preview: '', failed: false, title: 'T', project: null, ...states.get(id), ...x });
	const flush = async () => { f.check(); for (const w of [...f.batches.keys()]) await f.flush(w); };
	st(B, {}); st(C, {});
	f.add({ watcher: ME, target: B, tool: 'send_message', on: true });
	f.add({ watcher: C, target: B, tool: 'send_message', on: true }); // an ordinary chat
	st(B, { lastResultAt: (t += 10), preview: 'All set.\nDone: it' }); await flush();
	assert.deepEqual(got.find((g) => g.w === ME), { w: ME, kinds: ['finished'], urgent: true });
	assert.deepEqual(got.find((g) => g.w === C), { w: C, kinds: ['finished'], urgent: false }, 'others keep the passive note');
	// the wake cap: two chats finishing over and over cannot keep the concierge busy
	got.length = 0;
	for (let i = 0; i < 8; i++) { f.add({ watcher: ME, target: B, tool: 'send_message', on: true }); st(B, { lastResultAt: (t += 10) }); await flush(); }
	const mine = got.filter((g) => g.w === ME);
	assert.equal(mine.filter((g) => g.urgent).length, 5); // 6 per 10 minutes, one used above
	assert.ok(mine.some((g) => !g.urgent));
	await f.saving; rmSync(dir, { recursive: true, force: true });
});
