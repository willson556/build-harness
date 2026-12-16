// Windows host mode: runner/windows/build-runner.mjs (the Windows runner, run here on Linux with a fake claude) and lib/runner.mjs's
// TCP transport (token, cwd mapped through HOST_PATH_MAP, keepalive). The Unix-socket runner has its own test (runner.test.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, existsSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { runnerSpawn, runnerSpawner, runnerExec, tcpTarget } from '../lib/runner.mjs';
import { parseMap } from '../lib/host-history.mjs';
import { Runner, childEnv, check } from '../../runner/windows/build-runner.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'runner', 'windows', 'build-runner.mjs');
const D = mkdtempSync(path.join(tmpdir(), 'build-runner-tcp-test-'));
const FAKE = path.join(D, 'claude');
const HOME = path.join(D, 'home'); mkdirSync(HOME);
const TOKEN = 'a'.repeat(64);
let server, socket, logs = [];

writeFileSync(FAKE, `#!/usr/bin/env python3
import json, os, signal, subprocess, sys, time
a = sys.argv[1:]
cmd = a[0] if a else 'info'
if cmd == 'info':
    print(json.dumps({'args': a, 'cwd': os.getcwd(), 'env': dict(os.environ)}))
elif cmd == 'echo':
    for line in sys.stdin:
        sys.stdout.write('echo:' + line); sys.stdout.flush()
    sys.exit(int(a[1]) if len(a) > 1 else 0)
elif cmd == 'touch':
    open(a[1], 'w').write('ran')
elif cmd == 'tree':  # a grandchild, then wait; prints both pids
    g = subprocess.Popen(['sleep', '60'])
    print(json.dumps({'pid': os.getpid(), 'grandchild': g.pid}), flush=True)
    if 'stubborn' in a: signal.signal(signal.SIGTERM, signal.SIG_IGN)
    while True: time.sleep(0.05)
elif cmd == '--resume':  # claude with no transcript for the id
    sys.stderr.write('No conversation found with session ID: ' + a[1] + '\\n'); sys.stderr.flush(); sys.exit(1)
elif cmd == '--session-id':
    print('fresh ' + a[1], flush=True)
elif cmd == 'stdin-eof':  # exits by itself when stdin closes (what claude does when the server goes away)
    sys.stdin.read(); print('eof', flush=True)
`);
chmodSync(FAKE, 0o755);

