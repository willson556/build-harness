// lib/jobs-parity.mjs + tools/jobs-parity.mjs: overdue, healthy, re-arm and double-run, with a stand-in for the running build's control socket (POST /api/jobs/push), which records each push.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, appendFileSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync, chmodSync } from 'node:fs';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { check, lastDue, movedAt } from '../lib/jobs-parity.mjs';
import { stamp } from '../lib/job-exec.mjs';

const run = promisify(execFile), TOOL = path.resolve(import.meta.dirname, '../tools/jobs-parity.mjs');
const HOUR = 36e5;
function setup() {
	const root = mkdtempSync(path.join(os.tmpdir(), 'jobs-parity-test-')), jobs = path.join(root, 'jobs'), state = path.join(root, 'data/jobs-state'), cjob = path.join(root, 'cjob'), bin = path.join(root, 'bin');
	mkdirSync(jobs, { recursive: true }); mkdirSync(bin, { recursive: true });
	const sock = path.join(root, 'ctl.sock'); let up = true;
	const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { const j = JSON.parse(b || '{}'); if (req.url !== '/api/jobs/push' || !up) { res.writeHead(500); return res.end('{}'); } appendFileSync(path.join(root, 'pushes.txt'), j.args.join(' ') + '\n'); res.end('{"ok":true}'); }); });
	const ready = new Promise((r) => server.listen(sock, r));
	const job = (name, toml, ageMs = 5 * HOUR) => { mkdirSync(path.join(jobs, name), { recursive: true }); const f = path.join(jobs, name, 'job.toml'); writeFileSync(f, toml); const t = new Date(Date.now() - ageMs); utimesSync(f, t, t); };
	const record = (dir, id, rec, log = true) => { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(rec)); if (log) writeFileSync(path.join(dir, `${id}.log`), ''); };
	const build = (name, ms, extra = {}) => { record(path.join(state, name, 'runs'), stamp(ms), { ok: true, start: ms / 1000, ...extra }); const d = new Date(ms); utimesSync(path.join(state, name, 'runs', `${stamp(ms)}.log`), d, d); }; // the log's mtime is the run's own time
	const cjobRun = (name, ms) => record(path.join(cjob, name, 'runs'), stamp(ms), { ok: true, start: ms / 1000 }); // id form is irrelevant to the check
	const pushes = () => (existsSync(path.join(root, 'pushes.txt')) ? readFileSync(path.join(root, 'pushes.txt'), 'utf8').trim().split('\n').filter(Boolean) : []);
	const tool = async (...a) => { await ready; return run(process.execPath, [TOOL, ...a, '--data', path.join(root, 'data'), '--jobs', jobs, '--cjob', cjob], { env: { ...process.env, BUILD_CTL_SOCKET: sock } }); };
	return { root, jobs, state, cjob, job, build, cjobRun, pushes, tool, down: () => { up = false; }, done: () => { server.close(); rmSync(root, { recursive: true, force: true }); } };
}
const failing = (t) => { const f = path.join(t.root, 'probe-fail'); writeFileSync(f, '#!/bin/sh\nexit 1\n'); chmodSync(f, 0o755); return f; };
const BUILD = (extra = '') => `type = "cmd"\ncommand = "true"\nrunner = "build"\nneeds_nas = false\n${extra}`;

test('lastDue: the latest scheduled time and the gap around it', () => {
	const now = Date.parse('2026-12-01T10:20:00Z');
	const h = lastDue(['*:0/15'], now); assert.equal(h.period, 15 * 60e3); assert.ok(now - h.last < 15 * 60e3);
	assert.equal(lastDue([], now), null);
	const d = lastDue(['daily', 'hourly'], now); assert.equal(d.period, HOUR); // lists merge
	assert.ok(lastDue(['monthly'], now).period >= 28 * 864e5);
});

test('overdue: only moved jobs, after 2x the period (10 min for daily), healthy once it ran', async () => {
	const t = setup();
	try {
		const now = Date.parse('2026-12-01T10:20:00Z'), opt = { jobsDir: t.jobs, state: t.state, cjobDir: t.cjob, now };
		t.job('hourly-late', BUILD('schedule = "hourly"\n'), 0); t.job('hourly-ok', BUILD('schedule = "hourly"\n'));
		t.job('cjob-owned', 'type = "cmd"\ncommand = "true"\nschedule = "hourly"\n'); t.job('off', BUILD('schedule = "hourly"\nenabled = false\n')); t.job('manual', BUILD());
		t.job('daily', BUILD('schedule = "*-*-* 04:10:00 UTC"\n')); t.job('daily-ok', BUILD('schedule = "*-*-* 04:10:00 UTC"\n'));
		// toml mtimes are real time, so give the fixtures explicit runs relative to the injected `now`
		t.build('hourly-late', now - 5 * HOUR); t.build('hourly-ok', now - 20 * 60e3);
		t.build('daily', now - 30 * HOUR); t.build('daily-ok', Date.parse('2026-12-01T04:10:02Z'));
		const { found: f } = await check(opt);
		assert.deepEqual(f.map((x) => `${x.name}:${x.kind}`).sort(), ['daily:overdue', 'hourly-late:overdue']);
		// 5 minutes after a daily time is inside the 10 min grace; a run in flight (only a .log) counts
		const { found: f2 } = await check({ ...opt, now: Date.parse('2026-12-01T04:15:00Z') });
		assert.ok(!f2.some((x) => x.name === 'daily'));
		writeFileSync(path.join(t.state, 'daily/runs', `${stamp(now)}.log`), '');
		assert.ok(!(await check(opt)).found.some((x) => x.name === 'daily'));
		// paused = left alone
		writeFileSync(path.join(t.state, 'hourly-late/paused'), '');
		assert.ok(!(await check(opt)).found.some((x) => x.name === 'hourly-late'));
	} finally { t.done(); }
});

