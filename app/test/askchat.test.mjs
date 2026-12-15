// lib/askchat.mjs with a fake ChatManager and a fake query(): the fork's options (resume + fork, never saved, read-only tools, the
// target's folder and account env), the refusals (empty, too long, side chat, moving, no transcript, over the context cap) and the
// answer's shape. Nothing about the target is written. The real thing end to end: e2e-ask-chat.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { askChat, pickModel, readRefusal, blockedRoots, ASK_MAX, ASK_MAX_TOKENS, ASK_TOOLS } from '../lib/askchat.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'askchat-test-'));
const file = path.join(dir, 't.jsonl'); writeFileSync(file, '{}\n');
test.after(() => rmSync(dir, { recursive: true, force: true }));

function fakeMgr(meta = {}) {
	const sessions = { t: { title: 'Widget work', model: 'opus', ...meta } }; const writes = [];
	return { writes, store: { session: (id) => sessions[id], upsertSession: (...a) => writes.push(a) }, guard() {}, pathFor: (id) => (id === 't' ? file : null) };
}
function fakeQuery(msgs) {
	const calls = [];
	const query = (args) => { calls.push(args); return { closed: false, close() { this.closed = true; }, async *[Symbol.asyncIterator]() { for (const m of msgs) yield m; } }; };
	return { calls, query };
}
const ok = { type: 'result', subtype: 'success', is_error: false, result: '  We picked B: cheaper.  ', total_cost_usd: 0.012, num_turns: 1 };
const view = (extra = {}) => ({ id: 't', cwd: dir, account: 'work', ...extra });

test('the fork: resumed, forked, never saved, read-only, in the target folder with its env; the answer comes back', async () => {
	const mgr = fakeMgr(); const fq = fakeQuery([{ type: 'system' }, ok]);
	const r = await askChat(mgr, view(), { question: ' why B? ', from: 'Asker' }, { query: fq.query, env: { CLAUDE_CONFIG_DIR: '/w' } });
	const o = fq.calls[0].options;
	assert.equal(fq.calls[0].prompt, 'why B?');
	assert.equal(o.resume, 't'); assert.equal(o.forkSession, true); assert.equal(o.persistSession, false);
	assert.deepEqual(o.tools, ASK_TOOLS); assert.deepEqual(o.allowedTools, ASK_TOOLS); assert.equal(o.permissionMode, 'dontAsk');
	assert.deepEqual(o.mcpServers, {}); assert.equal(o.strictMcpConfig, true); assert.deepEqual(o.settingSources, []);
	assert.equal(o.cwd, dir); assert.equal(o.env.CLAUDE_CONFIG_DIR, '/w'); assert.equal(o.model, 'sonnet');
	assert.match(o.systemPrompt, /Asker/);
	assert.equal(r.answer, 'We picked B: cheaper.'); assert.equal(r.title, 'Widget work'); assert.equal(r.state, 'asleep'); assert.equal(r.busy, false);
	assert.equal(r.costUsd, 0.012); assert.ok(r.upTo);
	assert.deepEqual(mgr.writes, [], 'nothing about the target is written');
});

test('a busy chat is asked from its last saved step and says so', async () => {
	const fq = fakeQuery([ok]);
	const r = await askChat(fakeMgr(), view({ live: { working: true, state: () => 'running' } }), { question: 'q' }, { query: fq.query, env: {} });
	assert.equal(r.busy, true); assert.equal(r.state, 'working');
});

test('model: sonnet by default, same = the chat\'s own, unknown refused', () => {
	assert.deepEqual(pickModel(undefined, {}), { model: 'sonnet', same: false });
	assert.deepEqual(pickModel('same', { model: 'opus[1m]' }), { model: 'opus[1m]', same: true });
	assert.deepEqual(pickModel('same', { model: 'opus' }, { live: { model: 'claude-opus-5-5' } }), { model: 'claude-opus-5-5', same: true });
	assert.throws(() => pickModel('gpt'), (e) => e.status === 400);
});

test('refusals: empty, too long, side chat, moving, no transcript, gone folder, over the cap (unless same)', async () => {
	const q = fakeQuery([ok]).query, d = { query: q, env: {} };
	await assert.rejects(askChat(fakeMgr(), view(), { question: ' ' }, d), (e) => e.status === 400);
	await assert.rejects(askChat(fakeMgr(), view(), { question: 'x'.repeat(ASK_MAX + 1) }, d), (e) => e.status === 413);
	await assert.rejects(askChat(fakeMgr({ sideOf: 'p' }), view(), { question: 'q' }, d), (e) => e.status === 400);
	await assert.rejects(askChat(fakeMgr(), view({ moving: true }), { question: 'q' }, d), (e) => e.status === 409);
	await assert.rejects(askChat(fakeMgr(), view({ id: 'none' }), { question: 'q' }, d), (e) => e.status === 409 && /nothing to ask/.test(e.message));
	await assert.rejects(askChat(fakeMgr(), view({ cwd: path.join(dir, 'gone') }), { question: 'q' }, d), (e) => e.status === 409 && /gone/.test(e.message));
	const big = fakeMgr({ context: { used: ASK_MAX_TOKENS + 1 } });
	await assert.rejects(askChat(big, view(), { question: 'q' }, d), (e) => e.status === 413 && /same/.test(e.message));
	const r = await askChat(big, view(), { question: 'q', model: 'same' }, { query: fakeQuery([ok]).query, env: {} });
	assert.equal(r.model, 'opus');
});

