// lib/fresh-start.mjs: a resume whose transcript the process cannot find becomes one fresh session under the same chat id
process.env.CHAT_SCOPE = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager, Live } from '../lib/chat.mjs';
import { noConversation, wantsFresh, restartFresh, authFailure, AUTH_NOTE, FRESH_NOTE } from '../lib/fresh-start.mjs';
import { fakeQuery } from './fake-query.mjs';
import { setAuthProbe } from '../lib/host-chat.mjs';
setAuthProbe(async () => false);

process.env.CLAUDE_RUNNER = 'tcp://127.0.0.1:1'; // the Windows runner is on (restored below): the fresh start is for it alone
const ID = '95aabbd0-8bef-4567-999e-5645a3724914';
const MSG = `No conversation found with session ID: ${ID}`;
const settle = async (until, ms = 2000) => { const t = Date.now(); while (!until()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };

test('noConversation: the CLI text, as an error, a string or a result', () => {
	assert.ok(noConversation(new Error(`Claude Code returned an error result: ${MSG}`)));
	assert.ok(noConversation(MSG)); assert.ok(noConversation({ result: MSG }));
	assert.ok(!noConversation('Claude Code process exited with code 1')); assert.ok(!noConversation(null));
});

test('wantsFresh: only a resumed, still-running, not yet started-up process of the chat; stderr alone plus an exit counts too', () => {
	const mk = (o = {}) => { const view = {}, live = { resumed: true, ended: false, view, ...o }; view.live = live; return live; };
	assert.ok(wantsFresh(mk(), MSG));
	assert.ok(!wantsFresh(mk({ resumed: false }), MSG), 'a fresh start never restarts again');
	assert.ok(!wantsFresh(mk({ ended: true }), MSG));
	assert.ok(!wantsFresh(mk({ inited: true }), MSG), 'after system:init the transcript was found');
	const stale = mk(); stale.view.live = {}; assert.ok(!wantsFresh(stale, MSG), 'a stale process of the chat');
	assert.ok(!wantsFresh(mk(), 'rate limited'));
	assert.ok(!wantsFresh(mk(), 'Claude Code process exited with code 1'));
	assert.ok(wantsFresh(mk({ noConv: true }), 'Claude Code process exited with code 1'));
	const was = process.env.CLAUDE_RUNNER; delete process.env.CLAUDE_RUNNER;
	assert.ok(!wantsFresh(mk(), MSG), 'no Windows runner (live service, sandboxed Docker): master behaviour');
	process.env.CLAUDE_RUNNER = '/run/sock'; assert.ok(!wantsFresh(mk(), MSG), 'Unix-socket runner');
	process.env.CLAUDE_RUNNER = was;
});

async function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'fresh-'));
	const sessions = {};
	const store = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id] || null, upsertSession(id, p) { sessions[id] = { ...(sessions[id] || {}), ...p }; }, saveSoon() {}, flush() {} };
	const fake = fakeQuery();
	const mgr = new ChatManager({ store, dataDir: dir, query: fake.query, startup: fake.startup });
	const v = await mgr.create({ cwd: dir });
	store.upsertSession(v.id, { title: 'Concierge', pinned: true, concierge: true });
	const events = []; v.taps.add((e) => events.push(e));
	v.live = new Live(v, { resume: true }); // as wake() does when the transcript is on disk: this one is not, on the host's side
	return { mgr, v, events, fake, store, done: () => { for (const q of fake.queries) { try { q.end(); } catch {} } if (v.live) { v.live.ended = true; v.live.wake?.(); } rmSync(dir, { recursive: true, force: true }); } };
}

