#!/usr/bin/env node
/* build-runner for Windows: runs Claude Code as a normal Windows process for a build server that lives in Docker Desktop
   ("host mode" on Windows; docs/features/packaging.md). Node, no dependencies: Windows has no Python by default, and the
   protocol and tests are shared with the server, which is Node too.

   It is runner/build-runner (the Linux/macOS runner, Python) over TCP instead of a Unix socket, because Docker Desktop cannot
   pass a Unix socket from Windows into a Linux container. The container reaches it at host.docker.internal:PORT, which
   Docker Desktop forwards to this machine's loopback, so the runner listens on 127.0.0.1 only.

   Security
     - Host mode gives every chat full access as this Windows user (like a terminal). That is the point; know it.
     - Bound to 127.0.0.1 (--bind to change it; never 0.0.0.0 unless you mean the whole network to have the above).
     - A connection must send the shared token (--token-file, made on first start, 32 random bytes) in its header; it is
       compared in constant time BEFORE anything else is read or run. A wrong or missing token is refused and logged.
     - Only the one claude binary runs (--claude-bin, default %USERPROFILE%\.local\bin\claude.exe from the native installer);
       a client sends arguments, never a program, and nothing goes through a shell. A .cmd/.bat shim (npm's) is refused.
     - The child's environment is the runner's own with the client's variables laid over it, except the container-specific
       ones in DENY / DENY_PREFIX (PATH, HOME, USERPROFILE, APPDATA, TEMP, CLAUDE_CONFIG_DIR, ...), compared case-insensitively.

   Protocol: exactly runner/build-runner's (read its docstring), plus one header field, "token". Differences on Windows:
     - Level 2 (2026-12-15): the P frame is {"pid", "proto": 2} and the child's environment has BUILD_RUNNER_DIR, this folder. build's control
       tools for a host chat are build-mcp.mjs beside this file; its mcp config says ${BUILD_RUNNER_DIR}\build-mcp.mjs and the chat's token
       arrives in the child's env (BUILD_CTL_TOKEN), both expanded by Claude Code, so nothing secret is in an argument or in this log. A server
       that finds no "proto" in P (an older runner) starts the chat without those tools.
     - "scope" is ignored (no systemd); "pty" is refused (no ConPTY here: `claude setup-token` for spare logins needs it).
     - K with SIGTERM / SIGINT / SIGHUP / SIGQUIT first closes claude's stdin (in stream-json mode claude finishes its transcript
       and exits on EOF: Windows has no gentle signal for a console program), then after --kill-grace seconds ends claude AND
       everything it started (taskkill /T /F); SIGKILL does that at once; other signals are ignored. X reports
       {code: null, signal: <that name>} when the process did not exit cleanly.
     - cwd must be an existing absolute Windows folder; the server maps its container paths to them (HOST_PATH_MAP,
       lib/host-history.mjs) and sends none for a folder that has no Windows side, which runs in --home (default: your user folder).
   The client hanging up (or the connection dying: TCP keepalive notices a dead peer) closes claude's stdin, then ends its tree
   after --kill-grace seconds, so a sleeping laptop or a restarted container never leaves claude running or a chat wedged.

   Runs on Linux/macOS too (process groups instead of taskkill), which is how its tests run. */
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WIN = process.platform === 'win32';
// Protocol level, announced in the P frame: 2 = this runner puts BUILD_RUNNER_DIR (the folder this file is in, which also holds build-mcp.mjs)
// in the child's environment, so build can start the control tools on the host (a chat's mcp config says ${BUILD_RUNNER_DIR}/build-mcp.mjs and
// Claude Code expands it). A runner without "proto" is level 1: build then starts such a chat without them.
const PROTO = 2, RUNNER_DIR = path.dirname(fileURLToPath(import.meta.url));
const HEADER_MAX = 16 << 20, FRAME_MAX = 64 << 20, PIPE_GRACE_MS = 2000;
const DENY = new Set([
	'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'HOSTNAME', 'SHLVL', '_', 'MAIL', 'CONTAINER',
	'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LANGUAGE', 'TZ', 'TERMINFO', 'TERMINFO_DIRS',
	'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'NODE_ENV', 'NODE_VERSION', 'YARN_VERSION', 'UV_THREADPOOL_SIZE',
	'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_SSH_COMMAND',
	'DBUS_SESSION_BUS_ADDRESS', 'DBUS_SYSTEM_BUS_ADDRESS', 'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'GPG_AGENT_INFO',
	'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY',
	'INVOCATION_ID', 'JOURNAL_STREAM', 'SYSTEMD_EXEC_PID', 'MANAGERPID', 'NOTIFY_SOCKET', 'WATCHDOG_PID', 'WATCHDOG_USEC',
	'CLAUDE_RUNNER', 'CLAUDE_RUNNER_TOKEN', 'CLAUDE_BIN', 'BUILD_RUNNER_SOCKET', 'BUILD_RUNNER_DIR', 'BUILD_CTL_SOCKET',
	// Windows: the user's own folders and system settings, and the container's Claude profile folder (a Linux path here)
	'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE',
	'COMPUTERNAME', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'OS', 'PROGRAMDATA', 'ALLUSERSPROFILE', 'PUBLIC',
	'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432',
	'NUMBER_OF_PROCESSORS', 'PSMODULEPATH', 'DRIVERDATA', 'LOGONSERVER', 'SESSIONNAME',
	'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH'
]);
const DENY_PREFIX = ['LD_', 'PYTHON', 'LC_', 'XDG_', 'NPM_', 'COREPACK_', 'DOCKER_', 'BUN_', 'LISTEN_', 'GCONV_', 'MALLOC_', 'PROCESSOR_'];
const ENDS = new Set(['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGKILL']);
const OTHER = new Set(['SIGUSR1', 'SIGUSR2', 'SIGCONT', 'SIGSTOP', 'SIGTSTP', 'SIGWINCH']);

