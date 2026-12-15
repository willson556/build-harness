// The sign-in gate's pass (lib/gate.mjs, caller() in server.mjs): an X-Forwarded-For off ALLOW_IPS gets in only with the Pi's
// X-Build-Gate secret; LAN addresses need no pass; the Siri Shortcut paths stay refused off the list (the Pi never sends the
// pass there); a server without the secret behaves as before; the secret never reaches a child's environment.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeGate } from '../lib/gate.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const SECRET = 'gate-test-'.padEnd(48, 'x');

test('makeGate', () => {
	const req = (v) => ({ headers: v === undefined ? {} : { 'x-build-gate': v } });
	for (const bad of ['', undefined, 'short']) assert.equal(makeGate(bad)(req(SECRET)), false);
	const g = makeGate(SECRET);
	assert.equal(g(req(SECRET)), true);
	assert.equal(g(req(`${SECRET}\n`)), true); // a file's trailing newline
	assert.equal(g(req(SECRET.slice(0, -1))), false);
	assert.equal(g(req('')), false);
	assert.equal(g(req(undefined)), false);
	assert.equal(g(req(['a', 'b'])), false);
	const r = req(SECRET); g(r); assert.equal('x-build-gate' in r.headers, false); // always dropped from the request
	const r2 = req(SECRET); makeGate('')(r2); assert.equal('x-build-gate' in r2.headers, false);
});

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const servers = [];
async function boot(extra) {
	const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-gate-'); for (const d of ['data', 'scratch', 'claude', 'jobs']) mkdirSync(`${D}/${d}`);
	const PORT = await freePort();
	const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'BUILD_PROGRESS', 'BUILD_LIVE', 'PROXY_GATE_SECRET']) delete env[k];
	const srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, ...extra, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/scratch`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: `${D}/ctl.sock`, ACCOUNTS: `personal:${D}/claude`, ALLOW_IPS: '203.0.113.0/24', CJOB_JOBS: `${D}/jobs`, JOBS_DRYRUN: '1', TERM_SOCKET: `build-gt-${PORT}`, VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', SHARE_NOTIFY: '0', RECAP_NOTIFY: '0', SEARCH_WARM: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	servers.push({ srv, D });
	let log = ''; const seen = () => /build on /.test(log);
	await new Promise((r) => { const t = setTimeout(r, 15000); const f = (c) => { log += c; if (seen()) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); srv.once('exit', r); });
	assert.ok(seen(), `server did not start:\n${log}`);
	return { PORT, D };
}
after(async () => {
	for (const { srv, D } of servers) {
		const gone = new Promise((r) => (srv.exitCode !== null ? r() : srv.once('exit', r)));
		try { process.kill(-srv.pid, 'SIGTERM'); } catch {}
		await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
		try { process.kill(-srv.pid, 'SIGKILL'); } catch {}
		rmSync(D, { recursive: true, force: true });
	}
});
const get = (PORT, p, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
	const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
	req.on('error', reject); req.end();
});
// a WebSocket handshake's first status line (the desktop socket: past the gate it is 404 "no desktop", before it 403)
const ws = (PORT, headers) => new Promise((resolve, reject) => {
	const s = net.connect(PORT, '127.0.0.1', () => s.write(['GET /api/desktop/42/ws?t=x HTTP/1.1', `Host: 127.0.0.1:${PORT}`, 'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: http://127.0.0.1:${PORT}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n')));
	let b = ''; s.on('data', (c) => { b += c; if (b.includes('\r\n')) { s.destroy(); resolve(Number(b.split(' ')[1])); } }); s.on('error', reject);
});

test('with a secret: off-list addresses need the pass, LAN ones do not, Siri paths stay refused', async () => {
	const { PORT } = await boot({ PROXY_GATE_SECRET: SECRET });
	const out = { 'x-forwarded-for': '198.51.100.7' }, lan = { 'x-forwarded-for': '203.0.113.9' };
	assert.equal((await get(PORT, '/api/me', out)).status, 403);
	assert.equal((await get(PORT, '/api/me', { ...out, 'x-build-gate': 'wrong' })).status, 403);
	assert.equal((await get(PORT, '/api/me', { ...out, 'x-build-gate': SECRET })).status, 200);
	assert.equal((await get(PORT, '/api/me', lan)).status, 200);
	assert.equal((await get(PORT, '/api/me', { 'x-forwarded-for': ' ', 'x-build-gate': SECRET })).status, 403); // blank XFF stays refused
	assert.equal((await get(PORT, '/api/voice/ask', out, 'POST')).status, 403);
	assert.equal(await ws(PORT, out), 403);
	assert.equal(await ws(PORT, { ...out, 'X-Build-Gate': SECRET }), 404);
});

test('without a secret: ALLOW_IPS alone, a pass means nothing', async () => {
	const { PORT } = await boot({});
	assert.equal((await get(PORT, '/api/me', { 'x-forwarded-for': '198.51.100.7', 'x-build-gate': SECRET })).status, 403);
	assert.equal((await get(PORT, '/api/me', { 'x-forwarded-for': '203.0.113.9' })).status, 200);
});

test('config drops the secret from the env', async () => {
	const child = spawn('node', ['--input-type=module', '-e', "await import(process.argv[1]); console.log(JSON.stringify({ left: process.env.PROXY_GATE_SECRET ?? null }))", path.join(here, '../lib/config.mjs')], { env: { ...process.env, PROXY_GATE_SECRET: SECRET } });
	let o = ''; child.stdout.on('data', (c) => (o += c));
	await new Promise((r) => child.once('exit', r));
	assert.deepEqual(JSON.parse(o), { left: null });
});
