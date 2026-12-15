// lib/jobs.mjs busy(): running cjob jobs as /healthz busy[] entries, which deploy.sh waits on (Ben, 2026-12-01: "make deploy job aware").
// No real systemctl: systemd() is stubbed on an instance made without the constructor (it would watch the real cjob state dir).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Jobs } from '../lib/jobs.mjs';

const jobs = (running) => Object.assign(Object.create(Jobs.prototype), { systemd: async () => ({ timers: {}, running: new Set(running), failedUnit: new Set() }) });

test('running jobs come out in ChatManager.busy()\'s shape, sorted; none running = empty', async () => {
	assert.deepEqual(await jobs(['zeta', 'memory-dream']).busy(), [
		{ id: 'job:memory-dream', title: 'job memory-dream', why: 'scheduled job running' },
		{ id: 'job:zeta', title: 'job zeta', why: 'scheduled job running' },
	]);
	assert.deepEqual(await jobs([]).busy(), []);
});

test('a slow systemctl never holds /healthz: past the limit busy() answers from the last lookup; lookups are shared', async () => {
	let calls = 0, release;
	const j = Object.assign(Object.create(Jobs.prototype), { busyWaitMs: 50, timers: { timers: {}, running: new Set(['old']), failedUnit: new Set() }, timersAt: 0,
		lookup() { calls++; return new Promise((r) => { release = () => { this.timers = { timers: {}, running: new Set(['new']), failedUnit: new Set() }; this.timersAt = Date.now(); r(this.timers); }; }); } });
	const t0 = Date.now();
	const [a, b] = await Promise.all([j.busy(), j.busy()]);
	assert.ok(Date.now() - t0 < 1000, 'answered at the limit, not when systemctl came back');
	assert.deepEqual(a.map((x) => x.id), ['job:old']); assert.deepEqual(b, a);
	assert.equal(calls, 1, 'one lookup in flight for both callers');
	assert.deepEqual(j.busyCached().map((x) => x.id), ['job:old']);
	release(); await new Promise((r) => setImmediate(r));
	assert.deepEqual((await j.busy()).map((x) => x.id), ['job:new'], 'fresh once the lookup lands (cached 5 s)');
	assert.equal(calls, 1);
});