const collect = (p) => new Promise((resolve) => {
	const out = [], err = [];
	p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
	let error = null; p.on('error', (e) => { error = e; });
	p.on('exit', (code, signal) => resolve({ code, signal, error, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
});
const firstLine = (p) => new Promise((resolve) => { let s = ''; p.stdout.on('data', (d) => { s += d; const i = s.indexOf('\n'); if (i >= 0) resolve(s.slice(0, i)); }); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 4000) => { for (let t = 0; t < ms / 25 && !fn(); t++) await new Promise((r) => setTimeout(r, 25)); return fn(); };
const opts = () => ({ socket, token: TOKEN });

before(async () => {
	const runner = new Runner({ bin: FAKE, token: TOKEN, home: HOME, killGraceMs: 300, log: (m) => logs.push(m) });
	server = net.createServer((s) => runner.handle(s));
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	socket = `tcp://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); rmSync(D, { recursive: true, force: true }); });

test('tcpTarget: tcp://host:port only', () => {
	assert.deepEqual(tcpTarget('tcp://host.docker.internal:7339'), { host: 'host.docker.internal', port: 7339 });
	assert.deepEqual(tcpTarget('tcp://[::1]:9/'), { host: '::1', port: 9 });
	assert.equal(tcpTarget('/run/user/1000/build-runner/sock'), null);
	assert.equal(tcpTarget('tcp://nohost'), null);
});

test('a TCP runner without a token is refused before connecting', () => {
	assert.throws(() => runnerSpawn(['info'], { socket, token: '' }), /CLAUDE_RUNNER_TOKEN/);
});

test('a wrong token is refused and nothing runs', async () => {
	const marker = path.join(D, 'should-not-exist');
	const x = await collect(runnerSpawn(['touch', marker], { socket, token: 'b'.repeat(64) }));
	assert.match(x.error?.message || '', /wrong or missing runner token/);
	assert.equal(x.code, 1);
	assert.equal(existsSync(marker), false);
	assert.ok(logs.some((l) => /refused: (wrong|no) token/.test(l)));
});

test('a raw client with no token field is refused too', async () => {
	const got = await new Promise((resolve) => {
		const s = net.connect(server.address().port, '127.0.0.1');
		let buf = Buffer.alloc(0);
		s.on('data', (d) => { buf = Buffer.concat([buf, d]); }); s.on('close', () => resolve(buf));
		s.write(JSON.stringify({ v: 1, args: ['touch', path.join(D, 'nope2')] }) + '\n');
	});
	assert.equal(String.fromCharCode(got[0]), 'F');
	assert.match(got.subarray(5).toString(), /token/);
	assert.equal(existsSync(path.join(D, 'nope2')), false);
});

test('a wrong token is refused from the first bytes, before a big header is read', async () => {
	const got = await new Promise((resolve) => {
		const s = net.connect(server.address().port, '127.0.0.1');
		let buf = Buffer.alloc(0);
		s.on('data', (d) => { buf = Buffer.concat([buf, d]); }); s.on('close', () => resolve(buf)); s.on('error', () => {});
		s.write('{"v":1,"token":"' + 'c'.repeat(64) + '","args":["' + 'x'.repeat(1 << 20)); // no newline: the runner must not wait for it
	});
	assert.equal(String.fromCharCode(got[0]), 'F');
	assert.match(got.subarray(5).toString(), /token/);
});

test('stdin in, stdout out, exit code back', async () => {
	const p = runnerSpawn(['echo', '5'], opts());
	const r = collect(p);
	p.stdin.write('one\n'); p.stdin.write('two\n'); p.stdin.end();
	const x = await r;
	assert.equal(x.stdout, 'echo:one\necho:two\n'); assert.equal(x.code, 5); assert.equal(x.signal, null); assert.ok(p.pid > 0);
});

test('runnerExec through TCP', async () => {
	const r = await runnerExec(['echo', '3'], { ...opts(), input: 'hi\n' });
	assert.equal(r.status, 3); assert.equal(r.stdout, 'echo:hi\n'); assert.equal(r.error, null);
});

test('cwd: no HOST_PATH_MAP or an unmapped folder = the runner home; a mapped one goes as its Windows folder', async () => {
	const none = JSON.parse((await collect(runnerSpawn(['info'], { ...opts(), cwd: '/workspace/app' }))).stdout);
	assert.equal(none.cwd, HOME);
	// a "Windows" map whose host side is really a Linux folder here would not parse (parseMap wants C:\...), so check the header itself
	const hdr = await new Promise((resolve) => {
		const fake = net.createServer((s) => { let b = ''; s.on('data', (d) => { b += d; const i = b.indexOf('\n'); if (i >= 0) { resolve(JSON.parse(b.slice(0, i))); s.destroy(); fake.close(); } }); });
		fake.listen(0, '127.0.0.1', () => {
			const p = runnerSpawn(['info'], { socket: `tcp://127.0.0.1:${fake.address().port}`, token: TOKEN, cwd: '/workspace/app/sub', hostMap: parseMap('C:\\Users\\d\\code=/workspace') });
			p.on('error', () => {});
		});
	});
	assert.equal(hdr.cwd, 'C:\\Users\\d\\code\\app\\sub');
	assert.equal(hdr.token, TOKEN); assert.equal(hdr.v, 1); assert.deepEqual(hdr.args, ['info']);
	const unmapped = await new Promise((resolve) => {
		const fake = net.createServer((s) => { let b = ''; s.on('data', (d) => { b += d; const i = b.indexOf('\n'); if (i >= 0) { resolve(JSON.parse(b.slice(0, i))); s.destroy(); fake.close(); } }); });
		fake.listen(0, '127.0.0.1', () => { runnerSpawn(['info'], { socket: `tcp://127.0.0.1:${fake.address().port}`, token: TOKEN, cwd: '/data/scratch', hostMap: parseMap('C:\\Users\\d\\code=/workspace') }).on('error', () => {}); });
	});
	assert.equal('cwd' in unmapped, false);
});

