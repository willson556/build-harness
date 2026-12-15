// lib/jobs-systemd.mjs: the unit files and systemctl calls of JOBS_CLOCK=systemd. A private prefix, a temp unit dir and a fake systemctl: never real units.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { JobUnits, cronToOnCalendar, onCalendarLines, loadAll } from '../lib/jobs-systemd.mjs';
import { checkJob } from '../lib/jobs-builtin.mjs';

function setup() {
	const root = mkdtempSync(path.join(os.tmpdir(), 'build-jobsd-test-'));
	const unitDir = path.join(root, 'units'), calls = path.join(root, 'calls.log'), fake = path.join(root, 'systemctl');
	// is-active answers from a file per unit (active-<unit>): the fake systemd's idea of what is running
	writeFileSync(fake, `#!/bin/sh\necho "$@" >> ${JSON.stringify(calls)}\n[ "$2" = is-active ] && [ ! -e ${JSON.stringify(root)}/active-"$4" ] && exit 3\nexit 0\n`); chmodSync(fake, 0o755);
	const logs = [];
	const u = new JobUnits({ unitDir, prefix: 'tst-job', appDir: '/opt/app', dataDir: '/data/b', jobsDir: '/data/b/jobs', stateDir: path.join(root, 'state'), systemctl: fake, analyze: null, nasProbe: '~/.local/bin/nas-ok', cjobState: '/s/cjob', log: (m) => logs.push(m) });
	return { root, unitDir, u, logs, calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) : []), reset: () => rmSync(calls, { force: true }), done: () => rmSync(root, { recursive: true, force: true }) };
}
const J = (extra = {}) => checkJob('x', { type: 'cmd', command: 'true', runner: 'build', schedule: 'daily', ...extra });
const E = (name, job, extra = {}) => ({ name, job, error: null, paused: false, ...extra });

test('runner key: cjob (default) or build, nothing else', () => {
	assert.equal(checkJob('x', { type: 'cmd', command: 'true' }).runner, 'cjob');
	assert.equal(J().runner, 'build');
	assert.throws(() => checkJob('x', { type: 'cmd', command: 'true', runner: 'cron' }), /runner/);
});

test('cron schedules become OnCalendar lines; systemd ones pass through as written', () => {
	assert.equal(cronToOnCalendar('0 8 * * 1-5'), 'Mon,Tue,Wed,Thu,Fri *-*-* 08:00:00');
	assert.equal(cronToOnCalendar('*/15 * * * *'), '*-*-* *:00,15,30,45:00');
	assert.equal(cronToOnCalendar('30 6 1 6 *'), '*-06-01 06:30:00');
	assert.throws(() => cronToOnCalendar('0 8 1 * 1'), /either/);
	assert.deepEqual(onCalendarLines(J({ schedule: ['Mon..Fri 09:40 America/Los_Angeles', '0 8 * * *', '*:0/15'] })), ['Mon..Fri 09:40 America/Los_Angeles', '*-*-* 08:00:00', '*:0/15']);
});