export const denied = (name) => { const u = String(name).toUpperCase(); return DENY.has(u) || DENY_PREFIX.some((p) => u.startsWith(p)); };

// the runner's own environment with the client's laid over it (names compared case-insensitively, as Windows does)
export function childEnv(clientEnv, base = process.env) {
	const env = {}, byUpper = new Map();
	for (const [k, v] of Object.entries(base)) { if (typeof v !== 'string') continue; env[k] = v; byUpper.set(k.toUpperCase(), k); }
	for (const [k, v] of Object.entries(clientEnv || {})) {
		if (typeof k !== 'string' || !k || k.includes('=') || k.includes('\0') || denied(k)) continue;
		const had = byUpper.get(k.toUpperCase()); if (had !== undefined) delete env[had];
		if (v === null) { byUpper.delete(k.toUpperCase()); continue; }
		if (typeof v !== 'string' || v.includes('\0')) { if (had !== undefined) env[had] = base[had]; continue; }
		env[k] = v; byUpper.set(k.toUpperCase(), k);
	}
	env.BUILD_RUNNER_DIR = RUNNER_DIR; // always the runner's own (a client may not set it: it is in DENY)
	return env;
}

export function check(h) {
	if (!h || typeof h !== 'object' || Array.isArray(h)) return 'header must be a JSON object';
	if ((h.v ?? 1) !== 1) return 'unsupported protocol version';
	const a = h.args ?? [];
	if (!Array.isArray(a) || !a.every((x) => typeof x === 'string' && !x.includes('\0'))) return 'args must be a list of strings';
	if (h.cwd != null && typeof h.cwd !== 'string') return 'cwd must be a string';
	if (h.env != null && (typeof h.env !== 'object' || Array.isArray(h.env))) return 'env must be an object';
	if (h.pty != null) return 'this runner has no terminal support (pty): not available in Windows host mode';
	return null;
}

