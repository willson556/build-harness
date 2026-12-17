// Characterisation of question cards and secret forms in ChatManager (openAsk, answerAsk, withdrawAsk, waitAsk, openAsks, openAskIds,
// latestAsk, declines, the hidden answer message, openSecret/saveSecret/cancelSecret and their meta, secret-file bookkeeping),
// with a fake store and view: `node --test app/test/asks-state.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const { ChatManager, ASK_ANSWER, askDoneEv, askDeclineText, askAnswerText } = await import('../lib/chat.mjs');

function setup() {
	const root = mkdtempSync(path.join(tmpdir(), 'asks-state-')); const data = path.join(root, 'data'), proj = path.join(root, 'proj');
	mkdirSync(data); mkdirSync(proj);
	const metas = {}; const mgr = Object.create(ChatManager.prototype);
	mgr.dataDir = data; mgr.views = new Map();
	mgr.store = { data: { sessions: metas }, session: (id) => metas[id], upsertSession: (id, p) => { metas[id] = { ...(metas[id] || {}), ...p }; }, saveSoon() {} };
	const pings = { n: 0 }; mgr.pingFeed = () => { pings.n++; };
	const told = []; mgr.tellClaude = async (v, text) => { told.push(text); };
	const evs = []; let pushed = 0;
	const v = { id: 's1', cwd: proj, live: { working: false }, queued: [], emit: (e) => evs.push(e), pushStatus() { pushed++; }, saveQueue() {} };
	return { mgr, v, metas, told, evs, pings, proj, data, pushed: () => pushed };
}
const Q = [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }];

test('openAsk: stored open in meta, listed, counted, newest is latest; finished cards are trimmed to 60, open ones never', () => {
	const { mgr, v, metas, pings } = setup();
	mgr.openAsk(v, 'a1', Q);
	assert.equal(metas.s1.asks.a1.state, 'open'); assert.deepEqual(metas.s1.asks.a1.questions, Q); assert.equal(pings.n, 1);
	assert.deepEqual(mgr.openAskIds('s1'), ['a1']); assert.equal(mgr.openAsks('s1'), 1); assert.equal(mgr.latestAsk('s1'), 'a1');
	mgr.openAsk(v, 'a2', Q); assert.equal(mgr.latestAsk('s1'), 'a2');
	for (let i = 0; i < 70; i++) { metas.s1.asks['d' + i] = { state: 'answered', at: i }; }
	mgr.openAsk(v, 'a3', Q);
	const keys = Object.keys(metas.s1.asks);
	assert.equal(keys.length, 60); assert.ok(keys.includes('a1') && keys.includes('a2') && keys.includes('a3')); assert.ok(!keys.includes('d0') && keys.includes('d69'));
	assert.equal(mgr.openAskIds('nobody').length, 0); assert.equal(mgr.latestAsk('nobody'), null);
});

test('answerAsk with no waiting Claude: state answered, resolved event, the answer as a hidden message; false when closed or unknown', async () => {
	const { mgr, v, metas, told, evs } = setup();
	mgr.openAsk(v, 'a1', Q);
	assert.equal(await mgr.answerAsk(v, 'zzz', {}), false);
	assert.equal(await mgr.answerAsk(v, 'a1', { answers: { 'Which?': 'B' }, notes: { 'Which?': ' because ' }, note: ' overall ' }), true);
	assert.equal(metas.s1.asks.a1.state, 'answered'); assert.deepEqual(metas.s1.asks.a1.notes, { 'Which?': 'because' }); assert.equal(metas.s1.asks.a1.note, 'overall');
	assert.deepEqual(evs.at(-1), { t: 'resolved', reqId: 'a1', answers: { 'Which?': 'B' }, notes: { 'Which?': 'because' }, note: 'overall' });
	assert.equal(told.length, 1); assert.match(told[0], ASK_ANSWER); assert.equal(told[0], askAnswerText('a1', Q, { 'Which?': 'B' }, { 'Which?': { notes: 'because' } }, 'overall'));
	assert.equal(await mgr.answerAsk(v, 'a1', {}), false, 'already closed');
	assert.equal(mgr.openAsks('s1'), 0);
});

test('dismiss closes silently; decline tells Claude; withdraw closes with a reason and ends a wait', async () => {
	const { mgr, v, metas, told, evs } = setup();
	mgr.openAsk(v, 'd', Q); mgr.openAsk(v, 'e', Q); mgr.openAsk(v, 'w', Q);
	await mgr.answerAsk(v, 'd', { dismiss: true });
	assert.equal(metas.s1.asks.d.state, 'dismissed'); assert.deepEqual(evs.at(-1), { t: 'resolved', reqId: 'd', ...askDoneEv(metas.s1.asks.d) }); assert.equal(told.length, 0);
	await mgr.answerAsk(v, 'e', { decline: true, note: 'no thanks' });
	assert.equal(metas.s1.asks.e.state, 'declined'); assert.equal(metas.s1.asks.e.note, 'no thanks'); assert.deepEqual(told, [askDeclineText('e', 'no thanks')]);
	const p = mgr.waitAsk(v, 'w', {});
	assert.equal(mgr.withdrawAsk(v, 'w', '  moot  '), true);
	assert.deepEqual(await p, { state: 'withdrawn' });
	assert.equal(metas.s1.asks.w.state, 'withdrawn'); assert.equal(metas.s1.asks.w.reason, 'moot');
	assert.equal(mgr.withdrawAsk(v, 'w'), false); assert.equal(mgr.withdrawAsk(v, 'nope'), false);
});

