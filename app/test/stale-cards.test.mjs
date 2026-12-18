// Cards whose turn left the conversation (lib/stale-cards.mjs; Ben, 2026-12-18, task board: a card posted by a turn that was
// rewound or edited away stayed open, so the chat said "waiting for you" while Claude had no such card).
// 1) staleCards / withdrawStale / checkOnStart against a fake manager.
// 2) The reproduction: a real ChatManager over a real transcript file (no server, no Claude): an in-place rewind of the turn that
//    posted a card; a transcript where the turn was already edited away (a sibling message), loaded as after a restart; a card
//    whose posted result never reached the transcript; a card still in the chain and one from before a compaction stay open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ROOT = mkdtempSync(path.join(tmpdir(), 'stale-cards-'));
process.env.ACCOUNTS = `personal:${path.join(ROOT, 'claude')}`; // read when chat.mjs loads: the SDK finds transcripts under this folder
const { ChatManager } = await import('../lib/chat.mjs');
const { staleCards, withdrawStale, checkOnStart, chainResults, STALE_REASON, GONE_REASON, LOST_REASON } = await import('../lib/stale-cards.mjs');
const AK = await import('../lib/asks.mjs');
test.after(() => rmSync(ROOT, { recursive: true, force: true }));

const T0 = Date.parse('2026-12-18T04:00:00Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const Q = [{ question: 'Which instructions, and to whom?', options: [{ label: 'A' }, { label: 'B' }] }];

/* ----- 1. the rule, fake manager ----- */
function fake() {
	const metas = {}; const mgr = Object.create(ChatManager.prototype);
	mgr.views = new Map(); mgr.pingFeed = () => {};
	mgr.store = { data: { sessions: metas }, session: (id) => metas[id], upsertSession: (id, p) => { metas[id] = { ...(metas[id] || {}), ...p }; }, saveSoon() {} };
	const evs = []; const v = { id: 's1', cwd: '/x', account: 'personal', emit: (e) => evs.push(e), pushStatus() {} };
	return { mgr, v, metas, evs };
}
const result = (id, s) => ({ type: 'user', uuid: randomUUID(), timestamp: iso(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Question card posted.' }] } });
const said = (s) => ({ type: 'user', uuid: randomUUID(), timestamp: iso(s), message: { role: 'user', content: 'hi' } });

test('chainResults: the tool-use ids whose result is in the messages', () => {
	assert.deepEqual([...chainResults([said(0), result('a', 1), { message: { content: 'x' } }, null])], ['a']);
});

test('staleCards: open cards after the chain starts and not in it; compacted, closed, a subagent\'s and newer ones are left', () => {
	const { mgr, metas } = fake();
	metas.s1 = {
		asks: { kept: { state: 'open', at: T0 + 2000 }, gone: { state: 'open', at: T0 + 5000 }, old: { state: 'open', at: T0 - 9000 }, done: { state: 'answered', at: T0 + 6000 }, newer: { state: 'open', at: T0 + 99_000 } },
		secrets: { sgone: { state: 'open', at: T0 + 7000, label: 'k' }, sub: { state: 'open', at: T0 + 7000, agent: true }, skept: { state: 'open', at: T0 + 3000 } },
	};
	const chain = [said(0), result('kept', 2), result('skept', 3)];
	assert.deepEqual(staleCards(mgr, 's1', chain, { before: T0 + 50_000 }).map((c) => c.id + ':' + c.kind), ['gone:ask', 'sgone:secret']);
	assert.deepEqual(staleCards(mgr, 's1', []), [], 'no chain, no start time: nothing is judged');
	assert.deepEqual(staleCards(mgr, 's1', [], { since: T0 + 4000, before: T0 + 50_000 }).map((c) => c.id), ['gone', 'sgone'], 'everything after `since` when nothing is kept (a fresh start)');
	assert.deepEqual(staleCards(mgr, 'nobody', chain), []);
});

test('withdrawStale: withdrawn with the reason (as cancel_question), the card folds, a waiting call returns, the count drops', async () => {
	const { mgr, v, metas, evs } = fake();
	AK.openAsk(mgr, v, 'gone', Q); metas.s1.asks.gone.at = T0 + 5000;
	const wait = AK.waitAsk(mgr, v, 'gone', {});
	metas.s1.secrets = { f: { state: 'open', at: T0 + 6000, label: 'Key', path: '/tmp/k' } };
	const swait = AK.waitSecret(mgr, 's1', 'f', 60_000);
	assert.equal(mgr.openAsks('s1'), 2);
	assert.equal(withdrawStale(mgr, v, [said(0)]), 2);
	assert.equal(withdrawStale(mgr, v, [said(0)], { reason: STALE_REASON }), 0);
	assert.equal(metas.s1.asks.gone.state, 'withdrawn'); assert.equal(metas.s1.asks.gone.reason, GONE_REASON, 'the default reason'); assert.equal(metas.s1.asks.gone.by, 'build');
	assert.deepEqual(AK.askDoneEv(metas.s1.asks.gone), { cancelled: true, withdrawn: true, reason: GONE_REASON, by: 'build' }, 'the rebuilt card says build withdrew it');
	assert.equal(metas.s1.secrets.f.state, 'withdrawn'); assert.equal(AK.secretCard('f', metas.s1.secrets.f).by, 'build');
	assert.deepEqual(await wait, { state: 'withdrawn' }); assert.deepEqual(await swait, { state: 'withdrawn' });
	assert.ok(evs.some((e) => e.t === 'resolved' && e.reqId === 'gone' && e.withdrawn && e.reason === GONE_REASON));
	assert.ok(evs.some((e) => e.t === 'resolved' && e.reqId === 'f' && e.secret === 'withdrawn' && e.by === 'build'));
	assert.equal(mgr.openAsks('s1'), 0);
	assert.equal(withdrawStale(mgr, v, [said(0)]), 0, 'twice: nothing more');
});

test('withdrawStale leaves a form that is being saved', () => {
	const { mgr, v, metas } = fake();
	metas.s1 = { secrets: { f: { state: 'open', at: T0 + 6000 } } }; mgr.secretBusy = new Set(['f']);
	assert.equal(withdrawStale(mgr, v, [said(0)]), 0); assert.equal(metas.s1.secrets.f.state, 'open');
});

test('checkOnStart: reads only with cards open, cuts at the rewind point, judges only cards opened before the read', async () => {
	const { mgr, v, metas } = fake();
	let reads = 0; const read = async () => { reads++; return chain; };
	const chain = [said(0), result('kept', 2)];
	assert.equal(await checkOnStart(mgr, v, { read }), 0); assert.equal(reads, 0, 'no open card: no read');
	metas.s1 = { asks: { kept: { state: 'open', at: T0 + 2000 }, lost: { state: 'open', at: T0 + 5000 } } };
	const slow = async () => { reads++; metas.s1.asks.fresh = { state: 'open', at: Date.now() + 1 }; return chain; }; // a new process posts a card meanwhile
	assert.equal(await checkOnStart(mgr, v, { read: slow }), 1);
	assert.equal(metas.s1.asks.lost.state, 'withdrawn'); assert.equal(metas.s1.asks.lost.reason, LOST_REASON);
	assert.equal(metas.s1.asks.kept.state, 'open'); assert.equal(metas.s1.asks.fresh.state, 'open');
	metas.s1.asks.k2 = { state: 'open', at: T0 + 2500 };
	assert.equal(await checkOnStart(mgr, v, { read, resumeAt: 'not-there' }), 0, 'a rewind point not in the chain: nothing judged');
	assert.equal(await checkOnStart(mgr, v, { read: async () => { throw new Error('gone'); } }), 0);
	assert.equal(metas.s1.asks.k2.state, 'open');
});

/* ----- 2. the reproduction: a real ChatManager over a real transcript ----- */
function chat() {
	const cwd = mkdtempSync(path.join(ROOT, 'proj-'));
	const id = randomUUID();
	const sessions = {};
	const store = { data: { sessions, unpinnedAt: 1 }, session: (x) => sessions[x] || null, upsertSession(x, p) { sessions[x] = { ...(sessions[x] || {}), ...p }; }, saveSoon() {}, flush() {} };
	const dataDir = path.join(ROOT, 'data-' + id.slice(0, 8)); mkdirSync(dataDir, { recursive: true });
	const mgr = new ChatManager({ store, dataDir });
	store.upsertSession(id, { cwd, account: 'personal', origin: 'build' });
	const dir = path.join(ROOT, 'claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); mkdirSync(dir, { recursive: true });
	const file = path.join(dir, `${id}.jsonl`);
	let last = null; const lines = [];
	const add = (o, parent = last) => { const uuid = randomUUID(); lines.push({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: id, version: '2.1.350', type: o.type, uuid, timestamp: iso(o.s), message: o.message }); last = uuid; return uuid; };
	const user = (text, s, parent) => add({ type: 'user', s, message: { role: 'user', content: text } }, parent);
	const reply = (text, s) => add({ type: 'assistant', s, message: { id: 'msg_' + randomUUID().slice(0, 8), type: 'message', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text }], stop_reason: 'end_turn' } });
	const card = (toolId, s, { posted = true } = {}) => {
		add({ type: 'assistant', s, message: { id: 'msg_' + randomUUID().slice(0, 8), type: 'message', role: 'assistant', model: 'claude-x', content: [{ type: 'tool_use', id: toolId, name: 'AskUserQuestion', input: { questions: Q } }], stop_reason: 'tool_use' } });
		if (posted) add({ type: 'user', s, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, is_error: true, content: `Question card posted. Card id: ${toolId}.` }] } });
		store.upsertSession(id, { asks: { ...(sessions[id].asks || {}), [toolId]: { state: 'open', questions: Q, at: T0 + s * 1000 + 5 } } });
	};
	const write = () => writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
	return { mgr, id, sessions, user, reply, card, write, last: () => last, asks: () => sessions[id].asks };
}

