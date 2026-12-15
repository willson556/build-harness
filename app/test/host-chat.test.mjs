// lib/host-chat.mjs: in Windows host mode, which chats run on the host and which in the container (the Concierge, with a container login)
process.env.CHAT_SCOPE = '0';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { containerLogin, envLogin, chatEnv, onHost, resolveHostRun, hostResume, hostStart, setAuthProbe } from '../lib/host-chat.mjs';
import { chatSpawner } from '../lib/scope.mjs';
import { claudeExec } from '../lib/runner.mjs';

const D = mkdtempSync(path.join(tmpdir(), 'host-chat-'));
after(() => { delete process.env.CLAUDE_RUNNER; setAuthProbe(null); rmSync(D, { recursive: true, force: true }); });
const quiet = () => { const lines = []; return { lines, error: (m) => lines.push(m) }; };
const WIN = 'tcp://host.docker.internal:7339';
const view = () => { const notes = []; return { notes, emit: (e) => notes.push(e) }; };
const store = (meta = {}) => ({ meta, upsert: (p) => Object.assign(meta, p) });

test('envLogin: an API key or gateway token; CLAUDE_CODE_OAUTH_TOKEN is no login (chat.mjs strips it from every chat)', () => {
	assert.equal(envLogin({ ANTHROPIC_API_KEY: 'k' }), true);
	assert.equal(envLogin({ ANTHROPIC_AUTH_TOKEN: 't' }), true);
	assert.equal(envLogin({ CLAUDE_CODE_OAUTH_TOKEN: 't' }), false);
	assert.equal(envLogin({}), false);
});

test('containerLogin: an answer is cached 180 s, an error 15 s; a stale one is served while it refreshes, the wake never waits', async () => {
	let n = 0, val = true, gate = null; setAuthProbe(async () => { n++; if (gate) await gate; if (val === 'err') throw new Error('no claude'); return val; });
	assert.equal(await containerLogin({ env: {}, configDir: '/a', now: 1000 }), true);
	assert.equal(await containerLogin({ env: {}, configDir: '/a', now: 1000 + 60_000 }), true); assert.equal(n, 1, 'cached');
	let release; gate = new Promise((r) => { release = r; }); val = false;
	assert.equal(await containerLogin({ env: {}, configDir: '/a', now: 1000 + 200_000 }), true, 'stale answer returned at once'); assert.equal(n, 2, 'refresh started');
	assert.equal(await containerLogin({ env: {}, configDir: '/a', now: 1000 + 200_001 }), true, 'still the stale one, no second refresh'); assert.equal(n, 2);
	release(); await new Promise((r) => setTimeout(r, 10));
	assert.equal(await containerLogin({ env: {}, configDir: '/a', now: 1000 + 200_002 }), false, 'refreshed');
	// an error is null (not false) and is looked at again after 15 s
	gate = null; val = 'err';
	assert.equal(await containerLogin({ env: {}, configDir: '/b', now: 5000 }), null);
	assert.equal(await containerLogin({ env: {}, configDir: '/b', now: 5000 + 10_000 }), null); assert.equal(n, 3);
	val = true; await containerLogin({ env: {}, configDir: '/b', now: 5000 + 16_000 }); await new Promise((r) => setTimeout(r, 10));
	assert.equal(await containerLogin({ env: {}, configDir: '/b', now: 5000 + 16_001 }), true);
});

test('chatEnv is the chat environment: no OAuth token unless a spare pays; the probe gets exactly that env', async () => {
	assert.deepEqual(chatEnv({ A: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'k' }, null), { A: '1', ANTHROPIC_API_KEY: 'k' });
	assert.deepEqual(chatEnv({ ANTHROPIC_API_KEY: 'k' }, { token: 's', kind: 'oauth' }), { CLAUDE_CODE_OAUTH_TOKEN: 's' });
	assert.deepEqual(chatEnv({ CLAUDE_CODE_OAUTH_TOKEN: 't' }, { token: 's', kind: 'api' }), { ANTHROPIC_API_KEY: 's' });
	let got = null; setAuthProbe(async (e) => { got = e; return false; });
	await containerLogin({ env: { CLAUDE_CODE_OAUTH_TOKEN: 't', X: '1' }, configDir: '/p1' });
	assert.deepEqual(got, { X: '1' });
	// the real probe, against a fake `claude` that answers loggedIn only when it sees the token (as the bundled CLI does)
	setAuthProbe(null);
	const bin = mkdtempSync(path.join(D, 'bin-')); writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nif [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]; then echo \'{"loggedIn":true,"authMethod":"oauth_token"}\'; else echo \'{"loggedIn":false}\'; exit 1; fi\n', { mode: 0o755 });
	const env = { PATH: `${bin}:${process.env.PATH}`, CLAUDE_CODE_OAUTH_TOKEN: 'fake' };
	assert.equal(await containerLogin({ env, configDir: '/p2' }), false, 'the stripped token does not make the container logged in');
	assert.equal(await containerLogin({ env: { PATH: '/nonexistent' }, configDir: '/p3' }), null, 'no claude: an error, not "logged out"');
});

