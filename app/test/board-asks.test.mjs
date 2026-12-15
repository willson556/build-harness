// A dispatched chat whose turn ended with a question card still open (lib/chat.mjs openAsk: cards that do not hold the chat,
// Ben 2026-11-19) waits in Needs you, not Review or Done; once answered it follows the chat again: `node --test app/test/board-asks.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
process.env.BOARD_NOTIFY = '0';
const { Board } = await import('../lib/board.mjs');

const D = mkdtempSync(path.join(os.tmpdir(), 'board-asks-'));
const metas = {}, asks = {};
const chat = { views: new Map(), working: () => 0, openAsks: (id) => asks[id] || 0, store: { upsertSession() {}, session: (id) => metas[id] || {} }, view: async () => null, create: async ({ cwd }) => ({ id: 's1', cwd }), message: async () => {} };
const board = new Board({ chat, dataDir: D, projects: () => [{ name: 'Home', path: '/w/Home' }] });
await board.load();
test.after(async () => { await new Promise((r) => setTimeout(r, 300)); await board.writing; rmSync(D, { recursive: true, force: true }); });

test('an open question card keeps the card in Needs you; the answer lets it finish', async () => {
	const c = { id: 'c1', title: 't', col: 'inbox', proposal: { target: 'new', account: 'personal', brief: 'do it' } };
	board.data.cards.push(c); await board.dispatch(c);
	assert.equal(c.col, 'doing');
	asks[c.session] = 1; metas[c.session] = { lastResultAt: Date.now() + 5, preview: 'Waiting for your answer on the card.' };
	board.sync();
	assert.equal(c.col, 'need'); assert.equal(c.ask?.type, 'chat');
	asks[c.session] = 0; metas[c.session] = { lastResultAt: Date.now() + 10, preview: 'Merged: b into master' };
	board.sync();
	assert.equal(c.col, 'done');
});

// architecture review 2026-11-25 (board-dispatch-1): the finished turn is judged first
test('a closing line newer than every open card finishes the card (Done, flagged); a non-closing line or a newer card keeps Needs you', async () => {
	const mk = async (id) => { const c = { id, title: 't', col: 'inbox', proposal: { target: 'new', account: 'personal', brief: 'do it' } }; board.data.cards.push(c); await board.dispatch(c); return c; };
	const c = await mk('c2'), now = Date.now();
	asks[c.session] = 1; metas[c.session] = { lastResultAt: now + 50, preview: 'Merged: b into master', asks: { q1: { state: 'open', at: now + 10, questions: [{ question: 'Which?' }] } } };
	board.sync();
	assert.equal(c.col, 'done'); assert.equal(c.openQuestion, true); assert.equal(c.ask, null);
	const d = await mk('c3');
	asks[d.session] = 1; metas[d.session] = { lastResultAt: now + 50, preview: 'Waiting on you', asks: { q1: { state: 'open', at: now + 10 } } };
	board.sync(); assert.equal(d.col, 'need');
	const e = await mk('c4');
	asks[e.session] = 1; metas[e.session] = { lastResultAt: now + 50, preview: 'Merged: b into master', asks: { q1: { state: 'open', at: now + 90 } } };
	board.sync(); assert.equal(e.col, 'need', 'a card posted after the result is still open');
});