test('units: template, slice, and one timer per runner = build job with its schedules, Persistent and Unit', async () => {
	const t = setup();
	try {
		await t.u.sync([
			E('a', J({ schedule: ['hourly', 'Sat 10:00 Europe/London'], persistent: false })), E('b', J({ persistent: true })),
			E('c', J({ runner: 'cjob' })), E('manual', J({ schedule: undefined })),
		]);
		assert.deepEqual(readdirSync(t.unitDir).sort(), ['tst-job-a.timer', 'tst-job-b.timer', 'tst-job@.service', 'tst-jobs.slice']);
		const a = readFileSync(path.join(t.unitDir, 'tst-job-a.timer'), 'utf8');
		assert.match(a, /^OnCalendar=hourly$/m); assert.match(a, /^OnCalendar=Sat 10:00 Europe\/London$/m);
		assert.match(a, /^Persistent=false$/m); assert.match(a, /^Unit=tst-job@a\.service$/m); assert.match(a, /WantedBy=timers\.target/);
		assert.match(readFileSync(path.join(t.unitDir, 'tst-job-b.timer'), 'utf8'), /^Persistent=true$/m);
		const svc = readFileSync(path.join(t.unitDir, 'tst-job@.service'), 'utf8');
		for (const re of [/^Type=oneshot$/m, /^Nice=10$/m, /^Slice=tst-jobs\.slice$/m, /^Environment=PATH=%h\/\.local\/bin:\/usr\/local\/bin:\/usr\/bin$/m, /^Environment="DATA_DIR=\/data\/b"$/m, /^Environment="JOBS_DIR=\/data\/b\/jobs"$/m, /^Environment="NAS_PROBE=~\/\.local\/bin\/nas-ok"$/m, /^Environment="CJOB_STATE=\/s\/cjob"$/m, /^ExecStart="\/usr\/bin\/node" "\/opt\/app\/tools\/build-job\.mjs" exec %i$/m]) assert.match(svc, re);
		assert.deepEqual(t.calls(), ['--user daemon-reload', '--user enable --now tst-job-a.timer tst-job-b.timer']);
	} finally { t.done(); }
});

test('sync is idempotent: a second pass writes nothing and calls nothing', async () => {
	const t = setup();
	try {
		const es = [E('a', J()), E('b', J({ enabled: false }))];
		const r1 = await t.u.sync(es);
		assert.equal(r1.written.length, 4); assert.deepEqual(r1.enabled, ['tst-job-a.timer']); assert.deepEqual(r1.disabled, ['tst-job-b.timer']);
		t.reset();
		const r2 = await t.u.sync(es);
		assert.deepEqual(r2, { written: [], removed: [], enabled: [], disabled: [], restarted: [], errors: {} }); assert.deepEqual(t.calls(), []);
	} finally { t.done(); }
});

test('paused and enabled = false disable the timer (the file stays); resume enables it again', async () => {
	const t = setup();
	try {
		await t.u.sync([E('a', J())]); t.reset();
		await t.u.sync([E('a', J(), { paused: true })]);
		assert.deepEqual(t.calls(), ['--user disable --now tst-job-a.timer']); assert.ok(existsSync(path.join(t.unitDir, 'tst-job-a.timer'))); t.reset();
		await t.u.sync([E('a', J())]);
		assert.deepEqual(t.calls(), ['--user enable --now tst-job-a.timer']);
	} finally { t.done(); }
});

test('removals: a job that is gone, paused-for-good via runner change, or lost its schedule loses its timer; foreign units and bad jobs are left alone', async () => {
	const t = setup();
	try {
		mkdirSync(t.unitDir, { recursive: true });
		writeFileSync(path.join(t.unitDir, 'tst-job-mine.timer'), '# somebody else wrote this\n');
		await t.u.sync([E('a', J()), E('b', J()), E('c', J()), E('d', J())]); t.reset();
		await t.u.sync([E('a', J({ runner: 'cjob' })), E('c', J({ schedule: undefined })), E('d', null, { error: 'job.toml: bad' })]);
		assert.deepEqual(readdirSync(t.unitDir).sort(), ['tst-job-d.timer', 'tst-job-mine.timer', 'tst-job@.service', 'tst-jobs.slice']);
		assert.equal(t.calls()[0], '--user disable --now tst-job-a.timer tst-job-b.timer tst-job-c.timer'); assert.equal(t.calls()[1], '--user daemon-reload');
	} finally { t.done(); }
});

test('only: one job is synced, the others untouched', async () => {
	const t = setup();
	try {
		await t.u.sync([E('a', J()), E('b', J())]); t.reset();
		await t.u.sync([], { only: 'a' });
		assert.deepEqual(readdirSync(t.unitDir).filter((f) => f.endsWith('.timer')), ['tst-job-b.timer']);
	} finally { t.done(); }
});