test('the Unix-socket header is unchanged: no token, cwd as given', async () => {
	const sock = path.join(D, 'u.sock');
	const hdr = await new Promise((resolve) => {
		const fake = net.createServer((s) => { let b = ''; s.on('data', (d) => { b += d; const i = b.indexOf('\n'); if (i >= 0) { resolve(b.slice(0, i)); s.destroy(); fake.close(); } }); });
		fake.listen(sock, () => { runnerSpawn(['x'], { socket: sock, token: TOKEN, cwd: '/workspace/app', env: { A: '1' }, hostMap: parseMap('C:\\c=/workspace') }).on('error', () => {}); });
	});
	assert.equal(hdr, JSON.stringify({ v: 1, args: ['x'], cwd: '/workspace/app', env: { A: '1' } }));
});

test('env: Windows user folders, PATH, HOME and the Claude profile folder stay the runner own (any case)', async () => {
	const x = await collect(runnerSpawn(['info'], { ...opts(), env: { FOO: 'bar', USERPROFILE: '/home/build', APPDATA: '/c', LocalAppData: '/c', TEMP: '/tmp', tmp: '/tmp', CLAUDE_CONFIG_DIR: '/home/build/.claude', path: '/container/bin', HOME: '/container', CLAUDE_RUNNER_TOKEN: 'x', NODE_OPTIONS: '--inspect' } }));
	const { env } = JSON.parse(x.stdout);
	assert.equal(env.FOO, 'bar');
	for (const k of ['USERPROFILE', 'APPDATA', 'LocalAppData', 'TEMP', 'tmp', 'CLAUDE_CONFIG_DIR', 'path', 'CLAUDE_RUNNER_TOKEN', 'NODE_OPTIONS']) assert.equal(env[k], process.env[k], k);
	assert.equal(env.PATH, process.env.PATH); assert.equal(env.HOME, process.env.HOME);
});

test('childEnv: names match case-insensitively (Windows); null removes a non-denied variable', () => {
	const e = childEnv({ Foo: 'new', GONE: null, Path: 'x', 'BAD=': 'y' }, { FOO: 'old', Gone: '1', PATH: 'keep' });
	assert.deepEqual({ ...e, BUILD_RUNNER_DIR: undefined }, { Foo: 'new', PATH: 'keep', BUILD_RUNNER_DIR: undefined }); assert.ok(e.BUILD_RUNNER_DIR); // level 2 adds the runner's own folder
});

test('check: a pty is refused, scope ignored', () => {
	assert.match(check({ args: [], pty: { cols: 80, rows: 24 } }), /pty/);
	assert.equal(check({ args: ['a'], scope: { slice: 'x.slice', unit: 'u' } }), null);
	assert.match(check({ args: [1] }), /args/);
});

test('kill() ends claude and everything it started; X says the signal', async () => {
	const p = runnerSpawn(['tree', 'stubborn'], opts());
	const r = collect(p);
	const { pid, grandchild } = JSON.parse(await firstLine(p));
	assert.ok(alive(grandchild));
	p.kill('SIGKILL');
	const x = await r;
	assert.equal(x.signal, 'SIGKILL'); assert.equal(x.code, null);
	assert.ok(await until(() => !alive(pid) && !alive(grandchild)), 'tree still alive');
});

test('the client hanging up closes stdin, then ends the tree after the grace', async () => {
	const p = runnerSpawn(['stdin-eof'], opts());
	const pid = await new Promise((r) => p.once('spawn', () => r(p.pid)));
	p._sock.destroy(); // the container went away
	assert.ok(await until(() => !alive(pid)), 'claude kept running after the client hung up');
	const q = runnerSpawn(['tree', 'stubborn'], opts());
	const { pid: qp, grandchild } = JSON.parse(await firstLine(q));
	q._sock.destroy();
	assert.ok(await until(() => !alive(qp) && !alive(grandchild)), 'a claude that ignores stdin EOF was not ended');
});

