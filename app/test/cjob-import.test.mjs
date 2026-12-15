// lib/cjob-import.mjs + app/tools/import-cjob-runs.mjs: cjob's local-time run ids become UTC ids, idempotently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { importJob, utcIdFor, localIdToMs } from '../lib/cjob-import.mjs';
import { KEEP_RUNS } from '../lib/job-exec.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../tools/import-cjob-runs.mjs');
function setup() {
	const root = mkdtempSync(path.join(os.tmpdir(), 'cjob-import-test-')), src = path.join(root, 'cjob'), data = path.join(root, 'data');
	const add = (name, id, rec, log = 'out\n') => {
		const d = path.join(src, name, 'runs'); mkdirSync(d, { recursive: true });
		writeFileSync(path.join(d, `${id}.json`), JSON.stringify(rec)); if (log != null) writeFileSync(path.join(d, `${id}.log`), log);
	};
	const runs = (name) => path.join(data, 'jobs-state', name, 'runs');
	const list = (name) => { try { return readdirSync(runs(name)).sort(); } catch { return []; } };
	return { root, src, data, add, runs, list, done: () => rmSync(root, { recursive: true, force: true }) };
}
const epoch = (iso) => Date.parse(iso) / 1000;

test('id from start: the 8-hour offset and a DST night', () => {
	// memory-dream's real record: local 04:10 PST on 2026-11-30 is 12:10Z
	assert.equal(utcIdFor('20261130-041000', { start: 1796040600.87 }), '20261130-121000');
	// 23:30 PST is already the next UTC day
	assert.equal(utcIdFor('20261130-233000', { start: epoch('2026-12-01T07:30:00Z') }), '20261201-073000');
	// DST: 01:30 PST and 03:30 PDT on 2026-03-08 are one hour apart in UTC, not two; the two ids sort in run order
	const a = utcIdFor('20260308-013000', { start: epoch('2026-03-08T09:30:00Z') }), b = utcIdFor('20260308-033000', { start: epoch('2026-03-08T10:30:00Z') });
	assert.deepEqual([a, b], ['20260308-093000', '20260308-103000']);
	// the fall-back hour: the same local id twice a year apart from two runs one hour apart
	const c = utcIdFor('20261101-013000', { start: epoch('2026-11-01T08:30:00Z') }), d = utcIdFor('20261101-013000', { start: epoch('2026-11-01T09:30:00Z') });
	assert.notEqual(c, d); assert.ok(c < d);
});

test('missing start: falls back to the local id in the process zone, with a warning', () => {
	const was = process.env.TZ; process.env.TZ = 'America/Los_Angeles';
	try {
		const warns = [];
		assert.equal(utcIdFor('20261130-041000', {}, (m) => warns.push(m)), '20261130-121000');
		assert.equal(utcIdFor('20260308-033000', { start: 'junk' }), '20260308-103000'); // 03:30 PDT
		assert.equal(warns.length, 1); assert.match(warns[0], /no start/);
		assert.equal(localIdToMs('nope'), null); assert.equal(utcIdFor('nope', {}), null);
	} finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
});

test('import copies, renames, marks; the source is untouched; a rerun copies nothing', async () => {
	const t = setup();
	try {
		t.add('j', '20261130-041000', { job: 'j', ok: true, rc: 0, start: epoch('2026-11-30T12:10:00Z'), duration: 3, summary: 's', log: '/old/path.log', cost_usd: 0.5, turns: 2, session_id: 'abc' }, 'hello\n');
		t.add('j', '20261130-051000', { ok: false, rc: 1, start: epoch('2026-11-30T13:10:00Z'), summary: 'x' }, null);
		const before = readdirSync(path.join(t.src, 'j', 'runs')).sort();
		const r = await importJob('j', { src: t.src, data: t.data });
		assert.deepEqual([r.found, r.imported, r.present], [2, 2, 0]);
		assert.deepEqual(t.list('j'), ['20261130-121000.json', '20261130-121000.log', '20261130-131000.json', '20261130-131000.log']);
		const rec = JSON.parse(readFileSync(path.join(t.runs('j'), '20261130-121000.json'), 'utf8'));
		assert.equal(rec.imported, 'cjob'); assert.equal(rec.imported_id, '20261130-041000'); assert.equal(rec.log, path.join(t.runs('j'), '20261130-121000.log'));
		assert.deepEqual([rec.ok, rec.summary, rec.cost_usd, rec.turns, rec.session_id], [true, 's', 0.5, 2, 'abc']);
		assert.equal(readFileSync(path.join(t.runs('j'), '20261130-121000.log'), 'utf8'), 'hello\n');
		assert.match(readFileSync(path.join(t.runs('j'), '20261130-131000.log'), 'utf8'), /no log file/);
		assert.deepEqual(readdirSync(path.join(t.src, 'j', 'runs')).sort(), before);
		const again = await importJob('j', { src: t.src, data: t.data });
		assert.deepEqual([again.imported, again.present, again.pruned], [0, 2, 0]);
	} finally { t.done(); }
});

