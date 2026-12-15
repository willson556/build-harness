// Branches (Ben, 2026-11-19): a rewind opens a branch chat; branches() names the messages where chats split and who shares each.
// No server, no Claude: the method is run against a fake manager.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatManager } from '../lib/chat.mjs';

const mk = (sessions) => ({ store: { data: { sessions }, session: (id) => sessions[id] }, userCount: ChatManager.prototype.userCount });
const view = (id, n) => ({ id, events: Array.from({ length: n }, (_, i) => ({ t: 'user', uuid: `${id}-u${i}` })).flatMap((e) => [e, { t: 'assistant' }]) });
const run = (m, v) => ChatManager.prototype.branches.call(m, v);

test('no branches: nothing to show', async () => {
	const r = await run(mk({ a: { title: 'A' } }), view('a', 3));
	assert.deepEqual(r.points, []);
});

test('parent and two branches at the same message: one point, three members, parent first', async () => {
	const s = { a: { title: 'A', family: 'a', createdAt: 1 }, b: { title: 'A (branch 2)', parentId: 'a', forkedAt: 2, family: 'a', createdAt: 5 }, c: { title: 'A (branch 3)', parentId: 'a', forkedAt: 2, family: 'a', createdAt: 9 } };
	const p = await run(mk(s), view('a', 4));
	assert.equal(p.points.length, 1);
	assert.equal(p.points[0].k, 2); assert.equal(p.points[0].uuid, 'a-u2');
	assert.deepEqual(p.points[0].members.map((x) => x.id), ['a', 'b', 'c']);
	// seen from a branch that has not sent its own message yet: same point, no message to hang the control on
	const q = await run(mk(s), view('b', 2));
	assert.equal(q.points[0].uuid, null); assert.deepEqual(q.points[0].members.map((x) => x.id), ['a', 'b', 'c']);
	// once it has sent one, it sits on that message
	const q2 = await run(mk(s), view('b', 3));
	assert.equal(q2.points[0].uuid, 'b-u2');
});

test('a branch that has branches of its own shows both points; unrelated chats are left out', async () => {
	const s = { a: { family: 'a' }, b: { parentId: 'a', forkedAt: 1, family: 'a', createdAt: 2 }, c: { parentId: 'b', forkedAt: 3, family: 'a', createdAt: 3 }, z: { title: 'other', family: 'z' } };
	const p = await run(mk(s), view('b', 4));
	assert.deepEqual(p.points.map((x) => [x.k, x.members.map((m) => m.id)]), [[1, ['a', 'b']], [3, ['b', 'c']]]);
	const a = await run(mk(s), view('a', 4));
	assert.deepEqual(a.points.map((x) => x.k), [1]);
});

test('userCount: ordinal among user messages, -1 for an unknown id', () => {
	const m = mk({}); const v = view('a', 3);
	assert.equal(m.userCount(v, 'a-u1'), 1); assert.equal(m.userCount(v, 'nope'), -1);
});