test('waitAsk: unknown, already settled, timer, abort, replaced wait', async () => {
	const { mgr, v } = setup();
	assert.deepEqual(await mgr.waitAsk(v, 'nope'), { state: 'unknown' });
	mgr.openAsk(v, 'a', Q);
	const t = await mgr.waitAsk(v, 'a', { ms: 20 }); assert.deepEqual(t, { state: 'open', timedOut: true });
	const ac = new AbortController(); const p = mgr.waitAsk(v, 'a', { signal: ac.signal }); ac.abort(); assert.deepEqual(await p, { state: 'stopped' });
	const p1 = mgr.waitAsk(v, 'a', {}); const p2 = mgr.waitAsk(v, 'a', {});
	assert.deepEqual(await p1, { state: 'stopped', replaced: true });
	await mgr.answerAsk(v, 'a', { dismiss: true }); assert.deepEqual(await p2, { state: 'dismissed' }, 'a wait of the live process gets the settled state');
	const done = await mgr.waitAsk(v, 'a', {}); assert.equal(done.state, 'dismissed'); assert.equal(done.questions, undefined);
});

test('secret forms: meta holds label/path/state, never the value; counted with the asks; cancel; save; the file is remembered', async () => {
	const { mgr, v, metas, told, evs, proj, data } = setup();
	process.env.SECRET_ROOTS = proj;
	const file = path.join(proj, 'keys', 'token');
	mgr.openSecret(v, 'sec1', { label: 'API key', path: file, note: 'n', multiline: false, replace: false });
	assert.equal(metas.s1.secrets.sec1.state, 'open'); assert.equal(mgr.openSecrets('s1'), 1); assert.equal(mgr.openAsks('s1'), 1);
	assert.deepEqual(mgr.openAskIds('s1'), [], 'secret forms are not question cards');
	assert.equal(evs.at(-1).t, 'secret'); assert.equal(evs.at(-1).reqId, 'sec1'); assert.equal(evs.at(-1).label, 'API key');
	await assert.rejects(mgr.saveSecret(v, 'nope', 'x'), { status: 410 });
	mgr.secretBusy = new Set(['sec1']);
	await assert.rejects(mgr.saveSecret(v, 'sec1', 'x'), { status: 409 });
	await assert.rejects(mgr.cancelSecret(v, 'sec1'), { status: 409 });
	mgr.secretBusy.clear();
	const VALUE = 'sk-char-VALUE-not-in-meta'; // secret-scan:fake
	const r = await mgr.saveSecret(v, 'sec1', VALUE);
	assert.deepEqual(r, { path: file, replaced: false });
	assert.equal(readFileSync(file, 'utf8').trim(), VALUE);
	assert.equal(metas.s1.secrets.sec1.state, 'saved'); assert.ok(!JSON.stringify(metas).includes(VALUE)); assert.ok(!JSON.stringify(evs).includes(VALUE)); assert.ok(!told.join().includes(VALUE));
	assert.equal(told.length, 1); assert.ok(told[0].includes(file));
	assert.equal(mgr.openSecrets('s1'), 0); assert.equal(mgr.secretBusy.size, 0);
	assert.ok(mgr.secretFileSet().has(file)); assert.deepEqual(mgr.store.data.secretFiles, [file]);
	assert.equal(await mgr.isSecretFile(file, proj), true); assert.equal(await mgr.isSecretFile(path.join(proj, 'other'), proj), false);
	// cancel
	mgr.openSecret(v, 'sec2', { label: 'x', path: path.join(proj, 'k2') });
	assert.equal(await mgr.cancelSecret(v, 'sec2'), true); assert.equal(metas.s1.secrets.sec2.state, 'cancelled'); assert.equal(told.length, 2);
	assert.equal(await mgr.cancelSecret(v, 'sec2'), false);
	// a waiting tool call gets the outcome instead of a message
	mgr.openSecret(v, 'sec3', { label: 'y', path: path.join(proj, 'k3') });
	const w = mgr.waitSecret('s1', 'sec3', 5000); await mgr.cancelSecret(v, 'sec3'); assert.deepEqual(await w, { state: 'cancelled' }); assert.equal(told.length, 2);
	assert.equal(await mgr.waitSecret('s1', 'sec4', 10), null, 'time limit');
	delete process.env.SECRET_ROOTS; void data;
});
