// POST /api/jobs/push (control socket only): build-job exec and jobs-parity hand their pushes to the running build, which sends them through the router.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { jobsRoutes } from '../routes/jobs.mjs';

const call = async (notifier, b, who = { ctl: true }) => {
	const row = jobsRoutes({ jobs: {}, jobTimes: () => [], JOB_NAME: /./, chat: {}, notifier }).find((r) => r[1] === '/api/jobs/push');
	const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(b))]), { headers: { 'content-type': 'application/json' } }); let out = null; const res = { writeHead(c) { this.code = c; }, end(x) { out = x; }, setHeader() {} };
	try { await row[2]({ req, res, who }); return { code: res.code, body: JSON.parse(out) }; } catch (e) { return { code: e.status, error: e.message }; }
};

test('a job push goes to the router with its own switch; a failure keeps its kind; the answer says whether a device was reached', async () => {
	const seen = []; const n = { external: async (args, o) => { seen.push([args, o]); return 1; } };
	const r = await call(n, { args: ['-t', 'job ✗ x', '-p', '4', 'exit 1'], failed: true });
	assert.deepEqual([r.code, r.body.reached], [200, 1]);
	assert.deepEqual(seen[0], [['-t', 'job ✗ x', '-p', '4', 'exit 1'], { kind: 'failed', why: 'job push', sw: 'JOBS_NOTIFY' }]);
	await call(n, { args: ['-t', 'job ✓ y', 'ok'] }); assert.equal(seen[1][1].kind, 'done');
});

test('not on the control socket, or with no args: refused', async () => {
	const n = { external: async () => { throw new Error('must not be called'); } };
	assert.equal((await call(n, { args: ['x'] }, { ctl: false })).code, 403);
	assert.equal((await call(n, { args: [] })).code, 400);
});