const frame = (kind, payload = '') => {
	const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
	const head = Buffer.alloc(5); head.write(kind, 0, 'latin1'); head.writeUInt32BE(body.length, 1);
	return Buffer.concat([head, body]);
};
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const tokenOk = (got, want) => typeof got === 'string' && got.length > 0 && crypto.timingSafeEqual(digest(got), digest(want));
const short = (args, n = 200) => { const s = args.map((a) => (!a || /\s/.test(a) ? JSON.stringify(a) : a)).join(' '); return s.length <= n ? s : s.slice(0, n) + '…'; };

// end a process and everything it started: taskkill /T /F on Windows, the process group on Linux/macOS (spawned detached)
function endTree(pid, name = 'SIGTERM') {
	if (!pid) return;
	if (WIN) { execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {}); return; }
	try { process.kill(-pid, name); } catch { try { process.kill(pid, name); } catch {} }
}

export class Runner {
	constructor({ bin, token, home = os.homedir(), killGraceMs = 5000, log = (m) => console.error(`build-runner: ${m}`) }) {
		Object.assign(this, { bin, token, home, killGraceMs, log });
		this.seq = 0; this.live = new Set();
	}

	handle(sock) {
		const cid = ++this.seq;
		sock.setNoDelay(true); sock.setKeepAlive(true, 30_000);
		let authed = false, buf = Buffer.alloc(0), hdr = null, child = null, done = false, gone = false, killedWith = null, stdinOpen = true;
		const send = (b) => { if (!sock.destroyed && sock.writable) return sock.write(b); return true; };
		const refuse = (error) => { if (!done) { done = true; send(frame('F', JSON.stringify({ error }))); sock.end(); } };
		let graceTimer = null;
		const kill = (name) => {
			if (!child || child.exitCode !== null || child.signalCode !== null) return;
			if (!ENDS.has(name)) { if (!WIN && OTHER.has(name)) try { process.kill(-child.pid, name); } catch {} return; }
			killedWith ||= name;
			if (!WIN || name === 'SIGKILL') return endTree(child.pid, WIN ? undefined : name);
			// Windows: EOF first, so claude can write its last transcript line; the tree goes after the grace
			if (stdinOpen) { stdinOpen = false; try { child.stdin.end(); } catch {} }
			if (!graceTimer) { const c = child; graceTimer = setTimeout(() => endTree(c.pid), this.killGraceMs); graceTimer.unref(); c.once('exit', () => clearTimeout(graceTimer)); }
		};
		const onFrame = (kind, body) => {
			if (kind === 'I') { if (stdinOpen && child?.stdin.writable) child.stdin.write(body); }
			else if (kind === 'E') { if (stdinOpen) { stdinOpen = false; child?.stdin.end(); } }
			else if (kind === 'K') kill(body.toString());
			// 'W' (window size) means nothing without a terminal
		};
		const hangup = () => {
			if (gone) return; gone = true;
			if (!child || done) return;
			if (stdinOpen) { stdinOpen = false; try { child.stdin.end(); } catch {} }
			const t = setTimeout(() => kill('SIGKILL'), this.killGraceMs); t.unref();
			child.once('exit', () => clearTimeout(t));
		};
		sock.on('error', () => {}); // a reset is a hangup; 'close' follows
		sock.on('close', hangup);
		sock.on('data', (d) => {
			buf = buf.length ? Buffer.concat([buf, d]) : d;
			if (!hdr) {
				// the token is the header's second field ({"v":1,"token":...}, lib/runner.mjs): check it before reading the rest
				if (!authed) {
					const head = buf.subarray(0, 256).toString('latin1'), m = /^\{"v":1,"token":"([0-9A-Za-z_-]{1,200})"/.exec(head);
					if (m) { if (!tokenOk(m[1], this.token)) { this.log(`#${cid} refused: wrong token from ${sock.remoteAddress}`); return refuse('wrong or missing runner token'); } authed = true; }
					else if (buf.length >= 256 || !'{"v":1,"token":"'.startsWith(head.slice(0, 16))) { this.log(`#${cid} refused: no token from ${sock.remoteAddress}`); return refuse('wrong or missing runner token'); }
					else return; // too short to tell yet
				}
				const nl = buf.indexOf(10);
				if (nl < 0) { if (buf.length > HEADER_MAX) refuse('header too large'); return; }
				let h; try { h = JSON.parse(buf.subarray(0, nl).toString('utf8')); } catch { return refuse('bad header (not JSON)'); }
				buf = buf.subarray(nl + 1);
				if (!tokenOk(h?.token, this.token)) { this.log(`#${cid} refused: wrong or missing token from ${sock.remoteAddress}`); return refuse('wrong or missing runner token'); }
				const err = check(h); if (err) { this.log(`#${cid} refused: ${err}`); return refuse(err); }
				hdr = h;
				child = this.start(cid, hdr, send, refuse, sock, () => killedWith, () => { done = true; });
				if (!child) return;
			}
			while (buf.length >= 5) {
				const n = buf.readUInt32BE(1);
				if (n > FRAME_MAX) { sock.destroy(); return; }
				if (buf.length < 5 + n) break;
				const kind = String.fromCharCode(buf[0]), body = buf.subarray(5, 5 + n);
				buf = buf.subarray(5 + n);
				onFrame(kind, body);
			}
		});
	}

	start(cid, hdr, send, refuse, sock, killedWith, finished) {
		const cwd = hdr.cwd || this.home;
		if (!path.isAbsolute(cwd) || !isDir(cwd)) { this.log(`#${cid} refused: cwd ${cwd} does not exist here`); refuse(`working directory does not exist on the host: ${cwd}`); return null; }
		if (/\.(cmd|bat|ps1)$/i.test(this.bin)) { refuse(`claude must be the claude.exe from the native installer, not ${this.bin}`); return null; }
		if (!isFile(this.bin)) { this.log(`#${cid} refused: ${this.bin} is missing`); refuse(`claude not found on the host: ${this.bin} (install Claude Code for Windows, or pass --claude-bin)`); return null; }
		const args = hdr.args || [];
		let child;
		try { child = spawn(this.bin, args, { cwd, env: childEnv(hdr.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !WIN }); }
		catch (e) { refuse(`could not start claude: ${e.message}`); return null; }
		let started = false;
		child.on('error', (e) => { if (!started) { this.log(`#${cid} spawn failed: ${e.message}`); refuse(`could not start claude: ${e.message}`); } });
		child.stdin.on('error', () => {}); // claude gone: writes are dropped, like the Linux runner
		child.on('spawn', () => {
			started = true; this.live.add(child);
			const t0 = Date.now();
			this.log(`#${cid} spawn pid=${child.pid} cwd=${cwd} args=${short(args)} (live ${this.live.size})`);
			send(frame('P', JSON.stringify({ pid: child.pid, proto: PROTO })));
			const pipes = [[child.stdout, 'O'], [child.stderr, 'R']].map(([s, k]) => new Promise((res) => {
				s.on('data', (d) => { if (!send(frame(k, d))) { s.pause(); sock.once('drain', () => s.resume()); } });
				s.on('end', res); s.on('error', res); s.on('close', res);
			}));
			child.once('exit', async (code, signal) => {
				// all output before X; pipes a grandchild still holds open are cut off after PIPE_GRACE_MS
				await Promise.race([Promise.all(pipes), new Promise((r) => setTimeout(r, PIPE_GRACE_MS))]);
				const k = killedWith();
				const x = signal ? { code: null, signal } : k && code !== 0 ? { code: null, signal: k } : { code, signal: null };
				this.live.delete(child); finished();
				send(frame('X', JSON.stringify(x))); sock.end();
				this.log(`#${cid} exit pid=${child.pid} code=${x.code} signal=${x.signal} ${((Date.now() - t0) / 1000).toFixed(1)}s (live ${this.live.size})`);
			});
		});
		return child;
	}

	stopAll() { for (const c of this.live) endTree(c.pid, 'SIGTERM'); }
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

// the token file: read it, or make it (32 random bytes, hex) readable by this user only
export function loadToken(file) {
	try { const t = fs.readFileSync(file, 'utf8').trim(); if (t) return t; } catch {}
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const t = crypto.randomBytes(32).toString('hex');
	fs.writeFileSync(file, t + '\n', { mode: 0o600 }); // on Windows the mode is ignored: the user folder's own permissions apply
	return t;
}

function parseArgs(argv) {
	const home = os.homedir(), o = {
		port: Number(process.env.BUILD_RUNNER_PORT) || 7339, bind: '127.0.0.1',
		tokenFile: path.join(home, '.build-runner', 'token'),
		claudeBin: process.env.CLAUDE_BIN || path.join(home, '.local', 'bin', WIN ? 'claude.exe' : 'claude'),
		home, killGrace: 5, log: '', expectVersion: ''
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i], v = () => argv[++i];
		if (a === '--port') o.port = Number(v());
		else if (a === '--bind') o.bind = v();
		else if (a === '--token-file') o.tokenFile = v();
		else if (a === '--claude-bin') o.claudeBin = v();
		else if (a === '--home') o.home = v();
		else if (a === '--kill-grace') o.killGrace = Number(v());
		else if (a === '--log') o.log = v();
		else if (a === '--expect-version') o.expectVersion = v();
		else if (a === '-h' || a === '--help') { console.log('build-runner.mjs [--port 7339] [--bind 127.0.0.1] [--token-file F] [--claude-bin claude.exe] [--home DIR] [--kill-grace S] [--log FILE] [--expect-version X.Y.Z]'); process.exit(0); }
		else { console.error(`build-runner: unknown option ${a}`); process.exit(2); }
	}
	return o;
}

// -1, 0, 1 for two x.y.z versions; 0 when either is missing
export function cmpVer(a, b) {
	const x = (/^(\d+)\.(\d+)\.(\d+)/.exec(String(a || '')) || []).slice(1).map(Number), y = (/^(\d+)\.(\d+)\.(\d+)/.exec(String(b || '')) || []).slice(1).map(Number);
	if (x.length !== 3 || y.length !== 3) return 0;
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
	return 0;
}

async function main() {
	const o = parseArgs(process.argv.slice(2));
	if (o.log) try { if (fs.statSync(o.log).size > 5 << 20) fs.renameSync(o.log, o.log + '.old'); } catch {} // one old log kept
	const logStream = o.log ? fs.createWriteStream(o.log, { flags: 'a' }) : null;
	const log = (m) => { const line = `${new Date().toISOString()} build-runner: ${m}`; console.error(line); logStream?.write(line + '\n'); };
	const token = loadToken(o.tokenFile);
	const runner = new Runner({ bin: o.claudeBin, token, home: o.home, killGraceMs: o.killGrace * 1000, log });
	execFile(o.claudeBin, ['--version'], { timeout: 30_000, windowsHide: true }, (e, out) => {
		if (e) return log(`warning: ${o.claudeBin} --version failed: ${e.message}`);
		const have = (/\d+\.\d+\.\d+/.exec(out) || [''])[0];
		log(`claude ${have} at ${o.claudeBin}`);
		// --expect-version is the image's claude at install time (install.ps1). Newer here is fine: claude.exe updates itself and keeps old flags
		// working. Older is the risky pairing (the SDK may pass a flag it does not know). build itself checks again on every boot (lib/claude-version.mjs).
		const c = cmpVer(have, o.expectVersion);
		if (c > 0) log(`claude ${have} is newer than the ${o.expectVersion} build's image ships: fine`);
		else if (c < 0) log(`warning: claude ${have} is older than the ${o.expectVersion} build's image expects; chats may fail to start. Run "claude update" in PowerShell.`);
	});
	const server = net.createServer((s) => runner.handle(s));
	server.on('error', (e) => { log(`cannot listen on ${o.bind}:${o.port}: ${e.message}`); process.exit(1); });
	server.listen(o.port, o.bind, () => log(`listening on ${o.bind}:${server.address().port} (token ${o.tokenFile})`));
	const stop = () => { log('stopping'); server.close(); runner.stopAll(); setTimeout(() => process.exit(0), 500); };
	process.on('SIGINT', stop); process.on('SIGTERM', stop); if (WIN) process.on('SIGBREAK', stop);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
