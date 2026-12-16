// Windows host mode: build's control tools for a chat on the host (docs/features/packaging.md "control tools"): per-chat tokens
// (lib/ctl-tokens.mjs), the door's gate, the chat's own mcp entry and env (lib/host-chat.mjs), build-mcp.mjs in TCP mode (and that the copy
// beside the Windows runner is the same file), the runner's level 2 (BUILD_RUNNER_DIR, "proto" in P). The door itself, end to end: e2e-host-ctl.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CtlTokens, bearerOf, hostOk, doorGate, queryGate, openDoor, doorStatus } from '../lib/ctl-tokens.mjs';
import { ctlTcp } from '../lib/config.mjs';
import { body } from '../lib/http.mjs';
import { hostCtlStart, hostCtlEntry, setProtoProbe } from '../lib/host-chat.mjs';
import { ctlTokens } from '../lib/ctl-tokens.mjs';
import { runnerProto } from '../lib/runner.mjs';
import { childEnv, Runner } from '../../runner/windows/build-runner.mjs';
import { ctlTcpTarget } from '../tools/build-mcp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';

test('tokens: mint, check, another chat, revoke, replace', () => {
	const t = new CtlTokens();
	const a = t.mint(A), b = t.mint(B);
	assert.notEqual(a, b); assert.ok(a.length >= 40);
	assert.equal(t.check(a), A); assert.equal(t.check(b), B);
	assert.equal(t.check(a + 'x'), null); assert.equal(t.check(''), null); assert.equal(t.check(undefined), null); assert.equal(t.check('x'.repeat(500)), null);
	const a2 = t.mint(A); // a new process of the same chat: the old token is dead
	assert.equal(t.check(a), null); assert.equal(t.check(a2), A);
	t.revoke(A, a); assert.equal(t.check(a2), A); // the old process's late revoke does not end the new one's token
	t.revoke(A, a2); assert.equal(t.check(a2), null); assert.equal(t.size, 1);
	t.revoke(B); assert.equal(t.check(b), null); assert.equal(t.size, 0);
});

test('door gate: no token, bad token, another host name, the right token', () => {
	const t = new CtlTokens(), tok = t.mint(A), req = (h) => ({ headers: h });
	assert.equal(doorGate(req({ host: '127.0.0.1:3012' }), t).status, 401);
	assert.equal(doorGate(req({ host: '127.0.0.1:3012', authorization: 'Bearer nope' }), t).status, 401);
	assert.equal(doorGate(req({ host: '127.0.0.1:3012', authorization: tok }), t).status, 401); // not a Bearer header
	assert.equal(doorGate(req({ host: 'evil.example:3012', authorization: `Bearer ${tok}` }), t).status, 403);
	assert.equal(doorGate(req({ authorization: `Bearer ${tok}` }), t).status, 403);
	assert.deepEqual(doorGate(req({ host: '127.0.0.1:3012', authorization: `Bearer ${tok}` }), t), { chat: A });
	assert.deepEqual(doorGate(req({ host: 'host.docker.internal:3012', authorization: `Bearer ${tok}` }), t), { chat: A });
	t.revoke(A, tok); // expired: the chat's process ended
	assert.equal(doorGate(req({ host: 'localhost:3012', authorization: `Bearer ${tok}` }), t).status, 401);
	assert.equal(bearerOf('Bearer abc_-9'), 'abc_-9'); assert.equal(bearerOf('Bearer a b'), ''); assert.ok(hostOk('[::1]:5') && !hostOk('build:3012'));
});

test('a token speaks for its own chat only (lib/http.mjs body)', async () => {
	const mk = (ctlChat, b) => Object.assign(Readable.from([Buffer.from(JSON.stringify(b))]), { headers: { 'content-type': 'application/json' }, ctlChat });
	assert.deepEqual(await body(mk(A, { from: A, x: 1 })), { from: A, x: 1 });
	assert.deepEqual(await body(mk(A, { x: 1 })), { x: 1 });
	await assert.rejects(body(mk(A, { from: B })), (e) => e.status === 403);
	assert.deepEqual(await body(mk(undefined, { from: B })), { from: B }); // the Unix socket is unchanged
});

test('ctlTcp config: only with the Windows runner and a port', () => {
	assert.equal(ctlTcp({}).on, false);
	assert.equal(ctlTcp({ CTL_TCP_PORT: '3012' }).on, false); // no Windows runner
	assert.equal(ctlTcp({ CLAUDE_RUNNER: '/run/x.sock', CTL_TCP_PORT: '3012' }).on, false);
	assert.equal(ctlTcp({ CLAUDE_RUNNER: 'tcp://h:7339' }).on, false);
	assert.deepEqual(ctlTcp({ CLAUDE_RUNNER: 'tcp://h:7339', CTL_TCP_PORT: '3012', CTL_TCP_HOST_PORT: '4012' }), { on: true, port: 3012, bind: '0.0.0.0', hostPort: 4012 });
	assert.equal(ctlTcp({ CLAUDE_RUNNER: 'tcp://h:7339', CTL_TCP_PORT: '99999' }).on, false);
});

