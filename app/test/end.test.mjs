// lib/end.mjs: a test script ends with its exit code WITHOUT process.exit() (which can deadlock on Node 26.13) when nothing is left
// open, and when a server or a child process is left open (they are unref'd); a ref'd timer still holding it ends through the
// failsafe, which says so and keeps the code. Each case is a real child script that wraps process.exit() to tell whether it ran.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';

const END = path.join(import.meta.dirname, 'lib', 'end.mjs');
const script = (body, code) => `const real = process.exit; process.exit = (c) => { console.log('process.exit called'); real(c); };
const { end } = await import(${JSON.stringify(END)});
${body}
console.log('verdict'); end(${code});`;
function run(body, code, env = {}) {
	return new Promise((res) => {
		const t0 = Date.now();
		const c = spawn(process.execPath, ['--input-type=module', '-e', script(body, code)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
		let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
		const dl = setTimeout(() => c.kill('SIGKILL'), 15000); /* a hang fails the test instead of the file */
		c.on('close', (code, sig) => { clearTimeout(dl); res({ code, sig, out, ms: Date.now() - t0 }); });
	});
}
const opts = { timeout: 20000 };

test('nothing left open: the exit code, at once, without process.exit()', opts, async () => {
	const [r0, r1] = await Promise.all([run('', 0), run('', 1)]);
	assert.equal(r0.code, 0, r0.out); assert.equal(r1.code, 1, r1.out);
	for (const r of [r0, r1]) { assert.match(r.out, /verdict/); assert.doesNotMatch(r.out, /process\.exit called/); assert.ok(r.ms < 5000, `${r.ms} ms`); }
});

test('a server and a child process left open are unref\'d: the exit code, at once, without process.exit()', opts, async () => {
	const r = await run(`const s = (await import('node:net')).createServer(); await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
const ch = (await import('node:child_process')).spawn('sleep', ['30'], { stdio: 'ignore' }); console.log('child ' + ch.pid);`, 1);
	const pid = Number((r.out.match(/child (\d+)/) || [])[1]);
	try { process.kill(pid, 'SIGKILL'); } catch {} /* left running, as process.exit() left it: the smoke runner kills a check's leftovers */
	assert.equal(r.code, 1, r.out); assert.doesNotMatch(r.out, /process\.exit called/); assert.ok(r.ms < 5000, `${r.ms} ms`);
});

test('a ref\'d timer still holding it: the failsafe names it and ends it with process.exit(), keeping the code', opts, async () => {
	const r = await run(`setInterval(() => {}, 1000);`, 1, { END_FAILSAFE_MS: '300' });
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /end: the script was still running 300 ms after its end \(open: [^)]+\); ending it with process\.exit\(\)/);
	assert.match(r.out, /open: Timeout\)/, 'it names the timer');
	assert.match(r.out, /process\.exit called/);
});

test('output still draining into a slow reader is not cut short: the failsafe waits while only writes are left', opts, async () => {
	const N = 200000;
	const r = await new Promise((res) => {
		const c = spawn(process.execPath, ['--input-type=module', '-e', script(`for (let i = 0; i < ${N}; i++) console.log('line ' + i);`, 0)], { env: { ...process.env, END_FAILSAFE_MS: '300' }, stdio: ['ignore', 'pipe', 'pipe'] });
		let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
		c.stdout.pause(); setTimeout(() => c.stdout.resume(), 1500); /* the reader falls 1.5 s behind: about five failsafe rounds */
		const dl = setTimeout(() => c.kill('SIGKILL'), 15000);
		c.on('close', (code) => { clearTimeout(dl); res({ code, out }); });
	});
	assert.equal(r.code, 0, r.out.slice(-300));
	assert.doesNotMatch(r.out, /end: the script was still running|process\.exit called/);
	assert.equal(r.out.split('\n').filter((l) => l.startsWith('line ')).length, N, 'every line arrived');
});