test('reproduction: rewinding in place the turn that posted a card withdraws it; a card from an earlier turn stays open', async () => {
	const c = chat();
	c.user('first', 0); c.card('toolu_keep', 1); const keep = c.reply('asked you something', 2);
	const u2 = c.user('send the instructions to claude', 10); c.card('toolu_drop', 11); c.reply('I put the readings on a card.', 12);
	c.write();
	const v = await c.mgr.view(c.id);
	assert.equal(c.mgr.openAsks(c.id), 2, 'before: both open');
	const r = await c.mgr.rewind(v, { userUuid: u2 });
	assert.equal(r.fresh, false);
	assert.equal(c.asks().toolu_drop.state, 'withdrawn'); assert.equal(c.asks().toolu_drop.reason, STALE_REASON);
	assert.equal(c.asks().toolu_keep.state, 'open');
	assert.equal(c.mgr.openAsks(c.id), 1); assert.deepEqual(c.mgr.openAskIds(c.id), ['toolu_keep']);
	assert.equal(c.sessions[c.id].resumeAt, keep);
	// loaded again (a restart before the next message): the rewind point holds, nothing else changes
	c.mgr.views.delete(c.id);
	const v2 = await c.mgr.view(c.id);
	assert.equal(c.mgr.openAsks(c.id), 1);
	assert.ok(v2.events.some((e) => e.t === 'question' && e.reqId === 'toolu_keep'));
	assert.ok(!v2.events.some((e) => e.t === 'question' && e.reqId === 'toolu_drop'));
});