test('a host chat gets its token and entry only from a level 2 runner', async () => {
	const env0 = { r: process.env.CLAUDE_RUNNER, p: process.env.CTL_TCP_PORT, h: process.env.CTL_TCP_HOST_PORT };
	Object.assign(process.env, { CLAUDE_RUNNER: 'tcp://127.0.0.1:1', CTL_TCP_PORT: '3012', CTL_TCP_HOST_PORT: '4012' });
	try {
		const v = { id: A };
		setProtoProbe(async () => 1); // an older runner: no entry, no token
		assert.equal(await hostCtlStart(v), null); assert.equal(v.hostCtl, null); assert.equal(hostCtlEntry(v), null); assert.equal(ctlTokens.check('x'), null);
		setProtoProbe(async () => 0); assert.equal(await hostCtlStart({ id: A }), null); // could not tell
		setProtoProbe(async () => 2);
		v.hostRun = false; assert.equal(await hostCtlStart(v), null); // a chat in the container has the Unix socket
		const w = { id: B }; const c = await hostCtlStart(w);
		assert.ok(c.token && c.url === 'tcp://127.0.0.1:4012'); assert.equal(ctlTokens.check(c.token), B);
		const e = hostCtlEntry(w);
		assert.equal(e.env.BUILD_CTL_TOKEN, c.token);
		assert.ok(!JSON.stringify(e.entry).includes(c.token), 'no token in the mcp config (it goes through the command line)');
		assert.equal(e.entry.env.BUILD_CTL_TOKEN, '${BUILD_CTL_TOKEN}'); assert.equal(e.entry.env.CLAUDE_CODE_SESSION_ID, B);
		assert.equal(e.entry.command, 'node'); assert.ok(e.entry.args[0].startsWith('${BUILD_RUNNER_DIR}')); assert.ok(e.entry.args[0].endsWith('build-mcp.mjs'));
		ctlTokens.revoke(B, c.token);
		delete process.env.CTL_TCP_PORT; assert.equal(await hostCtlStart({ id: B }), null); // the door is off: nothing minted
		assert.equal(ctlTokens.size, 0);
	} finally { setProtoProbe(); for (const [k, v] of [['CLAUDE_RUNNER', env0.r], ['CTL_TCP_PORT', env0.p], ['CTL_TCP_HOST_PORT', env0.h]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test('the runner: level 2 sets BUILD_RUNNER_DIR and says so in P; an older one reads as level 1', async () => {
	const e = childEnv({ BUILD_RUNNER_DIR: 'C:\\evil', FOO: 'bar' }, { PATH: 'x' });
	assert.equal(e.FOO, 'bar'); assert.equal(e.BUILD_RUNNER_DIR, path.resolve(HERE, '..', '..', 'runner', 'windows'));
	// a level-1 runner (no proto in P) and a level-2 one (the real Windows runner, run here with a fake claude)
	const fake = net.createServer((s) => { s.once('data', () => { const b = Buffer.from('{"pid":7}'); const h = Buffer.alloc(5); h.write('P'); h.writeUInt32BE(b.length, 1); s.write(Buffer.concat([h, b])); s.end(); }); });
	await new Promise((r) => fake.listen(0, '127.0.0.1', r));
	assert.equal(await runnerProto({ socket: `tcp://127.0.0.1:${fake.address().port}`, token: 't'.repeat(8) }), 1);
	fake.close();
	const real = new Runner({ bin: '/bin/true', token: 'tok-tok-tok', killGraceMs: 100, log: () => {} });
	const srv = net.createServer((s) => real.handle(s)); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
	assert.equal(await runnerProto({ socket: `tcp://127.0.0.1:${srv.address().port}`, token: 'tok-tok-tok' }), 2);
	srv.close();
	assert.equal(await runnerProto({ socket: 'tcp://127.0.0.1:1', token: 'x'.repeat(8), timeout: 1000 }), 0); // nothing there
});

test('build-mcp: BUILD_CTL_URL parsing, and the copy beside the Windows runner is the same file', () => {
	assert.deepEqual(ctlTcpTarget({ BUILD_CTL_URL: 'tcp://127.0.0.1:3012', BUILD_CTL_TOKEN: 'k' }), { host: '127.0.0.1', port: 3012, token: 'k' });
	assert.deepEqual(ctlTcpTarget({ BUILD_CTL_URL: 'tcp://[::1]:9/' }), { host: '::1', port: 9, token: '' });
	assert.equal(ctlTcpTarget({}), null); assert.equal(ctlTcpTarget({ BUILD_CTL_URL: '/run/x.sock' }), null);
	const src = readFileSync(path.join(HERE, '..', 'tools', 'build-mcp.mjs')), copy = readFileSync(path.join(HERE, '..', '..', 'runner', 'windows', 'build-mcp.mjs'));
	assert.ok(src.equals(copy), 'runner/windows/build-mcp.mjs must be a copy of app/tools/build-mcp.mjs: cp app/tools/build-mcp.mjs runner/windows/build-mcp.mjs');
});

test('build-mcp in TCP mode, run from a folder with no app around it: Bearer token on every call', async () => {
	const seen = [];
	const stub = http.createServer((req, res) => { seen.push({ m: req.method, u: req.url, a: req.headers.authorization, host: req.headers.host }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ sessions: [], more: 0 })); });
	await new Promise((r) => stub.listen(0, '127.0.0.1', r));
	const lonely = path.join(HERE, '..', '..', 'runner', 'windows', 'build-mcp.mjs'); // ../lib is not there: the standalone fallback
	const p = spawn(process.execPath, [lonely], { env: { PATH: process.env.PATH, BUILD_CTL_URL: `tcp://127.0.0.1:${stub.address().port}`, BUILD_CTL_TOKEN: 'tok123', CLAUDE_CODE_SESSION_ID: A, USER_NAME: 'Ben' }, stdio: ['pipe', 'pipe', 'pipe'] });
	let out = ''; p.stdout.on('data', (d) => (out += d)); let err = ''; p.stderr.on('data', (d) => (err += d));
	const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
	const got = (id) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error(`no reply ${id}: ${out} ${err}`)), 8000); const f = () => { for (const l of out.split('\n')) { try { const j = JSON.parse(l); if (j.id === id) { clearTimeout(t); return resolve(j); } } catch {} } setTimeout(f, 20); }; f(); });
	send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } }); await got(1);
	send({ jsonrpc: '2.0', id: 2, method: 'tools/list' }); const tl = await got(2); assert.ok(tl.result.tools.some((x) => x.name === 'list_chats'));
	assert.ok(JSON.stringify(tl.result.tools).includes('Ben'), 'USER_NAME reaches the tool text without the app around it');
	send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_chats', arguments: {} } }); const r = await got(3);
	assert.ok(!r.result.isError, JSON.stringify(r)); assert.ok(seen.length >= 1 && seen.every((s) => s.a === 'Bearer tok123' && s.host.startsWith('127.0.0.1:')), JSON.stringify(seen));
	p.kill(); stub.close();
});

