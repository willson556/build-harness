// Helpers for tests of "is this the live service": a throwaway server started under a chosen env, a notify stub on PATH that
// records its argv, and two module probes (the board's and the voice page's push senders) run in their own process.
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
export const APP = path.join(here, '../..');

export const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

// a directory with a `notify` that appends one block per call (each argument on a line, then "--") to <dir>/calls
export function notifyStub() {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'envprobe-'));
	mkdirSync(path.join(dir, 'bin'));
	writeFileSync(path.join(dir, 'bin/notify'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done >> "${dir}/calls"\necho -- >> "${dir}/calls"\n`);
	chmodSync(path.join(dir, 'bin/notify'), 0o755);
	return { dir, bin: path.join(dir, 'bin'), calls: () => (existsSync(path.join(dir, 'calls')) ? readFileSync(path.join(dir, 'calls'), 'utf8').split('\n--\n').filter(Boolean).map((c) => c.replace(/\n--\n?$/, '').split('\n')) : []), rm: () => rmSync(dir, { recursive: true, force: true }) };
}

// env for a child: this process's, minus everything that says "live service" or "inside node --test", plus `extra`
export function cleanEnv(extra = {}) {
	const env = { ...process.env };
	for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT', 'PORT', 'SHARE_PORT', 'BUILD_CTL_SOCKET', 'BUILD_PROGRESS', 'NODE_TEST_CONTEXT', 'RESTRICT_CWD', 'BUILD_TEST_INSTANCE', 'BUILD_LIVE', 'SHARED_PROMPT_LINK', 'BOARD_NOTIFY', 'VOICE_NOTIFY', 'SHARE_NOTIFY', 'NOTIFY_CMD', 'NTFY_URL', 'NTFY_TOKEN']) delete env[k];
	for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_CODE_')) delete env[k]; // this session's ids and sockets
	// the live unit's job settings: JOBS_DIR is the real jobs folder, JOBS_CLOCK=systemd the real units (a test server rewrote the live
	// build-job@.service with its /tmp DATA_DIR on 2026-12-01 and every job failed for 1.5 h)
	for (const k of Object.keys(env)) if (k.startsWith('JOBS_') || k.startsWith('CJOB_') || k === 'NAS_PROBE') delete env[k];
	return { ...env, ...extra };
}

// Start server.mjs on a fresh DATA_DIR with one project folder "proj" and an empty profile dir. `env(D)` adds to the base env.
export async function startServer({ env = () => ({}), stub } = {}) {
	const D = mkdtempSync('/tmp/build-test-envp-'); for (const d of ['data', 'scratch', 'claude', 'projects/proj']) mkdirSync(path.join(D, d), { recursive: true });
	const port = await freePort(), sharePort = await freePort();
	const srv = spawn('node', [path.join(APP, 'server.mjs')], { env: cleanEnv({ PORT: String(port), HOST: '127.0.0.1', SHARE_PORT: String(sharePort), DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/projects`, ACCOUNTS: `personal:${D}/claude`, BUILD_CTL_SOCKET: `${D}/ctl.sock`, BOARD_TRIAGE: 'rules', THOUGHT_CONCIERGE: '0', JOBS_DRYRUN: '1', SEARCH_WARM: '0', ...(stub ? { PATH: `${stub.bin}:${process.env.PATH}` } : {}), ...env(D) }), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	const group = (sig) => { try { process.kill(-srv.pid, sig); } catch {} };
	let log = ''; srv.stdout.on('data', (c) => (log += c)); srv.stderr.on('data', (c) => (log += c));
	await new Promise((r) => { const t = setTimeout(r, 15000); const f = () => { if (/build on /.test(log)) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); srv.once('exit', r); f(); });
	const call = (method, p, body, port2 = port) => new Promise((resolve) => { const r = http.request({ host: '127.0.0.1', port: port2, path: p, method, headers: { 'content-type': 'application/json' } }, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch {} resolve({ status: res.statusCode, body: s, json: j }); }); }); r.on('error', (e) => resolve({ status: 0, body: e.code })); r.end(body === undefined ? undefined : JSON.stringify(body)); });
	return { D, port, sharePort, log: () => log, call, share: (p, body) => call('POST', p, body, sharePort), stop: () => { group('SIGKILL'); rmSync(D, { recursive: true, force: true }); } };
}

// Run a probe in its own process (not under node --test unless `env` puts NODE_TEST_CONTEXT back) and return what notify saw.
// `expect` = how many notify calls the stub should hold in total once this one is done: wait for them (the stub is a detached
// shell, so it can land after the probe exits); 0 = expect nothing new, so give a stray call a short moment to show up.
export const settled = async (stub, expect) => {
	if (!expect) return new Promise((r) => setTimeout(r, 500)); // nothing may arrive: give a stray send its old window (the suite runs files at once)
	for (const end = Date.now() + 5000; stub.calls().length < expect && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
	await new Promise((r) => setTimeout(r, 30)); // a second, unexpected call would follow right behind
};
export function probe(which, env, stub, expect = 0) {
	return new Promise((resolve) => execFile('node', [path.join(here, 'probe-push.mjs'), which], { env: cleanEnv({ PATH: `${stub.bin}:${process.env.PATH}`, ...env }), timeout: 20000 }, (err, out) => settled(stub, expect).then(() => resolve({ err, out }))));
}