for (const how of ['thrown', 'result']) {
	test(`resume fails with "No conversation found" (${how}): one fresh session, same id and meta, the message sent again, a note, no second user row`, async () => {
		const t = await setup();
		assert.equal(t.fake.queries[0].options.resume, t.v.id);
		await t.mgr.deliver(t.v, { id: 'q1', text: 'hello', images: [], files: [], reason: 'after' });
		assert.equal(t.events.filter((e) => e.t === 'user').length, 1);
		if (how === 'thrown') t.fake.queries[0].fail(new Error(`Claude Code returned an error result: ${MSG}`));
		else t.fake.queries[0].push({ type: 'result', subtype: 'error_during_execution', is_error: true, result: MSG, errors: [MSG] });
		await settle(() => t.fake.queries.length === 2 && t.fake.queries[1].sent.length === 1);
		const second = t.fake.queries[1];
		assert.equal(second.options.sessionId, t.v.id, 'the same build chat id, as a new session');
		assert.equal(second.options.resume, undefined);
		assert.equal(t.v.live.resumed, false);
		assert.deepEqual(second.sent[0].message.content, [{ type: 'text', text: 'hello' }]);
		assert.equal(second.sent[0].uuid, t.events.find((e) => e.t === 'user').uuid, 'same message uuid');
		assert.equal(t.events.filter((e) => e.t === 'user').length, 1, 'the chat shows the message once');
		assert.ok(t.events.some((e) => e.t === 'note' && e.text === FRESH_NOTE));
		assert.ok(!t.events.some((e) => e.t === 'error'));
		const meta = t.store.session(t.v.id); assert.equal(meta.title, 'Concierge'); assert.equal(meta.pinned, true); assert.equal(meta.concierge, true);
		assert.equal(t.mgr.views.size, 1);
		// no loop: the fresh process failing the same way is an ordinary error
		second.fail(new Error(MSG)); await t.v.live?.exited;
		await settle(() => t.events.some((e) => e.t === 'error'));
		assert.equal(t.fake.queries.length, 2);
		t.done();
	});
}

test('no Windows runner: the same failure stays an error, no second process', async () => {
	const was = process.env.CLAUDE_RUNNER; delete process.env.CLAUDE_RUNNER;
	const t = await setup();
	await t.mgr.deliver(t.v, { id: 'q1', text: 'hello', images: [], files: [], reason: 'after' });
	t.fake.queries[0].fail(new Error(MSG));
	await settle(() => t.events.some((e) => e.t === 'error'));
	assert.equal(t.fake.queries.length, 1); assert.ok(!t.events.some((e) => e.t === 'note' && e.text === FRESH_NOTE));
	t.done(); process.env.CLAUDE_RUNNER = was;
});

test('stderr line plus an exit 1 (the CLI said it on stderr, the SDK only reports the exit) starts fresh', async () => {
	const t = await setup();
	await t.mgr.deliver(t.v, { id: 'q1', text: 'hello', images: [], files: [], reason: 'after' });
	t.fake.queries[0].options.stderr(`${MSG}\n`);
	t.fake.queries[0].fail(new Error('Claude Code process exited with code 1'));
	await settle(() => t.fake.queries.length === 2 && t.fake.queries[1].sent.length === 1);
	assert.equal(t.fake.queries[1].options.sessionId, t.v.id);
	t.done();
});

test('restart edges: the old process is awaited, a mid-turn message keeps its delivery state, re-sent messages are tracked by the new process', async () => {
	const t = await setup();
	const old = t.v.live, closings = []; let c = null; Object.defineProperty(t.v, 'closing', { get: () => c, set: (x) => { closings.push(x); c = x; }, configurable: true });
	await t.mgr.deliver(t.v, { id: 'q1', text: 'first', images: [], files: [], reason: 'after' });
	await t.mgr.deliver(t.v, { id: 'q2', text: 'second', images: [], files: [], reason: 'after' }); // into the running turn
	const mid = t.events.filter((e) => e.t === 'user')[1]; assert.equal(mid.delivery, 'waiting');
	t.fake.queries[0].fail(new Error(MSG));
	await settle(() => t.fake.queries.length === 2 && t.fake.queries[1].sent.length === 2);
	assert.ok(closings.includes(old.exited), 'wake() waits for the old process');
	assert.equal(mid.delivery, 'waiting', 'not "lost"'); assert.ok(!t.events.some((e) => e.t === 'delivery' && e.state === 'lost'));
	const now = t.v.live; assert.equal(now.unsent.length, 2); assert.equal(now.unanswered.length, 2);
	assert.equal(now.inflight.get(mid.uuid), mid);
	assert.equal(t.v.freshNext, false);
	// the fresh process dies at birth too: the messages are given back as "Not sent", not lost
	t.fake.queries[1].fail(new Error('Session is running in the background (abc123)'));
	await settle(() => t.v.queued.length === 2);
	t.done();
});

test('a stale restart request never makes a later resume start fresh', async () => {
	const t = await setup();
	const live = t.v.live; t.v.live = null; // the chat went to sleep before the failure arrived
	assert.equal(restartFresh === undefined, false);
	const { wantsFresh: w } = await import('../lib/fresh-start.mjs');
	assert.equal(w(live, MSG), false); assert.ok(!t.v.freshNext);
	t.v.live = live; t.done();
});