test('double run: a cjob record newer than the move time, not older ones, not imported records', async () => {
	const t = setup();
	try {
		const now = Date.now(), opt = { jobsDir: t.jobs, state: t.state, cjobDir: t.cjob, now };
		t.job('m', BUILD());
		t.build('m', now - 10 * HOUR, { imported: 'cjob' }); // imported history does not set the move time
		t.cjobRun('m', now - 6 * HOUR);
		t.build('m', now - 4 * HOUR);
		assert.deepEqual((await check(opt)).found, []);
		t.cjobRun('m', now - 30 * 60e3);
		const { found: f } = await check(opt); assert.equal(f.length, 1); assert.equal(f[0].kind, 'double'); assert.match(f[0].msg, /cjob/);
	} finally { t.done(); }
});

test('the tool: one push per episode, re-armed when healthy, dry run pushes nothing, exit 0', async () => {
	const t = setup();
	try {
		t.job('every-min', BUILD('schedule = "*:*:00"\n'), 3 * HOUR); // due every minute, never ran, installed 3 h ago
		const dry = await t.tool('--dry-run'); assert.match(dry.stdout, /would push: every-min is overdue/); assert.deepEqual(t.pushes(), []);
		assert.ok(!existsSync(path.join(t.root, 'data/jobs-state/jobs-parity/state.json')));
		await t.tool(); assert.equal(t.pushes().length, 1); assert.match(t.pushes()[0], /jobs-parity.*every-min is overdue/);
		await t.tool(); assert.equal(t.pushes().length, 1, 'the same episode pushes once');
		t.build('every-min', Date.now()); // healthy: a run just started
		const ok = await t.tool(); assert.match(ok.stdout, /on time/); assert.equal(t.pushes().length, 1);
		const st = JSON.parse(readFileSync(path.join(t.root, 'data/jobs-state/jobs-parity/state.json'), 'utf8')); assert.deepEqual(st.alerted, {});
		rmSync(path.join(t.state, 'every-min'), { recursive: true }); // overdue again: a new episode
		await t.tool(); assert.equal(t.pushes().length, 2);
	} finally { t.done(); }
});

test('the tool pushes a double run once and exits 0; a push that fails (build down) is retried, not recorded', async () => {
	const t = setup();
	try {
		t.job('m', BUILD()); t.build('m', Date.now() - 4 * HOUR); t.cjobRun('m', Date.now() - 60e3);
		await t.tool(); await t.tool();
		assert.equal(t.pushes().length, 1); assert.match(t.pushes()[0], /m also ran under cjob/);
		t.down(); // build answers 500: nothing was sent
		rmSync(path.join(t.root, 'data/jobs-state/jobs-parity'), { recursive: true });
		const r = await t.tool(); assert.match(r.stderr, /notify failed/);
		assert.deepEqual(JSON.parse(readFileSync(path.join(t.root, 'data/jobs-state/jobs-parity/state.json'), 'utf8')).alerted, {});
	} finally { t.done(); }
});

test('NAS outage: needs_nas jobs are not flagged while the probe fails; others and a passing probe still are', async () => {
	const t = setup();
	try {
		const now = Date.now(), probe = failing(t), ok = path.join(t.root, 'probe-ok'); writeFileSync(ok, '#!/bin/sh\nexit 0\n'); chmodSync(ok, 0o755);
		t.job('nas', BUILD('schedule = "*:*:00"\n').replace('needs_nas = false', 'needs_nas = true'), 3 * HOUR); t.job('local', BUILD('schedule = "*:*:00"\n'), 3 * HOUR);
		const opt = { jobsDir: t.jobs, state: t.state, cjobDir: t.cjob, now };
		const down = await check({ ...opt, nasProbe: probe, home: t.root });
		assert.deepEqual(down.found.map((x) => x.name), ['local']); assert.equal(down.notes.length, 1); assert.match(down.notes[0], /^nas: .*NAS probe/);
		assert.deepEqual((await check({ ...opt, nasProbe: ok, home: t.root })).found.map((x) => x.name), ['local', 'nas']);
		assert.deepEqual((await check({ ...opt, nasProbe: '~/missing-probe', home: t.root })).found.map((x) => x.name), ['local', 'nas'], 'a missing probe means no check');
	} finally { t.done(); }
});

