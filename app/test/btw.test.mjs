// /btw side questions (lib/btw.mjs): asked of the chat's running process with no turn, follow-ups carry history, an asleep chat is
// woken first (unless it has nothing on disk), errors become statuses the page can show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askBtw, cleanHistory, BTW_MAX, BTW_HISTORY } from '../lib/btw.mjs';
import { FakeQ } from './fake-query.mjs';

const fakeQ = () => new FakeQ({ prompt: (async function* () {})(), options: {} });
function setup({ live = true, working = false } = {}) {
	const q = fakeQ();
	const v = { id: '00000000-0000-4000-8000-00000000b7a1', cwd: '/tmp/btw-test-none', account: 'personal', live: live ? { q, working, lastActivity: 0 } : null, waking: null };
	const mgr = { store: { session: () => ({}) }, woke: 0, restartBlocks: () => false,
		ensureLive(view) { if (!view.live) { this.woke++; view.live = { q, working: false, lastActivity: 0 }; } return Promise.resolve(view.live); } };
	return { q, v, mgr };
}

test('a side question goes to askSideQuestion with the history, sends nothing into the chat, and counts as use', async () => {
	const { q, v, mgr } = setup();
	const r = await askBtw(mgr, v, { question: '  what did we decide?  ', history: [{ question: 'a', response: 'b' }] });
	assert.deepEqual(r, { answer: 'side: what did we decide?', synthetic: false });
	assert.deepEqual(q.calls, [['askSideQuestion', 'what did we decide?', [{ question: 'a', response: 'b' }]]]);
	assert.equal(q.sent.length, 0);
	assert.ok(v.live.lastActivity > 0);
});

test('mid-turn: answered without touching the turn (no interrupt, the working clock left alone)', async () => {
	const { q, v, mgr } = setup({ working: true });
	await askBtw(mgr, v, { question: 'status?' });
	assert.equal(q.interrupted, 0); assert.equal(v.live.lastActivity, 0); assert.equal(q.sent.length, 0);
});

test('empty and oversized questions are refused before anything starts', async () => {
	const { v, mgr } = setup({ live: false });
	await assert.rejects(askBtw(mgr, v, { question: '   ' }), (e) => e.status === 400);
	await assert.rejects(askBtw(mgr, v, { question: 'x'.repeat(BTW_MAX + 1) }), (e) => e.status === 413);
	assert.equal(mgr.woke, 0);
});

test('an asleep chat with nothing on disk is not woken; one already waking is', async () => {
	const { v, mgr } = setup({ live: false });
	await assert.rejects(askBtw(mgr, v, { question: 'hi' }), (e) => e.status === 409 && /Nothing has been said/.test(e.message));
	assert.equal(mgr.woke, 0);
	v.waking = Promise.resolve(); // a message is starting it anyway: share that wake
	const r = await askBtw(mgr, v, { question: 'hi' });
	assert.equal(r.answer, 'side: hi'); assert.equal(mgr.woke, 1);
});

test('a chat moving, or a deploy about to restart, is refused while asleep', async () => {
	const { v, mgr } = setup({ live: false });
	v.moving = true; await assert.rejects(askBtw(mgr, v, { question: 'hi' }), (e) => e.status === 409); v.moving = false;
	mgr.restartBlocks = () => true; await assert.rejects(askBtw(mgr, v, { question: 'hi' }), (e) => e.status === 409 && /restart/.test(e.message));
});

test('no answer, a busy CLI and other failures come back as statuses', async () => {
	const { q, v, mgr } = setup();
	q.btwAnswer = null; assert.deepEqual(await askBtw(mgr, v, { question: 'x' }), { answer: null, synthetic: false });
	q.btwAnswer = () => { throw new Error('side_question_busy: one at a time'); };
	await assert.rejects(askBtw(mgr, v, { question: 'x' }), (e) => e.status === 409);
	q.btwAnswer = () => { throw new Error('process exited'); };
	await assert.rejects(askBtw(mgr, v, { question: 'x' }), (e) => e.status === 502 && /process exited/.test(e.message));
});

test('the caller going away aborts the side question', async () => {
	const { q, v, mgr } = setup(); const ac = new AbortController(); let seen;
	q.btwAnswer = (_q, opts) => new Promise((_, rej) => { seen = opts.signal; opts.signal.addEventListener('abort', () => rej(new Error('cancelled'))); });
	const p = askBtw(mgr, v, { question: 'x', signal: ac.signal });
	await new Promise((r) => setImmediate(r)); ac.abort();
	await assert.rejects(p, (e) => e.status === 502); assert.equal(seen.aborted, true);
});

test('cleanHistory keeps string pairs only, the newest few, trimmed to size', () => {
	assert.deepEqual(cleanHistory('nope'), []);
	assert.deepEqual(cleanHistory([{ question: 'q', response: '' }, null, { question: 1, response: 'a' }, { question: 'q', response: 'a' }]), [{ question: 'q', response: 'a' }]);
	const many = Array.from({ length: BTW_HISTORY + 5 }, (_, i) => ({ question: `q${i}`, response: 'a' }));
	assert.equal(cleanHistory(many).length, BTW_HISTORY); assert.equal(cleanHistory(many)[0].question, 'q5');
	assert.equal(cleanHistory([{ question: 'x'.repeat(BTW_MAX + 50), response: 'a' }])[0].question.length, BTW_MAX);
});

test('a process that ends mid-question says so instead of a raw CLI error', async () => {
	const { q, v, mgr } = setup();
	q.btwAnswer = () => { v.live.ended = true; throw new Error('Query closed before response received'); };
	await assert.rejects(askBtw(mgr, v, { question: 'x' }), (e) => e.status === 409 && /went to sleep/.test(e.message));
});
