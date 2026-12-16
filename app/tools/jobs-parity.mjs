#!/usr/bin/env node
// jobs-parity: hourly build job (deploy/jobs/jobs-parity). Flags moved jobs (runner = "build") that are overdue or ran under cjob too.
//   node jobs-parity.mjs [--dry-run] [--jobs DIR] [--data DIR] [--cjob DIR]
//   --data  build's DATA_DIR (default $DATA_DIR; required, exit 1 without)   --jobs  job folders (default $JOBS_DIR or <data>/jobs)
//   --cjob  cjob's state dir (default $CJOB_STATE; empty = no double-run check)
// One push per episode through the `notify` CLI; state in <data>/jobs-state/jobs-parity/state.json, cleared when the job is healthy again.
// Exit 0 whenever it ran (even after a push); non-zero only on its own error (then build's failure push fires).
import { promises as fs } from 'node:fs';
import { serverPush } from './server-push.mjs';
import path from 'node:path';
import os from 'node:os';
import { CJOB_STATE, DATA_DIR, DATA_DIR_SET, JOBS_DIR, NAS_PROBE } from '../lib/config.mjs';
import { check } from '../lib/jobs-parity.mjs';

const a = process.argv.slice(2), opt = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : null; };
const dryRun = a.includes('--dry-run');
const data = opt('--data') || (DATA_DIR_SET ? DATA_DIR : '');
if (!data) { console.error('jobs-parity: no build data dir: pass --data DIR or set DATA_DIR (there is no default; the app\'s own data folder would show every job as never run)'); process.exitCode = 1; }
const jobsDir = opt('--jobs') || JOBS_DIR || path.join(data, 'jobs');
const cjobDir = opt('--cjob') || CJOB_STATE;
const state = path.join(data, 'jobs-state'), stateFile = path.join(state, 'jobs-parity', 'state.json');
const push = (msg) => serverPush(['-t', 'jobs-parity', msg], { failed: true }); // through the running build's router; rejects when build is down (retried next run)

if (data) console.log(`jobs-parity: JOBS_DIR=${jobsDir} DATA_DIR=${data} CJOB_STATE=${cjobDir || '(unset: no double-run check)'}`);
if (data) try {
	let st = {}; try { st = JSON.parse(await fs.readFile(stateFile, 'utf8')); } catch {}
	const alerted = st.alerted || {}, seen = st.doubleSeen || {}, next = {}, nextSeen = { ...seen };
	const { found, notes } = await check({ jobsDir, state, cjobDir, nasProbe: NAS_PROBE, home: os.homedir(), seen });
	for (const n of notes) console.log(n);
	for (const f of found) {
		const key = `${f.name}:${f.kind}`;
		if (f.kind !== 'double' && alerted[key]) { next[key] = alerted[key]; console.log(`still: ${f.msg}`); continue; }
		console.log(`${dryRun ? 'would push' : 'push'}: ${f.msg}`);
		if (dryRun) continue;
		try { await push(f.msg); if (f.kind === 'double') nextSeen[f.name] = f.upto; else next[key] = { at: new Date().toISOString() }; } catch (e) { console.error(`notify failed (${e.message}); will retry next run`); }
	}
	// an overdue job the NAS outage hid keeps its episode (so it does not push again when the NAS returns, if already pushed)
	for (const n of notes) { const name = n.split(':')[0], k = `${name}:overdue`; if (alerted[k]) next[k] = alerted[k]; }
	if (dryRun) { console.log(`${found.length} finding(s); state not written`); }
	else {
		await fs.mkdir(path.dirname(stateFile), { recursive: true });
		await fs.writeFile(stateFile + '.tmp', JSON.stringify({ alerted: next, doubleSeen: nextSeen }, null, 1)); await fs.rename(stateFile + '.tmp', stateFile);
		console.log(found.length ? `${found.length} finding(s)` : 'all moved jobs on time');
	}
} catch (e) { console.error(`jobs-parity: ${e.message} (JOBS_DIR=${jobsDir}, DATA_DIR=${data})`); process.exitCode = 1; }