test('no host mode, or the Unix-socket runner: every chat is as before (nothing decided per chat)', async () => {
	setAuthProbe(async () => true); const s = store({ concierge: true });
	delete process.env.CLAUDE_RUNNER;
	const v = {}; assert.equal(await resolveHostRun(v, s.meta, { env: {}, configDir: '/x', upsert: s.upsert }), false);
	assert.equal(onHost(v), false);
	process.env.CLAUDE_RUNNER = '/run/build-runner/sock';
	const w = {}; await resolveHostRun(w, s.meta, { env: {}, configDir: '/x', upsert: s.upsert });
	assert.equal(onHost(w), true, 'Unix-socket runner: the Concierge stays on the host too'); assert.equal(s.meta.hostSide, undefined);
});

test('Windows runner: the Concierge runs in the container with a login; other chats and a Concierge without one stay on the host', async () => {
	process.env.CLAUDE_RUNNER = WIN; const log = quiet();
	setAuthProbe(async () => true);
	const conc = {}, plain = {}; const cs = store({ concierge: true });
	await resolveHostRun(conc, cs.meta, { env: {}, configDir: '/c1', upsert: cs.upsert, log });
	await resolveHostRun(plain, {}, { env: {}, configDir: '/c1', log });
	assert.equal(onHost(conc), false); assert.equal(onHost(plain), true); assert.equal(cs.meta.hostSide, 'container');
	setAuthProbe(async () => false);
	const bare = {}, bs = store({ concierge: true }), spare = {};
	await resolveHostRun(bare, bs.meta, { env: {}, configDir: '/c2', upsert: bs.upsert, log });
	await resolveHostRun(spare, store({ concierge: true }).meta, { env: {}, configDir: '/c3', payToken: 'tok', log });
	assert.equal(onHost(bare), true); assert.equal(bs.meta.hostSide, 'host'); assert.equal(onHost(spare), false);
	await resolveHostRun({}, store({ concierge: true }).meta, { env: {}, configDir: '/c2', log });
	assert.equal(log.lines.length, 1, 'the sign-in hint is logged once'); assert.match(log.lines[0], /claude auth login/);
	// an OAuth token alone is not a login: the Concierge stays on the host (it was moved into a login-less container before)
	const o = {}; await resolveHostRun(o, store({ concierge: true }).meta, { env: { CLAUDE_CODE_OAUTH_TOKEN: 't' }, configDir: '/c4', log });
	assert.equal(onHost(o), true);
});

test('the side is kept: a login that goes away falls back with a note; a probe error changes and stores nothing', async () => {
	process.env.CLAUDE_RUNNER = WIN; const log = quiet();
	setAuthProbe(async () => true);
	const s = store({ concierge: true }); let v = view();
	await resolveHostRun(v, s.meta, { env: {}, configDir: '/d', upsert: s.upsert, log }); assert.equal(onHost(v), false);
	setAuthProbe(async () => false);
	v = view(); await resolveHostRun(v, s.meta, { env: {}, configDir: '/d2', upsert: s.upsert, log });
	assert.equal(onHost(v), true, 'no login now: the host'); assert.equal(s.meta.hostSide, 'container', 'the stored side stays');
	assert.equal(v.notes.length, 1); await resolveHostRun(v, s.meta, { env: {}, configDir: '/d2', upsert: s.upsert, log }); assert.equal(v.notes.length, 1, 'one note');
	// 2c: an error is neither
	setAuthProbe(async () => { throw new Error('timeout'); });
	const ev = view(); await resolveHostRun(ev, s.meta, { env: {}, configDir: '/d3', upsert: s.upsert, log });
	assert.equal(onHost(ev), false, 'stored container side kept'); assert.equal(ev.notes.length, 0);
	const fresh = store({ concierge: true }), fv = view();
	await resolveHostRun(fv, fresh.meta, { env: {}, configDir: '/d3', upsert: fresh.upsert, log });
	assert.equal(onHost(fv), true, 'no stored side: the host for this wake'); assert.equal(fresh.meta.hostSide, undefined, 'nothing stored'); assert.equal(fv.notes.length, 0);
});