test('an existing build record with the same id is never overwritten; dry run writes nothing', async () => {
	const t = setup();
	try {
		mkdirSync(t.runs('j'), { recursive: true });
		writeFileSync(path.join(t.runs('j'), '20261130-121000.json'), JSON.stringify({ ok: true, summary: 'build wrote this', start: 1 }));
		t.add('j', '20261130-041000', { ok: false, summary: 'cjob', start: epoch('2026-11-30T12:10:00Z') });
		t.add('j', '20261130-051000', { ok: true, start: epoch('2026-11-30T13:10:00Z') });
		const dry = await importJob('j', { src: t.src, data: t.data, dryRun: true });
		assert.deepEqual([dry.imported, dry.present], [1, 1]); assert.deepEqual(t.list('j'), ['20261130-121000.json']);
		await importJob('j', { src: t.src, data: t.data });
		assert.equal(JSON.parse(readFileSync(path.join(t.runs('j'), '20261130-121000.json'), 'utf8')).summary, 'build wrote this');
		assert.equal(t.list('j').length, 3);
	} finally { t.done(); }
});

test('keeps the newest KEEP_RUNS after merging with build records, and stays idempotent', async () => {
	const t = setup();
	try {
		const base = Date.parse('2026-01-01T00:00:00Z') / 1000;
		for (let i = 0; i < KEEP_RUNS; i++) t.add('j', `2026${String(1 + Math.floor(i / 28)).padStart(2, '0')}${String(1 + (i % 28)).padStart(2, '0')}-000000`, { ok: true, start: base + i * 86400 }, null);
		// 20 newer build records
		mkdirSync(t.runs('j'), { recursive: true });
		const newer = Date.parse('2027-06-01T00:00:00Z');
		for (let i = 0; i < 20; i++) writeFileSync(path.join(t.runs('j'), `${new Date(newer + i * 36e5).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}.json`), JSON.stringify({ ok: true, start: (newer + i * 36e5) / 1000 }));
		const r = await importJob('j', { src: t.src, data: t.data });
		assert.equal(r.kept, KEEP_RUNS); assert.equal(r.imported, KEEP_RUNS - 20);
		const js = () => t.list('j').filter((f) => f.endsWith('.json'));
		assert.equal(js().length, KEEP_RUNS);
		assert.ok(js().slice(-20).every((f) => f >= '2027'), 'build records are the newest and all kept');
		const again = await importJob('j', { src: t.src, data: t.data });
		assert.deepEqual([again.imported, again.pruned], [0, 0]); assert.equal(js().length, KEEP_RUNS);
	} finally { t.done(); }
});

test('the CLI: one summary line per job, --all, --dry-run, usage error', () => {
	const t = setup();
	try {
		t.add('a', '20261130-041000', { ok: true, start: epoch('2026-11-30T12:10:00Z') });
		t.add('b', '20261130-041000', { ok: true, start: epoch('2026-11-30T12:10:00Z') });
		const clean = { ...process.env }; delete clean.DATA_DIR; delete clean.CJOB_STATE;
		const run = (...args) => execFileSync(process.execPath, [SCRIPT, '--src', t.src, '--data', t.data, ...args], { encoding: 'utf8', env: clean });
		const dry = run('--all', '--dry-run').trim().split('\n');
		assert.equal(dry.length, 2); assert.match(dry[0], /^a -> .*jobs-state\/a\/runs: 1 cjob runs; would import 1/); assert.ok(!existsSync(t.runs('a')));
		const out = run('a').trim().split('\n'); assert.equal(out.length, 1); assert.match(out[0], /^a -> .*imported 1/);
		assert.deepEqual(t.list('a').length, 2); assert.ok(!existsSync(t.runs('b')));
		assert.throws(() => execFileSync(process.execPath, [SCRIPT], { stdio: 'pipe', env: { ...clean, CJOB_STATE: t.src, DATA_DIR: t.data } }), /usage/);
		assert.throws(() => execFileSync(process.execPath, [SCRIPT, '--all', '--src', t.src], { stdio: 'pipe', env: clean }), /no build data dir/);
		assert.throws(() => execFileSync(process.execPath, [SCRIPT, '--all'], { stdio: 'pipe', env: { ...clean, DATA_DIR: t.data } }), /no cjob state dir/);
	} finally { t.done(); }
});
