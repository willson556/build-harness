// tools/build-job (the ~/.local/bin wrapper): a caller without build.service's settings (a shell, cjob) gets the unit's job
// settings, so `build-job sync` never writes units pointing at the app's own data folder. A setting the caller has wins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WRAPPER = fileURLToPath(new URL('../../tools/build-job', import.meta.url));
const KEYS = ['DATA_DIR', 'JOBS_DIR', 'NAS_PROBE', 'CJOB_STATE', 'ACCOUNTS', 'PROJECTS_DIR'];

function setup(unitText) {
	const root = mkdtempSync(path.join(os.tmpdir(), 'build-job-wrapper-'));
	mkdirSync(path.join(root, 'app/tools'), { recursive: true });
	// a stand-in for the installed build-job.mjs: prints the settings it was given and its arguments
	writeFileSync(path.join(root, 'app/tools/build-job.mjs'), `const o = {}; for (const k of ${JSON.stringify(KEYS)}) o[k] = process.env[k] ?? null; o.args = process.argv.slice(2); console.log(JSON.stringify(o));`);
	if (unitText != null) writeFileSync(path.join(root, 'build.service'), unitText);
	return root;
}
function run(root, extraEnv = {}, args = ['sync', 'x']) {
	const env = { PATH: process.env.PATH, HOME: '/home/tester', BUILD_UNIT_FILE: path.join(root, 'build.service'), BUILD_APP_DIR: path.join(root, 'app'), BUILD_NODE: process.execPath, ...extraEnv };
	return JSON.parse(execFileSync('/bin/sh', [WRAPPER, ...args], { env, encoding: 'utf8' }));
}

const UNIT = `[Service]
Environment=PORT=3009
Environment=ACCOUNTS=personal:,work:/home/tester/.claude-work
Environment=DATA_DIR=%h/.local/state/build
Environment=JOBS_DIR=/mnt/share/jobs
Environment=NAS_PROBE=~/.local/bin/nas-ok
Environment=CJOB_STATE=%h/.local/state/cjob
ExecStart=/usr/bin/node server.mjs
`;

test('a caller without settings gets the unit\'s job settings (%h expanded), and the arguments pass through', () => {
	const root = setup(UNIT);
	try {
		const o = run(root);
		assert.equal(o.DATA_DIR, '/home/tester/.local/state/build');
		assert.equal(o.JOBS_DIR, '/mnt/share/jobs');
		assert.equal(o.NAS_PROBE, '~/.local/bin/nas-ok'); // expanded by the code (nasOk), not here
		assert.equal(o.CJOB_STATE, '/home/tester/.local/state/cjob');
		assert.equal(o.ACCOUNTS, 'personal:,work:/home/tester/.claude-work');
		assert.equal(o.PROJECTS_DIR, null); // not in the unit: stays unset
		assert.deepEqual(o.args, ['sync', 'x']);
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test('a caller with its own DATA_DIR gets nothing from the unit (not even the real JOBS_DIR); other settings it has win', () => {
	const root = setup(UNIT);
	try {
		const o = run(root, { DATA_DIR: '/tmp/mine' });
		assert.equal(o.DATA_DIR, '/tmp/mine');
		for (const k of ['JOBS_DIR', 'NAS_PROBE', 'CJOB_STATE', 'ACCOUNTS']) assert.equal(o[k], null, k);
		const p = run(root, { JOBS_DIR: '/tmp/myjobs' });
		assert.equal(p.JOBS_DIR, '/tmp/myjobs'); assert.equal(p.DATA_DIR, '/home/tester/.local/state/build');
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test('no unit file: nothing is set, the CLI still runs', () => {
	const root = setup(null);
	try {
		const o = run(root, {}, ['--help']);
		for (const k of KEYS) assert.equal(o[k], null);
		assert.deepEqual(o.args, ['--help']);
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test('the last Environment= line for a key wins, as in systemd', () => {
	const root = setup(UNIT + 'Environment=JOBS_DIR=/mnt/other\n');
	try { assert.equal(run(root).JOBS_DIR, '/mnt/other'); } finally { rmSync(root, { recursive: true, force: true }); }
});
