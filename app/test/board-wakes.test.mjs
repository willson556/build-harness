// A dispatched chat that set a wake hook (lib/wakes.mjs) and ended its turn stays in Doing, with no "ready for review" push, until
// the hook is gone; then its last turn decides as usual: `node --test app/test/board-wakes.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
process.env.BOARD_NOTIFY = '0';
const { Board } = await import('../lib/board.mjs');

const D = mkdtempSync(path.join(os.tmpdir(), 'board-wakes-'));
const metas = {}, waiting = {}, asks = {};
const chat = { views: new Map(), working: () => 0, openAsks: (id) => asks[id] || 0, wakes: { count: (id) => waiting[id] || 0, forChat: (id) => Array.from({ length: waiting[id] || 0 }, (_, i) => ({ id: 'w' + i, label: 'after the next restart' })) }, store: { upsertSession() {}, session: (id) => metas[id] || {} }, view: async () => null, create: async ({ cwd }) => ({ id: 'w1', cwd }), message: async () => {} };
const board = new Board({ chat, dataDir: D, projects: () => [{ name: 'Home', path: '/w/Home' }] });
await board.load();
test.after(async () => { await new Promise((r) => setTimeout(r, 300)); await board.writing; rmSync(D, { recursive: true, force: true }); });

test('a finished turn with a waiting wake hook keeps the card in Doing and sends no push; without it the card moves on', async () => {
	const pushed = []; board.notify = (c) => pushed.push(c.id);
	const c = { id: 'cw', title: 't', col: 'inbox', proposal: { target: 'new', account: 'personal', brief: 'deploy it' } };
	board.data.cards.push(c); await board.dispatch(c);
	assert.equal(c.col, 'doing');
	waiting[c.session] = 1; metas[c.session] = { lastResultAt: Date.now() + 5, preview: 'Deploy scheduled; I will check after the restart.' };
	board.sync();
	assert.equal(c.col, 'doing'); assert.deepEqual(pushed, []);
	waiting[c.session] = 0; // the hook fired or was cancelled, and the turn it started ended with the closing line
	metas[c.session] = { lastResultAt: Date.now() + 10, preview: 'Merged: b into master' };
	board.sync();
	assert.equal(c.col, 'done'); assert.deepEqual(pushed, [c.id]);
});

test('a card with no wake hook and no status line still goes to Review', async () => {
	const c = { id: 'cw2', title: 't2', col: 'inbox', proposal: { target: 'new', account: 'personal', brief: 'x' } };
	board.data.cards.push(c); await board.dispatch(c);
	metas[c.session] = { lastResultAt: Date.now() + 5, preview: 'Done, the deploy is running.' };
	board.sync();
	assert.equal(c.col, 'review');
});

test('an open question card with a waiting wake hook: Needs you and the ask push, the hook does not hide it', async () => {
	const asked = []; board.notifyAsk = (c) => asked.push(c.id);
	const c = { id: 'cw3', title: 't3', col: 'inbox', proposal: { target: 'new', account: 'personal', brief: 'x' } };
	board.data.cards.push(c); await board.dispatch(c);
	waiting[c.session] = 1; asks[c.session] = 1;
	metas[c.session] = { lastResultAt: Date.now() + 5, preview: 'Which one?', asks: { a: { state: 'open', at: Date.now() + 4, questions: [{ question: 'Which?' }] } } };
	board.sync();
	assert.equal(c.col, 'need'); assert.deepEqual(asked, [c.id]);
});

test('Board.out() carries the chat\'s waiting wakes (count and first label), none when nothing waits', async () => {
	const c = { id: 'cw4', title: 't4', col: 'inbox', proposal: { target: 'new', account: 'personal', brief: 'x' } };
	board.data.cards.push(c); await board.dispatch(c);
	waiting[c.session] = 2;
	assert.deepEqual(board.out(c).chat.wakes, { n: 2, label: 'after the next restart' });
	waiting[c.session] = 0;
	assert.equal(board.out(c).chat.wakes, null);
});