test('reproduction: rewinding to the first message withdraws every card', async () => {
	const c = chat();
	const u1 = c.user('first', 0); c.card('toolu_a', 1); c.reply('ok', 2); c.write();
	const v = await c.mgr.view(c.id);
	const r = await c.mgr.rewind(v, { userUuid: u1 });
	assert.equal(r.fresh, true);
	assert.equal(c.asks().toolu_a.state, 'withdrawn'); assert.equal(c.mgr.openAsks(c.id), 0);
});

test('reproduction (the 12-18 chat): the turn was edited away on disk (a sibling message); loading after a restart withdraws its card', async () => {
	const c = chat();
	c.user('first', 0); c.card('toolu_keep', 1); const a1 = c.reply('done', 2);
	c.user('send the instructions to claude', 10); c.card('toolu_drop', 11); c.reply('I put the readings on a card.', 12);
	c.user('send the instructions to sean', 70, a1); c.reply('Sent.', 71); // the edited message: same parent as the one it replaced
	c.write();
	const v = await c.mgr.view(c.id);
	assert.equal(c.asks().toolu_drop.state, 'withdrawn'); assert.equal(c.asks().toolu_keep.state, 'open');
	assert.ok(v.events.some((e) => e.t === 'resolved' && e.reqId === 'toolu_drop' && e.withdrawn));
	assert.ok(v.events.some((e) => e.t === 'user' && /sean/.test(e.text || '')));
});