test('a failed or empty result is an error, never an empty answer', async () => {
	await assert.rejects(askChat(fakeMgr(), view(), { question: 'q' }, { query: fakeQuery([{ type: 'result', subtype: 'error_max_turns', is_error: true }]).query, env: {} }), (e) => e.status === 502 && /steps/.test(e.message));
	await assert.rejects(askChat(fakeMgr(), view(), { question: 'q' }, { query: fakeQuery([]).query, env: {} }), (e) => e.status === 502);
	const boom = () => ({ close() {}, async *[Symbol.asyncIterator]() { throw new Error('exited with code 1'); } });
	await assert.rejects(askChat(fakeMgr(), view(), { question: 'q' }, { query: boom, env: {} }), (e) => e.status === 502 && /code 1/.test(e.message));
});

test('readRefusal: logins, keys, browser profiles and build state are off limits; searches that cover them too; the project is fine', async () => {
	const home = path.join(dir, 'home'), data = path.join(dir, 'data'), cwd = path.join(dir, 'proj');
	const roots = blockedRoots({ home, dataDir: data }), o = { cwd, home, roots };
	assert.equal(await readRefusal('Read', { file_path: path.join(cwd, 'a.md') }, o), '');
	assert.equal(await readRefusal('Grep', { pattern: 'x' }, o), '', 'a search of the project folder');
	assert.match(await readRefusal('Read', { file_path: '~/.config/ntfy/token' }, o), /does not read/);
	assert.match(await readRefusal('Read', { file_path: path.join(home, '.claude-work', '.credentials.json') }, o), /does not read/);
	assert.match(await readRefusal('Read', { file_path: path.join(data, 'auth.json') }, o), /does not read/);
	assert.match(await readRefusal('Read', { file_path: '../home/.ssh/id_ed25519' }, o), /does not read/, 'relative to the folder');
	assert.match(await readRefusal('Grep', { pattern: 'key', path: home }, o), /narrower path/, 'a search of the whole home holds ~/.config');
	assert.match(await readRefusal('Glob', { pattern: `${home}/.ssh/*` }, o), /narrower|does not/);
	assert.equal(await readRefusal('Read', { file_path: path.join(home, '.claudeish', 'x') }, o), '', 'not a profile dir');
	assert.match(await readRefusal('Glob', { pattern: '../home/.config/**' }, o), /narrower|does not/, 'a relative pattern that climbs out');
	assert.match(await readRefusal('Glob', { pattern: '*/../../home/.ssh/*' }, o), /climb|narrower|does not/);
	assert.match(await readRefusal('Read', { file_path: '/proc/self/environ' }, o), /does not read/);
	assert.equal(await readRefusal('Glob', { pattern: 'src/**/*.mjs' }, o), '');
	assert.match(await readRefusal('Bash', { command: 'cat x' }, o), /not available/);
});

test('the fork carries the read guard as a PreToolUse hook that denies', async () => {
	const fq = fakeQuery([ok]);
	await askChat(fakeMgr(), view(), { question: 'q' }, { query: fq.query, env: {}, home: path.join(dir, 'home') });
	const hook = fq.calls[0].options.hooks.PreToolUse[0].hooks[0];
	const r = await hook({ tool_name: 'Read', tool_input: { file_path: path.join(dir, 'home', '.ssh', 'id') } });
	assert.equal(r.hookSpecificOutput.permissionDecision, 'deny');
	assert.deepEqual(await hook({ tool_name: 'Read', tool_input: { file_path: file } }), {});
});

test('a caller that went away before the slot: no fork; a question that is not text: 400', async () => {
	const fq = fakeQuery([ok]); const ac = new AbortController(); ac.abort();
	await assert.rejects(askChat(fakeMgr(), view(), { question: 'q', signal: ac.signal }, { query: fq.query, env: {} }), (e) => e.status === 499);
	assert.equal(fq.calls.length, 0);
	await assert.rejects(askChat(fakeMgr(), view(), { question: { a: 1 } }, { query: fq.query, env: {} }), (e) => e.status === 400);
});