test('a refused schedule (cron with day and weekday) is the job\'s error, logged once, and its old timer is disabled and removed', async () => {
	const t = setup();
	try {
		await t.u.sync([E('b', J())]); t.reset();
		const r = await t.u.sync([E('b', J({ schedule: '0 8 1 * 1' }))]);
		assert.match(r.errors.b, /either/); assert.ok(!existsSync(path.join(t.unitDir, 'tst-job-b.timer'))); assert.equal(t.calls()[0], '--user disable --now tst-job-b.timer');
		await t.u.sync([E('b', J({ schedule: '0 8 1 * 1' }))]);
		assert.equal(t.logs.filter((m) => /b: /.test(m)).length, 1, 'one log line, not one per sync');
	} finally { t.done(); }
});

test('systemd-analyze\'s rejection counts as a refused schedule; its approval (or its absence) does not', async () => {
	const t = setup();
	try {
		const an = path.join(t.root, 'analyze'); writeFileSync(an, '#!/bin/sh\ncase "$2" in *weekly*) echo "Failed to parse calendar specification" >&2; exit 1;; esac\nexit 0\n'); chmodSync(an, 0o755);
		const u = new JobUnits({ ...t.u.cfg, analyze: an });
		const r = await u.sync([E('a', J({ schedule: 'daily' })), E('b', J({ schedule: 'weekly' }))]);
		assert.match(r.errors.b, /systemd rejects the schedule "weekly"/); assert.deepEqual(readdirSync(t.unitDir).filter((f) => f.endsWith('.timer')), ['tst-job-a.timer']);
		const none = new JobUnits({ ...t.u.cfg, analyze: '/nonexistent/analyze' });
		assert.deepEqual((await none.sync([E('b', J({ schedule: 'weekly' }))])).errors, {});
	} finally { t.done(); }
});

test('only a real exit-code rejection counts: a kill by signal or an analyzer that prints nothing is unknown (no verdict, nothing disabled, not cached)', async () => {
	const t = setup();
	try {
		const an = path.join(t.root, 'analyze'), mk = (body) => { writeFileSync(an, `#!/bin/sh\n${body}\n`); chmodSync(an, 0o755); };
		await t.u.sync([E('a', J())]); t.reset();
		for (const body of ['kill -9 $$', 'exit 1']) { // killed by a signal; failed with no message
			mk(body); const u = new JobUnits({ ...t.u.cfg, analyze: an });
			assert.deepEqual((await u.sync([E('a', J())])).errors, {}); assert.ok(existsSync(path.join(t.unitDir, 'tst-job-a.timer'))); assert.equal(u.calChecked.size, 0);
		}
		mk('echo "Failed to parse calendar specification" >&2; exit 1'); const u = new JobUnits({ ...t.u.cfg, analyze: an });
		assert.match((await u.sync([E('a', J())])).errors.a, /systemd rejects/); assert.equal(u.calChecked.size, 1);
	} finally { t.done(); }
});

test('a claude job with runner = build gets a timer like any other', async () => {
	const t = setup();
	try {
		const r = await t.u.sync([E('cl', checkJob('cl', { type: 'claude', prompt: 'p', runner: 'build', schedule: 'daily' }))]);
		assert.deepEqual(r.errors, {}); assert.match(readFileSync(path.join(t.unitDir, 'tst-job-cl.timer'), 'utf8'), /OnCalendar=daily/);
		assert.ok(r.enabled.includes('tst-job-cl.timer'));
	} finally { t.done(); }
});

test('the template unit carries ACCOUNTS when configured (a timer run maps its account without the server)', async () => {
	const t = setup();
	try {
		await t.u.sync([E('cl', J())]); assert.doesNotMatch(readFileSync(path.join(t.unitDir, 'tst-job@.service'), 'utf8'), /ACCOUNTS/);
		const u = new JobUnits({ ...t.u.cfg, accounts: 'personal:,work:/h/.claude-work' }); await u.sync([E('cl', J())]);
		assert.match(readFileSync(path.join(t.unitDir, 'tst-job@.service'), 'utf8'), /Environment="ACCOUNTS=personal:,work:\/h\/\.claude-work"/);
	} finally { t.done(); }
});