test('authFailure: the forms of a login that does not work', () => {
	for (const t of ['API Error: 401 {"type":"error","error":{"type":"authentication_error"}}', 'Invalid API key · Please run /login', 'OAuth token has expired', 'Please run /login', 'Not logged in', 'HTTP 401', '{"status":401}'])
		assert.ok(authFailure(t), t);
	for (const t of ['rate limited', 'Claude Code process exited with code 1', 'connection reset', 'build 4012 done', 'used 401,234 tokens', 'exit 1 after 401 files']) assert.ok(!authFailure(t), t);
});

for (const how of ['result', 'thrown', 'stderr']) {
	test(`a container-side Concierge whose login fails (${how}): host from now on, a note, the message sent again; a chat on the host is left alone`, async () => {
		const t = await setup();
		t.v.hostRun = false; // runs in the container (lib/host-chat.mjs)
		await t.mgr.deliver(t.v, { id: 'q1', text: 'hello', images: [], files: [], reason: 'after' });
		t.v.live.inited = true; // started up fine: it is the first API call that fails
		const q = t.fake.queries[0];
		if (how === 'result') q.push({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 401 Invalid API key · Please run /login', errors: [] });
		else if (how === 'thrown') q.fail(new Error('Claude Code returned an error result: Invalid API key'));
		else { q.options.stderr('Invalid API key\n'); q.fail(new Error('Claude Code process exited with code 1')); }
		await settle(() => t.fake.queries.length === 2 && t.fake.queries[1].sent.length === 1);
		const meta = t.store.session(t.v.id);
		assert.equal(meta.hostSide, 'host'); assert.equal(meta.hostSideWhy, 'auth'); assert.ok(meta.hostSideAt > 0);
		assert.equal(t.v.hostRun, true); assert.equal(t.events.filter((e) => e.t === 'note' && e.text === AUTH_NOTE).length, 1);
		assert.match(AUTH_NOTE, /docker compose exec -it build claude auth login/);
		assert.ok(!t.events.some((e) => e.t === 'error'));
		assert.equal(t.fake.queries[1].sent[0].uuid, t.events.find((e) => e.t === 'user').uuid);
		t.done();
	});
}

test('an auth failure on a chat that already runs on the host (or an ordinary chat) is just the error', async () => {
	const t = await setup(); // hostRun undefined = host
	await t.mgr.deliver(t.v, { id: 'q1', text: 'hello', images: [], files: [], reason: 'after' });
	t.v.live.inited = true;
	t.fake.queries[0].push({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 401 Invalid API key', errors: [] });
	await new Promise((r) => setTimeout(r, 60));
	assert.equal(t.fake.queries.length, 1); assert.equal(t.store.session(t.v.id).hostSide, undefined);
	t.done();
});

test('a stale stderr line does not turn a later exit into a login failure; 401 in unrelated text does not move the Concierge', async () => {
	const t = await setup(); t.v.hostRun = false;
	await t.mgr.deliver(t.v, { id: 'q1', text: 'hello', images: [], files: [], reason: 'after' });
	const q = t.fake.queries[0]; t.v.live.inited = true;
	q.options.stderr('Invalid API key\n'); assert.equal(t.v.live.authErr, true);
	q.push({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
	await settle(() => t.v.live.authErr === false);
	q.fail(new Error('Claude Code process exited with code 1'));
	await settle(() => t.events.some((e) => e.t === 'error'));
	assert.equal(t.fake.queries.length, 1); assert.equal(t.store.session(t.v.id).hostSide, undefined);
	t.done();
});

test('an unrelated error with 401 in it stays an error', async () => {
	const t = await setup(); t.v.hostRun = false;
	await t.mgr.deliver(t.v, { id: 'q1', text: 'hello', images: [], files: [], reason: 'after' });
	t.v.live.inited = true;
	t.fake.queries[0].push({ type: 'result', subtype: 'success', is_error: true, result: 'context is 401,234 tokens, too long', errors: [] });
	await new Promise((r) => setTimeout(r, 60));
	assert.equal(t.fake.queries.length, 1); assert.equal(t.store.session(t.v.id).hostSide, undefined);
	t.done();
});

test('without the Windows runner a process keeps no copy of what it was sent', async () => {
	const was = process.env.CLAUDE_RUNNER; delete process.env.CLAUDE_RUNNER;
	const t = await setup();
	await t.mgr.deliver(t.v, { id: 'q1', text: 'hello', images: [], files: [], reason: 'after' });
	assert.equal(t.v.live.unsent, undefined);
	t.done(); process.env.CLAUDE_RUNNER = was;
});
