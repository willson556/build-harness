// node test/e2e-host-ctl.mjs — Windows host mode's control tools end to end on a throwaway instance (docs/features/packaging.md).
// The real Windows runner (runner/windows/build-runner.mjs, run here on Linux) with a stand-in claude that records its arguments and
// environment and stays up; a throwaway instance with CLAUDE_RUNNER=tcp://… and the control door on. A message to a new chat starts the
// stand-in: its mcp config must name build-mcp.mjs under ${BUILD_RUNNER_DIR} with no secret in it, and its environment carries the chat's token.
// Then the door itself, over HTTP with that token, and build-mcp.mjs (the copy beside the runner) calling list_chats through it by MCP.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..', '..');
const W = mkdtempSync('/tmp/build-test-hc-'); mkdirSync(path.join(W, 'home'));
let failed = 0; const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) failed++; };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const until = async (f, ms = 20_000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) { const v = await f(); if (v) return v; } return null; };
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const SPAWN = path.join(W, 'spawn.json'), FAKE = path.join(W, 'claude'), TOK = 'r'.repeat(64);
writeFileSync(FAKE, `#!/usr/bin/env node
const fs = require('fs'), a = process.argv.slice(2);
if (a.includes('--version')) { console.log('2.1.0 (fake)'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(SPAWN)}, JSON.stringify({ args: a, token: process.env.BUILD_CTL_TOKEN || null, dir: process.env.BUILD_RUNNER_DIR || null }));
let buf = ''; process.stdin.on('data', (d) => { buf += d; fs.writeFileSync(${JSON.stringify(SPAWN + '.in')}, buf); }); setInterval(() => {}, 1000);
`, { mode: 0o755 });
writeFileSync(path.join(W, 'tok'), TOK + '\n', { mode: 0o600 });
const RP = await freePort(), DOOR = await freePort();
const runner = spawn(process.execPath, [path.join(ROOT, 'runner', 'windows', 'build-runner.mjs'), '--port', String(RP), '--claude-bin', FAKE, '--token-file', path.join(W, 'tok'), '--home', path.join(W, 'home')], { stdio: ['ignore', 'ignore', 'pipe'] });
let rlog = ''; runner.stderr.on('data', (d) => (rlog += d));
let D = '', BASE = '';
const stop = () => { try { runner.kill(); } catch {} if (D) try { execFileSync('bash', [path.join(HERE, 'instance.sh'), 'stop', D]); } catch {} rmSync(W, { recursive: true, force: true }); };
try {
	if (!(await until(() => /listening on/.test(rlog), 5000))) throw new Error('runner did not start: ' + rlog);
	const out = execFileSync('bash', [path.join(HERE, 'instance.sh'), 'start', `CLAUDE_RUNNER=tcp://127.0.0.1:${RP}`, `CLAUDE_RUNNER_TOKEN=${TOK}`, `CTL_TCP_PORT=${DOOR}`, 'CTL_TCP_BIND=127.0.0.1'], { encoding: 'utf8' });
	BASE = /BASE=['"]?([^'";\s]+)/.exec(out)[1]; D = /\bD=['"]?([^'";\s]+)/.exec(out)[1];
	const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
	const log = () => readFileSync(path.join(D, 'server.log'), 'utf8');
	ok(/control door .* on 127\.0\.0\.1:/.test(log()), 'the door listens when the Windows runner and CTL_TCP_PORT are set');

	const s = (await api('POST', '/api/sessions', { cwd: path.join(D, 'scratch') })).j; ok(s.id, `chat ${s.id}`);
	await api('POST', `/api/sessions/${s.id}/messages`, { text: 'hello' });
	const sp = await until(() => { try { const j = JSON.parse(readFileSync(SPAWN, 'utf8')); return j.args.includes('--mcp-config') && j; } catch { return null; } }); // the model-list probe starts one too, without tools
	ok(sp, 'the stand-in claude was started through the runner'); if (!sp) throw new Error('no spawn: ' + log().slice(-800));
	const cfg = JSON.parse(sp.args[sp.args.indexOf('--mcp-config') + 1]).mcpServers.buildctl;
	ok(cfg && cfg.command === 'node' && cfg.args[0] === '${BUILD_RUNNER_DIR}\\build-mcp.mjs', `buildctl entry: ${JSON.stringify(cfg?.args)}`);
	ok(cfg.env.BUILD_CTL_URL === `tcp://127.0.0.1:${DOOR}` && cfg.env.CLAUDE_CODE_SESSION_ID === s.id && cfg.env.BUILD_CTL_TOKEN === '${BUILD_CTL_TOKEN}', 'entry env: URL, chat id, token by reference');
	ok(sp.token && sp.token.length >= 40 && !sp.args.some((a) => a.includes(sp.token)), 'the token is in the chat process environment and in no argument');
	ok(sp.dir === path.join(ROOT, 'runner', 'windows'), `BUILD_RUNNER_DIR = ${sp.dir}`);
	ok(!log().includes(sp.token) && !rlog.includes(sp.token), 'the token is in neither the server log nor the runner log');

	const door = (p, o = {}) => new Promise((res) => { const r = http.request({ host: '127.0.0.1', port: DOOR, path: p, method: o.method || 'GET', headers: o.headers || {} }, (x) => { let b = ''; x.on('data', (c) => (b += c)); x.on('end', () => res({ status: x.statusCode, b })); }); r.on('error', (e) => res({ status: 0, b: e.message })); r.end(o.body); });
	const bearer = (t) => ({ authorization: `Bearer ${t}` });
	ok((await door('/api/sessions')).status === 401, 'no token: 401');
	ok((await door('/api/sessions', { headers: bearer('wrong') })).status === 401, 'bad token: 401');
	ok((await door('/api/sessions', { headers: { ...bearer(sp.token), host: 'build:3012' } })).status === 403, 'a Host name that is not this PC: 403');
	ok((await door('/api/sessions', { headers: { ...bearer(sp.token), origin: 'http://evil.example' } })).status === 403, 'a browser (Origin): 403');
	const good = await door('/api/sessions', { headers: bearer(sp.token) });
	ok(good.status === 200 && Array.isArray(JSON.parse(good.b).sessions), 'the right token lists chats');
	ok((await door('/api/remote', { headers: bearer(sp.token) })).status === 403, "a ctl:'never' route stays refused (403)");
	ok((await door('/api/auth/status', { headers: bearer(sp.token) })).status === 403, '/api/auth/ stays refused (403)');
	const other = '99999999-9999-4999-8999-999999999999', post = (from) => door('/api/follows', { method: 'POST', headers: { ...bearer(sp.token), 'content-type': 'application/json' }, body: JSON.stringify({ from, target: s.id }) });
	ok((await post(other)).status === 403, "speaking as another chat (body.from): 403");
	ok((await door(`/api/board/updates?from=${other}`, { headers: bearer(sp.token) })).status === 403, 'a query naming another chat (?from=): 403');
	ok((await door(`/api/follows?watcher=${other}`, { headers: bearer(sp.token) })).status === 403, 'a query naming another chat (?watcher=): 403');
	ok((await door(`/api/follows?watcher=${s.id}`, { headers: bearer(sp.token) })).status === 200, 'a query naming itself: 200');
	ok((await post(s.id)).status !== 403, 'speaking as itself passes the identity check');

	// build-mcp.mjs, the copy beside the runner, through the door, as claude would start it (the env a chat's claude expands the entry with)
	const mcp = spawn(process.execPath, [path.join(sp.dir, 'build-mcp.mjs')], { env: { PATH: process.env.PATH, BUILD_CTL_URL: cfg.env.BUILD_CTL_URL, BUILD_CTL_TOKEN: sp.token, CLAUDE_CODE_SESSION_ID: s.id }, stdio: ['pipe', 'pipe', 'inherit'] });
	let mo = ''; mcp.stdout.on('data', (d) => (mo += d));
	const rpc = async (id, method, params) => { mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); return until(() => mo.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((j) => j?.id === id), 15_000); };
	await rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
	const lc = await rpc(2, 'tools/call', { name: 'list_chats', arguments: {} });
	ok(lc && !lc.result?.isError && JSON.stringify(lc.result).includes(s.id), 'list_chats through the door lists this chat: ' + JSON.stringify(lc?.result).slice(0, 160));
	const rn = await rpc(3, 'tools/call', { name: 'rename_chat', arguments: { chat: s.id, title: 'door test' } });
	ok(rn && !rn.result?.isError, 'rename_chat through the door: ' + JSON.stringify(rn?.result).slice(0, 120));
	mcp.kill();

	// the token ends with the chat's process
	await api('POST', `/api/sessions/${s.id}/sleep`, {}); execFileSync('pkill', ['-f', `${W}/claude`], { stdio: 'ignore' }); // the stand-in ends: the chat's process is over
	ok(await until(async () => (await door('/api/sessions', { headers: bearer(sp.token) })).status === 401, 15_000), 'after the chat process ends its token stops working');
} catch (e) { console.log('FAIL', e.stack || e); failed++; }
stop();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