test('first build timer of a job paused in cjob: build\'s paused flag is written and the timer stays off (hand edit of runner)', async () => {
	const t = setup(), cj = path.join(t.root, 'cjob'), st = path.join(t.root, 'state');
	mkdirSync(path.join(cj, 'a'), { recursive: true }); writeFileSync(path.join(cj, 'a/paused'), '');
	mkdirSync(path.join(cj, 'b'), { recursive: true }); writeFileSync(path.join(cj, 'b/paused'), ''); mkdirSync(path.join(st, 'b'), { recursive: true }); writeFileSync(path.join(st, 'b/moved_at'), '1\n'); // already moved: build's side decides
	mkdirSync(path.join(cj, 'c'), { recursive: true }); // not paused in cjob
	try {
		const u = new JobUnits({ ...t.u.cfg, cjobState: cj });
		const r = await u.sync([E('a', J()), E('b', J()), E('c', J())]);
		assert.ok(existsSync(path.join(st, 'a/paused'))); assert.ok(!existsSync(path.join(st, 'b/paused'))); assert.ok(!existsSync(path.join(st, 'c/paused')));
		assert.deepEqual(r.disabled, ['tst-job-a.timer']); assert.deepEqual(r.enabled.sort(), ['tst-job-b.timer', 'tst-job-c.timer']);
		assert.ok(t.logs.some((m) => /a: paused in cjob/.test(m)));
		assert.match(readFileSync(path.join(st, 'a/moved_at'), 'utf8'), /^\d+\n$/);
		rmSync(path.join(st, 'a/paused')); rmSync(path.join(t.unitDir, 'tst-job-a.timer')); // resumed, timer gone: carried once, never again
		await new JobUnits({ ...t.u.cfg, cjobState: cj }).sync([E('a', J())]); assert.ok(!existsSync(path.join(st, 'a/paused')));
		const u2 = new JobUnits({ ...t.u.cfg, cjobState: '' }); assert.equal(await u2.carryPause('z', 'tst-job-z.timer'), false); // CJOB_STATE empty = skip
	} finally { t.done(); }
});

test('a changed schedule restarts the active timer (re-armed after daemon-reload); a new one is only enabled', async () => {
	const t = setup();
	try {
		await t.u.sync([E('a', J())]); t.reset();
		const r = await t.u.sync([E('a', J({ schedule: 'hourly' })), E('n', J())]);
		assert.deepEqual(t.calls(), ['--user daemon-reload', '--user enable --now tst-job-a.timer tst-job-n.timer', '--user restart tst-job-a.timer']); assert.deepEqual(r.restarted, ['tst-job-a.timer']);
	} finally { t.done(); }
});

test('a prefix that could be cjob\'s is refused', () => {
	assert.throws(() => new JobUnits({ unitDir: '/x', prefix: 'cjob' }), /cjob/);
	assert.throws(() => new JobUnits({ unitDir: '/x', prefix: 'my-cjob' }), /cjob/);
});

test('partial: a sync that could not see every job removes nothing', async () => {
	const t = setup();
	try {
		await t.u.sync([E('a', J()), E('b', J())]); t.reset();
		await t.u.sync([E('a', J())], { partial: true });
		assert.ok(existsSync(path.join(t.unitDir, 'tst-job-b.timer'))); assert.deepEqual(t.calls(), []);
	} finally { t.done(); }
});