test('a host side moves back to the container with a note when a login appears (even with turns); after an auth failure only once the credentials changed', async () => {
	process.env.CLAUDE_RUNNER = WIN; const log = quiet(); setAuthProbe(async () => true);
	const h = store({ concierge: true, hostSide: 'host', hostSideWhy: 'login', lastUserAt: 5 }), hv = view();
	await resolveHostRun(hv, h.meta, { env: {}, configDir: '/e', upsert: h.upsert, log });
	assert.equal(onHost(hv), false); assert.equal(h.meta.hostSide, 'container'); assert.equal(hv.notes.length, 1);
	// after an auth failure: the probe says logged in (it never asks the server), the credentials file decides
	const cfg = mkdtempSync(path.join(D, 'cfg-')), at = Date.now();
	const a = store({ concierge: true, hostSide: 'host', hostSideWhy: 'auth', hostSideAt: at }), av = view();
	await resolveHostRun(av, a.meta, { env: {}, configDir: cfg, upsert: a.upsert, log });
	assert.equal(onHost(av), true, 'no credentials file: stays on the host'); assert.equal(a.meta.hostSide, 'host');
	writeFileSync(path.join(cfg, '.credentials.json'), '{}'); utimesSync(path.join(cfg, '.credentials.json'), (at - 5000) / 1000, (at - 5000) / 1000);
	const old = view(); await resolveHostRun(old, a.meta, { env: {}, configDir: cfg, upsert: a.upsert, log });
	assert.equal(onHost(old), true, 'credentials older than the failure: stays');
	utimesSync(path.join(cfg, '.credentials.json'), (at + 5000) / 1000, (at + 5000) / 1000);
	const nw = view(); await resolveHostRun(nw, a.meta, { env: {}, configDir: cfg, upsert: a.upsert, log });
	assert.equal(onHost(nw), false, 'credentials changed since: back'); assert.equal(a.meta.hostSide, 'container'); assert.equal(nw.notes.length, 1);
});

test('hostStart: a fresh session clears the old hostCwd', async () => {
	process.env.CLAUDE_RUNNER = WIN;
	const v = { cwd: '/workspace', hostCwd: 'c:\\old' };
	assert.equal(await hostStart(v, {}, true, { fresh: true, env: {}, configDir: '/f', find: async () => '/x' }), false);
	assert.equal(v.hostCwd, undefined);
});

test('chatSpawner and claudeExec follow the per-chat answer', async () => {
	process.env.CLAUDE_RUNNER = WIN;
	assert.equal(typeof chatSpawner('x', { host: true }), 'function');
	assert.equal(chatSpawner('x', { host: false }), undefined); // the container's own spawn (CHAT_SCOPE=0: the SDK's)
	const r = await claudeExec(['--version'], { host: false, env: { PATH: '/nonexistent' } });
	assert.ok(r.error); assert.notEqual(r.error.code, 'ECONNREFUSED');
});

test('hostResume: a transcript in an alias folder counts as on disk, and the resume folder is its own spelling', async () => {
	process.env.CLAUDE_RUNNER = WIN;
	const v = { cwd: '/workspace' };
	const on = await hostResume(v, false, async () => '/p/alias/x.jsonl', { resume: async (f, c) => (f && c === '/workspace' ? 'c:\\Users\\d\\Documents' : null) });
	assert.equal(on, true); assert.equal(v.hostCwd, 'c:\\Users\\d\\Documents');
	assert.equal(await hostResume(v, false, async () => null), false); assert.equal(v.hostCwd, undefined);
	assert.equal(await hostResume({ cwd: '/data/scratch', hostRun: false }, false, async () => '/x'), false, 'a chat in the container: untouched');
	process.env.CLAUDE_RUNNER = '/run/sock';
	assert.equal(await hostResume({ cwd: '/w' }, false, async () => '/x'), false, 'Unix-socket runner: untouched');
	delete process.env.CLAUDE_RUNNER;
	assert.equal(await hostResume({ cwd: '/w' }, false, async () => '/x'), false, 'no host mode: untouched');
});

test('wake in Windows host mode: the Concierge gets buildctl and the container spawn, an ordinary chat the runner and no buildctl', async () => {
	const { ChatManager } = await import('../lib/chat.mjs'); const { fakeQuery } = await import('./fake-query.mjs');
	process.env.CLAUDE_RUNNER = WIN; process.env.ANTHROPIC_API_KEY = 'test-key';
	const dd = mkdtempSync(path.join(D, 'mgr-')), sessions = {};
	const st = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id] || null, upsertSession(id, p) { sessions[id] = { ...(sessions[id] || {}), ...p }; }, saveSoon() {}, flush() {} };
	const fake = fakeQuery(), mgr = new ChatManager({ store: st, dataDir: dd, query: fake.query, startup: fake.startup });
	const a = await mgr.create({ cwd: dd }), b = await mgr.create({ cwd: dd });
	st.upsertSession(a.id, { concierge: true });
	await mgr.wake(a); await mgr.wake(b);
	const [qa, qb] = fake.queries.map((q) => q.options);
	assert.ok(qa.mcpServers.buildctl, 'concierge: control tools'); assert.equal(qa.spawnClaudeCodeProcess, undefined, 'concierge: not through the runner');
	assert.equal(sessions[a.id].hostSide, 'container');
	assert.ok(!qb.mcpServers.buildctl); assert.equal(typeof qb.spawnClaudeCodeProcess, 'function');
	delete process.env.ANTHROPIC_API_KEY; delete process.env.CLAUDE_RUNNER;
	for (const q of fake.queries) q.end(); for (const x of [a, b]) { x.live.ended = true; x.live.wake?.(); }
});
