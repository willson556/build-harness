// test/smoke-run.mjs over tiny fake checks (no browser): ordered output, exit code, failure lines, the timeout kill that leaves nothing
// running (a child in the check's group and one in a group of its own with an EMPTY environment, as Playwright starts Chromium),
// start order (longest first, list order with one job), SMOKE_JOBS=1 vs several at once, a port argument, SIGTERM.
// No fixed sleeps: the fakes that must overlap wait for each other, everything else waits on files and exits; every run has a deadline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RUNNER = path.join(import.meta.dirname, 'smoke-run.mjs');
const T = mkdtempSync(path.join(os.tmpdir(), 'smoke-run-test-'));
test.after(() => rmSync(T, { recursive: true, force: true }));
const DEADLINE = 20000;

const js = (code) => ['node', '-e', code];
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
// a check that logs "start|end name" to the file named in LOGF; with `other` it first waits (up to 5 s) for that check's start line
const timed = (name, secs, other) => ({ name, secs, argv: js(`const f=require('fs');const L=()=>f.readFileSync(process.env.LOGF,'utf8');f.appendFileSync(process.env.LOGF,'start ${name}\\n');
const fin=()=>{f.appendFileSync(process.env.LOGF,'end ${name}\\n');console.log('ok  inner');console.log('${name} done')};
const other=${JSON.stringify(other || '')};if(!other)setTimeout(fin,20);else{const end=Date.now()+5000;(function w(){if(L().includes('start '+other+'\\n')||Date.now()>end)fin();else setTimeout(w,10)})()}`) });