test('loadAll: an unlistable folder throws; an unreadable job.toml is kept as an errored entry (its timer untouched), not dropped', async () => {
	const t = setup();
	try {
		await assert.rejects(loadAll(path.join(t.root, 'missing'), path.join(t.root, 'state')));
		const jd = path.join(t.root, 'jobs'); mkdirSync(path.join(jd, 'u/job.toml'), { recursive: true }); // reading a directory fails with EISDIR, not ENOENT
		const all = await loadAll(jd, path.join(t.root, 'state'));
		assert.equal(all.length, 1); assert.equal(all[0].job, null); assert.match(all[0].error, /unreadable/);
		await t.u.sync([E('u', J())]); t.reset();
		await t.u.sync(all); assert.ok(existsSync(path.join(t.unitDir, 'tst-job-u.timer'))); assert.deepEqual(t.calls(), []);
	} finally { t.done(); }
});

test('a failing systemctl is logged, not thrown, and retried by the next sync', async () => {
	const t = setup();
	try {
		const u = new JobUnits({ ...t.u.cfg, systemctl: '/nonexistent/systemctl' });
		assert.ok(await u.sync([E('a', J())])); assert.match(t.logs.join('\n'), /enable/);
		const u2 = new JobUnits({ ...t.u.cfg }); const r = await u2.sync([E('a', J())]);
		assert.deepEqual(r.enabled, ['tst-job-a.timer']);
	} finally { t.done(); }
});

test('run and stop: start --no-block / stop on the template instance; run leaves the by-hand marker; busy and idle answer 409 and leave no stale marker', async () => {
	const t = setup();
	try {
		await t.u.run('a');
		assert.deepEqual(t.calls(), ['--user is-active --quiet tst-job@a.service', '--user start --no-block tst-job@a.service']); assert.ok(existsSync(path.join(t.root, 'state/a/manual')));
		await assert.rejects(t.u.stop('a'), (e) => e.status === 409 && /not running/.test(e.message)); // idle
		const down = new JobUnits({ ...t.u.cfg, systemctl: '/nonexistent/systemctl' }); // no bus / no systemctl: a failure to ask, not "not running"
		await assert.rejects(down.stop('a'), (e) => e.status === 502); await assert.rejects(down.run('a'), (e) => e.status === 502);
		writeFileSync(path.join(t.root, 'active-tst-job@a.service'), '');
		await assert.rejects(t.u.run('a'), (e) => e.status === 409); assert.ok(!existsSync(path.join(t.root, 'state/a/manual')), 'the stale marker is cleared');
		t.reset(); await t.u.stop('a');
		assert.deepEqual(t.calls(), ['--user is-active --quiet tst-job@a.service', '--user stop tst-job@a.service']);
	} finally { t.done(); }
});

test('loadAll reads the jobs folder the way the server does', async () => {
	const t = setup();
	try {
		const jd = path.join(t.root, 'jobs');
		for (const [n, toml] of [['ok', 'type = "cmd"\ncommand = "true"\nrunner = "build"\nschedule = "daily"\n'], ['bad', 'type = "cmd"\n']]) { mkdirSync(path.join(jd, n), { recursive: true }); writeFileSync(path.join(jd, n, 'job.toml'), toml); }
		mkdirSync(path.join(t.root, 'state/ok'), { recursive: true }); writeFileSync(path.join(t.root, 'state/ok/paused'), '');
		const all = await loadAll(jd, path.join(t.root, 'state'));
		assert.equal(all.find((e) => e.name === 'ok').paused, true); assert.equal(all.find((e) => e.name === 'ok').job.runner, 'build');
		assert.match(all.find((e) => e.name === 'bad').error, /needs command/);
		assert.equal((await loadAll(jd, path.join(t.root, 'state'), { only: 'bad' })).length, 1);
	} finally { t.done(); }
});