test('a token speaks for its own chat in the query string too', () => {
	assert.equal(queryGate(`/api/board/updates?since=0&from=${B}`, A).status, 403);
	assert.equal(queryGate(`/api/follows?watcher=${B}`, A).status, 403);
	assert.equal(queryGate(`/api/sessions/${B}/reply?ask=x&from=${A}&from=${B}`, A).status, 403);
	assert.equal(queryGate(`/api/board/updates?from=${A}`, A), null);
	assert.equal(queryGate(`/api/follows?watcher=${A}`, A), null);
	assert.equal(queryGate('/api/jobs/x/log?from=120', A), null); // an offset, not a chat
	assert.equal(queryGate('/api/sessions?q=hi', A), null);
	const t = new CtlTokens(), tok = t.mint(A), door = openDoor(() => {}, { on: true, port: 0, bind: '127.0.0.1' }, { http, who: {}, tokens: t, log: { warn() {}, log() {} } });
	const req = (url) => ({ url, socket: { server: door.server }, headers: { host: '127.0.0.1:1', authorization: `Bearer ${tok}` } });
	assert.equal(door.gate(req(`/api/follows?watcher=${B}`)).status, 403);
	const ok = req(`/api/follows?watcher=${A}`); assert.equal(door.gate(ok).chat, A); assert.equal(ok.ctlChat, A);
	assert.equal(door.gate({ ...ok, socket: { server: {} } }), null); // not on the door
});

test('a door that cannot listen gives no chat a token', async () => {
	const busy = net.createServer(); await new Promise((r) => busy.listen(0, '127.0.0.1', r));
	const port = busy.address().port, env0 = { r: process.env.CLAUDE_RUNNER, p: process.env.CTL_TCP_PORT };
	const door = openDoor(() => {}, { on: true, port, bind: '127.0.0.1' }, { http, who: {}, log: { warn() {}, log() {} } });
	door.listen(); await new Promise((r) => setTimeout(r, 200));
	assert.equal(doorStatus.failed, true);
	Object.assign(process.env, { CLAUDE_RUNNER: 'tcp://127.0.0.1:1', CTL_TCP_PORT: String(port) });
	try { setProtoProbe(async () => 2); assert.equal(await hostCtlStart({ id: A }), null); }
	finally { setProtoProbe(); doorStatus.failed = false; busy.close(); door.close(); for (const [k, v] of [['CLAUDE_RUNNER', env0.r], ['CTL_TCP_PORT', env0.p]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});