// the runner over a check list; the deadline kills a runner that hangs, so a broken timeout kill fails the test instead of hanging the file
function start(tag, checks, env = {}) {
	const list = path.join(T, tag + '.json'), logf = path.join(T, tag + '.log');
	writeFileSync(list, JSON.stringify(checks)); writeFileSync(logf, '');
	const c = spawn('node', [RUNNER], { env: { ...process.env, SMOKE_CHECKS: list, LOGF: logf, SMOKE_TMP: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
	let out = '', so = ''; c.stdout.on('data', (d) => { out += d; so += d; }); c.stderr.on('data', (d) => (out += d)); /* so: stdout alone */
	const done = new Promise((res) => {
		const dl = setTimeout(() => { out += '\n[test deadline: runner killed]'; c.kill('SIGKILL'); }, DEADLINE);
		c.on('close', (code, sig) => { clearTimeout(dl); res({ code, sig, out, so, log: readFileSync(logf, 'utf8').trim().split('\n').filter(Boolean) }); });
	});
	return { child: c, done };
}
const run = (tag, checks, env) => start(tag, checks, env).done;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (pid) => { const end = Date.now() + 5000; while (alive(pid) && Date.now() < end) await nap(20); return !alive(pid); };
/* waits for content, not only the file: a file read between its writer's open and write is empty */
const has = (f) => existsSync(f) && readFileSync(f, 'utf8');
const waitFile = async (f) => { const end = Date.now() + 10000; while (!has(f) && Date.now() < end) await nap(20); return has(f); };

const pidFile = (n) => path.join(T, n);
// a child in the check's group, and one in a group of its own whose environment is EMPTY (Chromium wipes its environ: no SMOKE_TMP in it)
const hang = { name: 'hang', argv: js(`const {spawn}=require('child_process'),fs=require('fs');
const a=spawn('sleep',['60'],{stdio:'ignore'});const b=spawn('sleep',['60'],{stdio:'ignore',detached:true,env:{PATH:process.env.PATH}});
fs.writeFileSync(process.env.PIDS_HANG+'.tmp',process.env.SMOKE_TMP);fs.writeFileSync(process.env.PIDS_HANG,a.pid+' '+b.pid);console.log('hang started');setInterval(()=>{},1000)`) };
/* the run's scratch folder: the parent of the check's own SMOKE_TMP, which the hang fake writes next to its pid file */
const runTmp = async (pids) => path.dirname(await waitFile(pidFile(pids) + '.tmp'));
const leaver = { name: 'leaver', argv: js(`const {spawn}=require('child_process'),fs=require('fs');
const a=spawn('sleep',['60'],{stdio:'ignore'});a.unref();fs.writeFileSync(process.env.PIDS_LEAVER,String(a.pid));console.log('leaver passed')`) };
const many = js(`for(let i=1;i<=40;i++)console.log('L'+i);console.log('ok  skipped');process.exit(1)`);
const mixed = [
	timed('slow', 5),
	{ name: 'fails', argv: js(`console.log('ok  one');console.log('FAIL two  · detail');console.log('ok  three');process.exit(1)`) },
	{ name: 'passes', argv: js(`console.log('ok  a');console.log('all passed')`) },
	{ name: 'many', argv: many },
	{ name: 'port', port: true, argv: js(`const s=require('net').createServer();s.listen(Number(process.argv.at(-1)),'127.0.0.1',()=>{console.log('bound '+s.address().port);s.close()})`) },
];
/* the default timeout here: only the lists below with a hanging check use 1 s, so a slow node start cannot time out an honest fake */
const A = run('mixed', mixed, { SMOKE_JOBS: '4' });
const HL = run('hangleave', [hang, leaver, timed('after', 1)], { SMOKE_JOBS: '4', SMOKE_TIMEOUT_S: '1', PIDS_HANG: pidFile('hang.pids'), PIDS_LEAVER: pidFile('leaver.pid') });
const H = run('hangonly', [hang], { SMOKE_JOBS: '2', SMOKE_TIMEOUT_S: '1', PIDS_HANG: pidFile('hang2.pids') });
const abc = [timed('a', 1), timed('b', 50), timed('c', 20)];
/* in the two-job run the two longest wait for each other, so "both start before either ends" does not depend on how fast each node starts */
const O1 = run('one', abc, { SMOKE_JOBS: '1' }), O2 = run('two', [timed('a', 1), timed('b', 50, 'c'), timed('c', 20, 'b')], { SMOKE_JOBS: '2' });
const S = run('serial', [timed('p1', 5), { ...timed('ser', 99), serial: true }, timed('p2', 1)], { SMOKE_JOBS: '4' });
const V = run('overlap', [timed('s1', 0, 's2'), timed('s2', 0, 's1')], { SMOKE_JOBS: '2' });
const V1 = run('overlap1', [timed('s1'), timed('s2')], { SMOKE_JOBS: '1' });

const opts = { timeout: 30000 };
test('blocks come in list order with times, the failure lines and the last line', opts, async () => {
	const { out } = await A;
	const heads = [...out.matchAll(/^== (\S+) \(\d+\.\d s\)$/gm)].map((m) => m[1]);
	assert.deepEqual(heads, ['slow', 'fails', 'passes', 'many', 'port']);
	assert.match(out, /== slow \([\d.]+ s\)\nslow done\n/, 'a passing check shows its last line only');
	assert.match(out, /== fails \([\d.]+ s\)\nFAIL two {2}· detail\nFAILED: fails\n/, 'a failing one shows its non-ok lines, then FAILED');
	assert.doesNotMatch(out, /^ok /m);
	assert.match(out, /== passes \([\d.]+ s\)\nall passed\n== many/);
	assert.match(out, /^total: /m);
	assert.equal(out.trim().split('\n').pop(), 'smoke: FAILED');
});
test('a failing check shows its last 25 lines only', opts, async () => {
	const { out } = await A;
	assert.match(out, /\nL16\nL17\n/); assert.match(out, /\nL40\nFAILED: many\n/); assert.doesNotMatch(out, /\nL15\n/);
});
test('a check marked port gets a free port as its last argument', opts, async () => {
	const { out } = await A;
	assert.match(out, /== port \([\d.]+ s\)\nbound [1-9]\d*\n/);
});
test('exit code: 1 when any check failed, 0 when all passed', opts, async () => {
	assert.equal((await A).code, 1);
	const ok = await run('ok', [timed('x', 1)], { SMOKE_JOBS: '2' });
	assert.equal(ok.code, 0); assert.equal(ok.out.trim().split('\n').pop(), 'smoke: all passed');
});
test('a hanging check is killed after SMOKE_TIMEOUT_S with everything it started', opts, async () => {
	const { out } = await HL;
	assert.match(out, /== hang \([\d.]+ s\)\nhang started\ntimed out after 1 s\nFAILED: hang\n/);
	const [a, b] = (await waitFile(pidFile('hang.pids'))).split(' ').map(Number);
	assert.ok(await gone(a), 'child in the check group is gone');
	assert.ok(await gone(b), 'child in a group of its own, with an empty environment, is gone');
});
test('a timeout alone is a failure: exit 1, smoke: FAILED', opts, async () => {
	const { code, out } = await H;
	assert.equal(code, 1); assert.match(out, /timed out after 1 s\nFAILED: hang\n/); assert.equal(out.trim().split('\n').pop(), 'smoke: FAILED');
	const [a, b] = (await waitFile(pidFile('hang2.pids'))).split(' ').map(Number);
	assert.ok(await gone(a)); assert.ok(await gone(b));
});
test('a passing check that leaves a child behind does not leave it running', opts, async () => {
	const { out } = await HL;
	assert.match(out, /== leaver \([\d.]+ s\)\nleaver passed\n/);
	assert.ok(await gone(Number(await waitFile(pidFile('leaver.pid')))));
});
test('start order: longest first with several jobs, list order with one', opts, async () => {
	assert.deepEqual((await O1).log, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
	const l = (await O2).log;
	assert.deepEqual(l.slice(0, 2).sort(), ['start b', 'start c'], 'the two longest start first');
	assert.ok(l.indexOf('start a') > l.findIndex((x) => x.startsWith('end ')), 'the shortest starts when one has ended');
});
test('a serial check runs alone after the batch and still prints in its list place', opts, async () => {
	const { code, out, log } = await S; assert.equal(code, 0, out);
	assert.deepEqual([...out.matchAll(/^== (\S+) /gm)].map((m) => m[1]), ['p1', 'ser', 'p2']);
	assert.ok(log.indexOf('start ser') > log.indexOf('end p1') && log.indexOf('start ser') > log.indexOf('end p2'));
});
test('SMOKE_JOBS=2 overlaps (each waits for the other to start), SMOKE_JOBS=1 does not', opts, async () => {
	const v = await V; assert.equal(v.code, 0, v.out);
	assert.deepEqual(v.log.slice(0, 2).sort(), ['start s1', 'start s2']);
	assert.deepEqual((await V1).log, ['start s1', 'end s1', 'start s2', 'end s2']);
});
test('each check gets its own scratch folder, removed at the end', opts, async () => {
	const r = await run('tmp', [{ name: 't1', argv: js(`console.log(process.env.SMOKE_TMP)`) }, { name: 't2', argv: js(`console.log(process.env.SMOKE_TMP)`) }], { SMOKE_JOBS: '2' });
	const dirs = [...r.out.matchAll(/^(\/\S+smoke-\S+)$/gm)].map((m) => m[1]);
	assert.equal(dirs.length, 2); assert.notEqual(dirs[0], dirs[1]);
	assert.ok(dirs.every((d) => !existsSync(d)));
});
test('SIGTERM: the runner ends killed by SIGTERM (a shell shows 143), everything the checks started is gone, the scratch folder removed', opts, async () => {
	const { child, done } = start('term', [hang], { SMOKE_JOBS: '2', SMOKE_TIMEOUT_S: '100', PIDS_HANG: pidFile('hang3.pids') });
	const [a, b] = (await waitFile(pidFile('hang3.pids'))).split(' ').map(Number), tmp = await runTmp('hang3.pids');
	assert.ok(existsSync(tmp), 'the scratch folder exists while the run is on');
	child.kill('SIGTERM');
	const { code, sig, out } = await done;
	assert.equal(sig, 'SIGTERM', `code ${code}, out: ${out}`);
	assert.ok(await gone(a)); assert.ok(await gone(b));
	assert.ok(!existsSync(tmp), 'scratch folder removed');
});
test('as PID 1 of a PID namespace (a container entry point), SIGTERM still ends the runner, with 143', opts, async (t) => {
	/* --kill-child: if the runner ever stops ending on SIGTERM, the deadline's SIGKILL of unshare takes the runner (and its namespace) too */
	const U = ['--user', '--map-root-user', '--pid', '--fork', '--kill-child', '--mount', '--mount-proc'];
	if (spawnSync('unshare', [...U, 'true']).status !== 0) { t.skip('unshare cannot make a PID namespace here'); return; }
	const list = path.join(T, 'pid1.json'), pids = pidFile('hang6.pids'), own = path.join(T, 'pid1-tmpdir'); mkdirSync(own);
	writeFileSync(list, JSON.stringify([hang]));
	/* the runner's scratch lands in its own TMPDIR inside T, so even a runner killed by the deadline leaves nothing behind */
	const u = spawn('unshare', [...U, 'sh', '-c', `exec node ${JSON.stringify(RUNNER)}`], { env: { ...process.env, SMOKE_CHECKS: list, SMOKE_TMP: '', SMOKE_TIMEOUT_S: '100', PIDS_HANG: pids, TMPDIR: own }, stdio: ['ignore', 'pipe', 'pipe'] });
	let out = ''; u.stdout.on('data', (d) => (out += d)); u.stderr.on('data', (d) => (out += d));
	const done = new Promise((res) => { const dl = setTimeout(() => u.kill('SIGKILL'), DEADLINE); u.on('close', (code, sig) => { clearTimeout(dl); res({ code, sig }); }); });
	assert.ok(await waitFile(pids), 'the hang check started'); /* its pids are the namespace's own, so they are not used here */
	const kids = (() => { try { return readFileSync(`/proc/${u.pid}/task/${u.pid}/children`, 'utf8'); } catch { return spawnSync('pgrep', ['-P', String(u.pid)], { encoding: 'utf8' }).stdout; } })().trim().split(/\s+/).filter(Boolean).map(Number);
	assert.equal(kids.length, 1, `unshare's child, the runner as PID 1: ${kids}`);
	/* from outside the namespace the runner's handler runs; its own re-raise is then ignored, as for any init, so the exit code must say it.
	   When the init ends, the kernel ends the rest of its namespace, so nothing the check started is left */
	process.kill(kids[0], 'SIGTERM');
	const { code, sig } = await done;
	assert.equal(code, 143, `signal ${sig}, out: ${out}`);
});
test('a reader that goes away (EPIPE, as in `npm run smoke | head`) stops the checks and removes the scratch folder', opts, async () => {
	const go = pidFile('epipe.go');
	const late = { name: 'late', argv: js(`const f=require('fs');(function w(){if(f.existsSync(${JSON.stringify(go)}))console.log('late done');else setTimeout(w,10)})()`) };
	const { child, done } = start('epipe', [late, hang], { SMOKE_JOBS: '2', SMOKE_TIMEOUT_S: '100', PIDS_HANG: pidFile('hang4.pids') });
	const [a, b] = (await waitFile(pidFile('hang4.pids'))).split(' ').map(Number), tmp = await runTmp('hang4.pids');
	child.stdout.destroy(); child.stderr.destroy();
	writeFileSync(go, '1');
	const { code, sig } = await done;
	assert.equal(code, 141, `signal ${sig}`);
	assert.ok(await gone(a)); assert.ok(await gone(b));
	assert.ok(!existsSync(tmp), 'scratch folder removed');
});
test('a stop that lands while a check waits for its port starts nothing: exit 141 at once, not the 15 s failsafe', opts, async () => {
	const go = pidFile('portrace.go'), started = pidFile('portrace.started'), tmpf = pidFile('portrace.tmp');
	const quick = { name: 'quick', argv: js(`const f=require('fs');f.writeFileSync(${JSON.stringify(tmpf)},process.env.SMOKE_TMP);(function w(){if(f.existsSync(${JSON.stringify(go)}))console.log('quick done');else setTimeout(w,10)})()`) };
	const portcheck = { name: 'portcheck', port: true, argv: js(`require('fs').writeFileSync(${JSON.stringify(started)},String(process.pid));setInterval(()=>{},1000)`) };
	/* one job, so the port check comes right after the block whose print hits the gone reader; SMOKE_KEEP keeps the folder, so a check
	   started after the stop could run (and hold the runner until the failsafe) instead of failing on a missing folder. The kept folder
	   lands in this run's own TMPDIR inside T, which test.after removes: nothing here deletes a path read from a file */
	const own = path.join(T, 'portrace-tmpdir'); mkdirSync(own);
	const t0 = Date.now();
	const { child, done } = start('portrace', [quick, portcheck], { SMOKE_JOBS: '1', SMOKE_KEEP: '1', TMPDIR: own });
	/* read, release, then assert: a failed assertion before the release would leave the quick check polling for `go` */
	const got = await waitFile(tmpf);
	child.stdout.destroy(); child.stderr.destroy();
	writeFileSync(go, '1');
	const { code, sig } = await done;
	assert.ok(typeof got === 'string' && got.startsWith(own + '/'), `the run's scratch is inside its own TMPDIR (${got})`);
	assert.equal(code, 141, `signal ${sig}`);
	assert.ok(Date.now() - t0 < 10000, `ended at once (${Date.now() - t0} ms), not by the failsafe`);
	if (has(started)) assert.ok(await gone(Number(readFileSync(started, 'utf8'))), 'a port check that did start is not left running');
});
test('a throw inside the pool (a duplicate check name): exit 1, the verdict is the last line, every check stopped, the scratch folder removed', opts, async () => {
	const pids = 'hang5.pids';
	/* longest first with two jobs: hang takes one, w the other until hang is up; then the two dups run one after the other on w's job,
	   and the second one's folder already exists (EEXIST) */
	const w = { name: 'w', secs: 50, argv: js(`const f=require('fs'),p=${JSON.stringify(pidFile(pids))};(function w(){if(f.existsSync(p)&&f.readFileSync(p,'utf8'))console.log('w done');else setTimeout(w,10)})()`) };
	const dup = { name: 'dup', secs: 1, argv: js(`console.log('dup ok')`) };
	const r = await run('throw', [{ ...hang, secs: 99 }, w, dup, dup], { SMOKE_JOBS: '2', SMOKE_TIMEOUT_S: '100', PIDS_HANG: pidFile(pids) });
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /EEXIST/);
	assert.equal(r.so.trim().split('\n').pop(), 'smoke: FAILED', 'nothing is printed after the verdict');
	const [a, b] = (await waitFile(pidFile(pids))).split(' ').map(Number);
	assert.ok(await gone(a)); assert.ok(await gone(b));
	assert.ok(!existsSync(await runTmp(pids)), 'scratch folder removed');
});