test('an empty job list, or one that lost most of the timers\' jobs, removes nothing and says so', async () => {
	const t = setup();
	try {
		await t.u.sync([E('a', J()), E('b', J()), E('c', J()), E('d', J()), E('e', J())]); t.reset();
		const r1 = await t.u.sync([]);
		assert.match(r1.refused, /unreadable/); assert.equal(readdirSync(t.unitDir).filter((f) => f.endsWith('.timer')).length, 5); assert.deepEqual(t.calls(), []);
		const r2 = await t.u.sync([E('a', J())]);
		assert.match(r2.refused, /unreadable/); assert.equal(readdirSync(t.unitDir).filter((f) => f.endsWith('.timer')).length, 5);
		const r3 = await t.u.sync([E('a', J()), E('b', J()), E('c', J()), E('d', J())]); // losing one of five is ordinary
		assert.equal(r3.refused, undefined); assert.deepEqual(r3.removed, ['tst-job-e.timer']);
		await t.u.sync([], { only: 'a' }); assert.ok(!existsSync(path.join(t.unitDir, 'tst-job-a.timer')), 'one named job may go');
	} finally { t.done(); }
});

test('a job cjob still has a timer for gets no build timer (no double runs at the wave 7 switch); once cjob\'s is gone it does', async () => {
	const t = setup();
	try {
		mkdirSync(t.unitDir, { recursive: true }); writeFileSync(path.join(t.unitDir, 'cjob-a.timer'), '[Timer]\n');
		const r1 = await t.u.sync([E('a', J()), E('b', J())]);
		assert.match(r1.errors.a, /cjob still has a timer for this job \(cjob-a\.timer\)/);
		assert.equal(existsSync(path.join(t.unitDir, 'tst-job-a.timer')), false); assert.deepEqual(r1.enabled, ['tst-job-b.timer']);
		rmSync(path.join(t.unitDir, 'cjob-a.timer')); // cjob move / cjob retired
		const r2 = await t.u.sync([E('a', J()), E('b', J())]);
		assert.deepEqual(r2.errors, {}); assert.deepEqual(r2.enabled, ['tst-job-a.timer']);
	} finally { t.done(); }
});

test('unit ownership: another DATA_DIR (a test server with the live JOBS_CLOCK) cannot take over the units; JOBS_UNIT_TAKEOVER can', async () => {
	const t = setup();
	try {
		await t.u.sync([E('a', J())]);
		const tpl = path.join(t.unitDir, 'tst-job@.service'), before = readFileSync(tpl, 'utf8');
		assert.equal(await t.u.unitOwner(), '/data/b');
		t.reset();
		const intruder = new JobUnits({ ...t.u.cfg, dataDir: '/tmp/build-test-envp-X/data', jobsDir: '/tmp/build-test-envp-X/data/jobs' });
		const r = await intruder.sync([]);
		assert.match(r.refused, /belong to the instance with DATA_DIR=\/data\/b/);
		assert.equal(readFileSync(tpl, 'utf8'), before, 'template untouched');
		assert.ok(existsSync(path.join(t.unitDir, 'tst-job-a.timer')), 'timer kept');
		assert.deepEqual(t.calls(), [], 'no systemctl call');
		const r2 = await intruder.sync([E('a', J())], { only: 'a' });
		assert.match(r2.refused, /belong to/);
		const owner = new JobUnits({ ...t.u.cfg, takeover: true, dataDir: '/data/c', jobsDir: '/data/c/jobs' });
		const r3 = await owner.sync([E('a', J())]);
		assert.ok(!r3.refused); assert.equal(await owner.unitOwner(), '/data/c');
		const odd = new JobUnits({ ...t.u.cfg, dataDir: '/data/b' });   // the old owner is now refused in turn
		assert.match((await odd.sync([E('a', J())])).refused, /DATA_DIR=\/data\/c/);
	} finally { t.done(); }
});

test('unit ownership: a DATA_DIR with %, quotes or backslashes reads back as written', async () => {
	const t = setup();
	try {
		const u = new JobUnits({ ...t.u.cfg, dataDir: '/data/100% "b"\\x' });
		await u.sync([E('a', J())]);
		assert.equal(await u.unitOwner(), '/data/100% "b"\\x');
		assert.ok(!(await u.sync([E('a', J())])).refused);
	} finally { t.done(); }
});
