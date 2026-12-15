// the sidebar's calm order (public/js/calm-order.js): a chat moves up only on a fresh burst or when it needs Ben, held while he is busy with the list
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calmStep, CALM } from '../public/js/calm-order.js';
const M = 60_000, T = 1_000_000_000;
const rank = (st, id) => st.get(id).k;
test('first sight takes the real time', () => {
	const st = new Map(); calmStep(st, [{ id: 'a', last: T }]);
	assert.equal(rank(st, 'a'), T);
});
test('a fresh burst moves a chat at once; streaming after it does not', () => {
	const st = new Map(); calmStep(st, [{ id: 'a', last: T }]);
	assert.equal(calmStep(st, [{ id: 'a', last: T + 5 * M }]), true); assert.equal(rank(st, 'a'), T + 5 * M);
	for (let i = 1; i <= 20; i++) assert.equal(calmStep(st, [{ id: 'a', last: T + 5 * M + i * 10_000 }]), false); // every 10 s for 200 s
	assert.equal(rank(st, 'a'), T + 5 * M);
	calmStep(st, [{ id: 'a', last: T + 5 * M + 200_000 + CALM.SETTLE_MS }]); // a quiet minute, then more
	assert.equal(rank(st, 'a'), T + 5 * M + 200_000 + CALM.SETTLE_MS);
});
test('a chat that needs Ben rises at once, whatever the gap', () => {
	const st = new Map(), urgent = (s) => s.unread;
	calmStep(st, [{ id: 'a', last: T }]); calmStep(st, [{ id: 'a', last: T + 5 * M }]); // burst start
	calmStep(st, [{ id: 'a', last: T + 5 * M + 3000 }], { urgent }); assert.equal(rank(st, 'a'), T + 5 * M);
	calmStep(st, [{ id: 'a', last: T + 5 * M + 6000, unread: true }], { urgent }); assert.equal(rank(st, 'a'), T + 5 * M + 6000);
});
test('held: the move waits, then happens', () => {
	const st = new Map(); calmStep(st, [{ id: 'a', last: T }]);
	calmStep(st, [{ id: 'a', last: T + 5 * M }], { held: true }); assert.equal(rank(st, 'a'), T); assert.equal(st.waiting, true);
	calmStep(st, [{ id: 'a', last: T + 5 * M + 2000 }], { held: true }); assert.equal(rank(st, 'a'), T); // streaming on does not cancel the owed move
	calmStep(st, [{ id: 'a', last: T + 5 * M + 2000 }]); assert.equal(rank(st, 'a'), T + 5 * M + 2000); assert.equal(st.waiting, false);
});
test('the open chat holds its routine moves, not urgent ones', () => {
	const st = new Map(); calmStep(st, [{ id: 'a', last: T }]);
	calmStep(st, [{ id: 'a', last: T + 5 * M }], { current: 'a' }); assert.equal(rank(st, 'a'), T);
	calmStep(st, [{ id: 'a', last: T + 5 * M, asks: 1 }], { current: 'a', urgent: (s) => s.asks }); assert.equal(rank(st, 'a'), T + 5 * M);
	const st2 = new Map(); calmStep(st2, [{ id: 'b', last: T }]); calmStep(st2, [{ id: 'b', last: T + 5 * M }], { current: 'b' });
	calmStep(st2, [{ id: 'b', last: T + 5 * M }], { current: 'c' }); assert.equal(rank(st2, 'b'), T + 5 * M); // left: it moves
});
test('sync (list off screen) takes every real time, streaming or not', () => {
	const st = new Map(); calmStep(st, [{ id: 'a', last: T }]); calmStep(st, [{ id: 'a', last: T + 5 * M }]);
	calmStep(st, [{ id: 'a', last: T + 5 * M + 1000 }], { sync: true, held: true }); assert.equal(rank(st, 'a'), T + 5 * M + 1000);
});
test('ISO times count too, and gone chats are dropped eventually', () => {
	const st = new Map(); calmStep(st, [{ id: 'a', last: new Date(T).toISOString() }]); assert.equal(rank(st, 'a'), T);
	const many = Array.from({ length: 400 }, (_, i) => ({ id: 'x' + i, last: T })); calmStep(st, many); calmStep(st, [{ id: 'a', last: T }]);
	assert.equal(st.size, 1);
});