test('a run still going is not overdue: a log with no record counts, by its id or by its mtime', async () => {
	const t = setup();
	try {
		const now = Date.now(), opt = { jobsDir: t.jobs, state: t.state, cjobDir: t.cjob, now };
		t.job('long', BUILD('schedule = "*:*:00"\n'), 3 * HOUR); t.job('old-id', BUILD('schedule = "*:*:00"\n'), 3 * HOUR);
		t.build('long', now - 3 * HOUR); t.build('old-id', now - 3 * HOUR);
		mkdirSync(path.join(t.state, 'long/runs'), { recursive: true }); writeFileSync(path.join(t.state, 'long/runs', `${stamp(now - 60e3)}.log`), 'x');
		const lg = path.join(t.state, 'old-id/runs', `${stamp(now - 2 * HOUR)}.log`); writeFileSync(lg, 'x'); // old id, but written to just now
		assert.deepEqual((await check(opt)).found, []);
		const old = new Date(now - 2 * HOUR); utimesSync(lg, old, old);
		assert.deepEqual((await check(opt)).found.map((x) => x.name), ['old-id']);
	} finally { t.done(); }
});

test('move time: the moved_at marker wins; without it the oldest non-imported, non-manual record', async () => {
	const t = setup();
	try {
		const now = Date.now(), js = path.join(t.state, 'm');
		t.build('m', now - 9 * HOUR, { imported: 'cjob' }); t.build('m', now - 8 * HOUR, { trigger: 'manual' }); t.build('m', now - 5 * HOUR, { trigger: 'timer' });
		assert.ok(Math.abs(await movedAt(js) - (now - 5 * HOUR)) < 2);
		writeFileSync(path.join(js, 'moved_at'), String((now - 7 * HOUR) / 1000));
		assert.ok(Math.abs(await movedAt(js) - (now - 7 * HOUR)) < 2);
		t.job('m', BUILD());
		t.cjobRun('m', now - 6 * HOUR); // after the marker: a double run, though before the first timer record
		assert.equal((await check({ jobsDir: t.jobs, state: t.state, cjobDir: t.cjob, now })).found[0]?.kind, 'double');
	} finally { t.done(); }
});

test('double run clears: each new cjob run pushes once; the pushed ones never come back', async () => {
	const t = setup();
	try {
		const now = Date.now();
		t.job('m', BUILD()); t.build('m', now - 4 * HOUR); t.cjobRun('m', now - 3 * HOUR);
		await t.tool(); await t.tool(); assert.equal(t.pushes().length, 1);
		t.cjobRun('m', now - 60e3);
		await t.tool(); await t.tool(); assert.equal(t.pushes().length, 2);
		assert.match((await t.tool()).stdout, /on time/);
		rmSync(path.join(t.state, 'm/runs'), { recursive: true }); t.build('m', now); // pruned build records: no drift back to the old run
		await t.tool(); assert.equal(t.pushes().length, 2);
	} finally { t.done(); }
});

test('fail closed: a missing JOBS_DIR, or a wrong one with job folders in jobs-state, exits non-zero naming the paths; every run prints them', async () => {
	const t = setup();
	try {
		const bad = await t.tool('--jobs', path.join(t.root, 'nope')).then(() => null, (e) => e);
		assert.ok(bad && bad.code !== 0); assert.match(bad.stderr, /nope.*DATA_DIR=/);
		t.job('m', BUILD('schedule = "hourly"\n')); t.build('m', Date.now());
		const ok = await t.tool(); assert.match(ok.stdout, /JOBS_DIR=.*DATA_DIR=.*CJOB_STATE=/);
		const wrong = path.join(t.root, 'other-jobs'); mkdirSync(wrong);
		const e2 = await t.tool('--jobs', wrong).then(() => null, (e) => e);
		assert.ok(e2 && e2.code !== 0); assert.match(e2.stderr, /wrong JOBS_DIR/);
		// an install with no jobs-state yet and no moved jobs is fine
		const fresh = setup(); try { assert.match((await fresh.tool()).stdout, /on time/); } finally { fresh.done(); }
	} finally { t.done(); }
});

test('no DATA_DIR and no --data: exits 1 and pushes nothing', async () => {
	const t = setup();
	try {
		t.job('m', BUILD('schedule = "*:*:00"\n'), 3 * HOUR);
		const env = { ...process.env, PATH: `${t.root}/bin:${process.env.PATH}` }; delete env.DATA_DIR;
		const e = await run(process.execPath, [TOOL, '--jobs', t.jobs], { env }).then(() => null, (x) => x);
		assert.ok(e && e.code === 1); assert.match(e.stderr, /no build data dir/); assert.deepEqual(t.pushes(), []);
	} finally { t.done(); }
});