test('the script itself: listens on 127.0.0.1, makes its token file, runs claude', async () => {
	const tokenFile = path.join(D, 'tok', 'token');
	const proc = spawn(process.execPath, [SCRIPT, '--port', '0', '--token-file', tokenFile, '--claude-bin', FAKE, '--home', HOME], { stdio: ['ignore', 'ignore', 'pipe'] });
	let log = ''; proc.stderr.on('data', (d) => { log += d; });
	try {
		assert.ok(await until(() => /listening on 127\.0\.0\.1:\d+/.test(log)), log);
		const port = Number(/listening on 127\.0\.0\.1:(\d+)/.exec(log)[1]);
		const token = readFileSync(tokenFile, 'utf8').trim();
		assert.match(token, /^[0-9a-f]{64}$/);
		const r = await runnerExec(['info', 'x'], { socket: `tcp://127.0.0.1:${port}`, token });
		assert.deepEqual(JSON.parse(r.stdout).args, ['info', 'x']);
		const bad = await runnerExec(['info'], { socket: `tcp://127.0.0.1:${port}`, token: 'nope' });
		assert.match(bad.error?.message || '', /token/);
	} finally { proc.kill('SIGTERM'); await new Promise((r) => proc.once('exit', r)); }
});

test('a .cmd shim is refused with a clear message', async () => {
	const shim = path.join(D, 'claude.cmd'); writeFileSync(shim, '@echo off\n');
	const runner = new Runner({ bin: shim, token: TOKEN, home: HOME, log: () => {} });
	const s2 = net.createServer((s) => runner.handle(s));
	await new Promise((r) => s2.listen(0, '127.0.0.1', r));
	try {
		const x = await collect(runnerSpawn(['info'], { socket: `tcp://127.0.0.1:${s2.address().port}`, token: TOKEN }));
		assert.match(x.error?.message || '', /claude\.exe from the native installer/);
	} finally { s2.close(); }
});

const header = (go) => new Promise((resolve) => {
	const fake = net.createServer((s) => { let b = ''; s.on('data', (d) => { b += d; const i = b.indexOf('\n'); if (i >= 0) { resolve(JSON.parse(b.slice(0, i))); s.destroy(); fake.close(); } }); });
	fake.listen(0, '127.0.0.1', () => go(`tcp://127.0.0.1:${fake.address().port}`).on('error', () => {}));
});

test('a Windows cwd under a mapped folder goes as given (a resumed chat in its transcript spelling); one outside the map is dropped as before', async () => {
	const map = parseMap('C:\\Users\\d\\Documents=/workspace');
	assert.equal((await header((socket) => runnerSpawn(['info'], { socket, token: TOKEN, cwd: 'c:\\Users\\d\\Documents\\x', hostMap: map }))).cwd, 'c:\\Users\\d\\Documents\\x');
	assert.equal('cwd' in (await header((socket) => runnerSpawn(['info'], { socket, token: TOKEN, cwd: 'D:\\elsewhere', hostMap: map }))), false);
});

test('the spawner starts in hostCwd, not the cwd the SDK passes', async () => {
	const map = parseMap('C:\\Users\\d\\Documents=/workspace'), was = process.env.CLAUDE_RUNNER;
	process.env.CLAUDE_RUNNER = 'tcp://127.0.0.1:1';
	try {
		const via = (hostCwd) => header((socket) => runnerSpawner(undefined, { hostCwd, socket, token: TOKEN, hostMap: map })({ command: 'claude', args: ['--resume', 'x'], cwd: '/workspace', env: {} }));
		assert.equal((await via('c:\\Users\\d\\Documents')).cwd, 'c:\\Users\\d\\Documents');
		assert.equal((await via(undefined)).cwd, 'C:\\Users\\d\\Documents', 'no override: the mapped folder');
	} finally { if (was === undefined) delete process.env.CLAUDE_RUNNER; else process.env.CLAUDE_RUNNER = was; }
});

test('through the runner: --resume of an unknown id prints the CLI line on stderr and exits 1; --session-id then runs', async () => {
	const { noConversation } = await import('../lib/fresh-start.mjs');
	const id = '95aabbd0-8bef-4567-999e-5645a3724914';
	const a = await collect(runnerSpawn(['--resume', id], opts()));
	assert.equal(a.code, 1); assert.ok(noConversation(a.stderr));
	const b = await collect(runnerSpawn(['--session-id', id], opts()));
	assert.equal(b.code, 0); assert.match(b.stdout, new RegExp(`fresh ${id}`));
});