test('reproduction: a card whose posted result never reached the transcript (the process died first) is withdrawn on load', async () => {
	const c = chat();
	c.user('first', 0); c.card('toolu_lost', 1, { posted: false }); c.write();
	await c.mgr.view(c.id);
	assert.equal(c.asks().toolu_lost.state, 'withdrawn'); assert.equal(c.mgr.openAsks(c.id), 0);
});

test('a card opened before the chain starts stays open (compacted away: the summary carries it)', async () => {
	const c = chat();
	c.user('first', 0); c.card('toolu_old', 1, { posted: false }); c.reply('ok', 2); c.write();
	c.sessions[c.id].asks.toolu_old.at = T0 - 60_000; // as when the chain begins at a compaction summary written after the card
	await c.mgr.view(c.id);
	assert.equal(c.asks().toolu_old.state, 'open');
});

test('build\'s fallback form ids (secret-…) and Windows host mode are never judged', () => {
	const { mgr, metas } = fake();
	metas.s1 = { secrets: { 'secret-ab12cd34': { state: 'open', at: T0 + 5000 } }, asks: { gone: { state: 'open', at: T0 + 5000 } } };
	assert.deepEqual(staleCards(mgr, 's1', [said(0)]).map((c) => c.id), ['gone']);
	const was = process.env.CLAUDE_RUNNER; process.env.CLAUDE_RUNNER = 'tcp://127.0.0.1:1';
	try { assert.deepEqual(staleCards(mgr, 's1', [said(0)]), [], 'host mode: the transcript may be a lagging mirror'); }
	finally { if (was === undefined) delete process.env.CLAUDE_RUNNER; else process.env.CLAUDE_RUNNER = was; }
});

test('checkOnStart does not read the transcript again for cards a check already found in the chain', async () => {
	const { mgr, v, metas } = fake();
	metas.s1 = { asks: { kept: { state: 'open', at: T0 + 2000 } } };
	const chain = [said(0), result('kept', 2)]; let reads = 0; const read = async () => { reads++; return chain; };
	assert.equal(withdrawStale(mgr, v, chain, { before: Date.now() }), 0); assert.deepEqual([...v.cardsOk], ['kept']);
	assert.equal(await checkOnStart(mgr, v, { read }), 0); assert.equal(reads, 0, 'verified at load: no second read');
	metas.s1.asks.lost = { state: 'open', at: T0 + 5000 }; // a new card the last check did not see
	assert.equal(await checkOnStart(mgr, v, { read }), 1); assert.equal(reads, 1);
	assert.equal(metas.s1.asks.lost.state, 'withdrawn'); assert.equal(await checkOnStart(mgr, v, { read }), 0); assert.equal(reads, 1);
});
