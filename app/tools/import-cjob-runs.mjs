#!/usr/bin/env node
// One-off: copy cjob run history into build's built-in runner layout (cjob migration G12). The source is never touched.
//   node app/tools/import-cjob-runs.mjs <name>... | --all  [--dry-run] [--src DIR] [--data DIR]
//   --src   cjob's state dir (default $CJOB_STATE; required, there is no default)
//   --data  build's DATA_DIR (default $DATA_DIR; required: no fallback into the app's own data folder); runs land in <data>/jobs-state/<name>/runs/
// Ids are renamed from cjob's local time to the UTC id of each record's start. Rerunning copies nothing new.
import { CJOB_STATE, DATA_DIR, DATA_DIR_SET } from '../lib/config.mjs';
import { importJob, cjobJobs, summaryLine } from '../lib/cjob-import.mjs';

const a = process.argv.slice(2), names = [];
let all = false, dryRun = false, src = CJOB_STATE, data = DATA_DIR_SET ? DATA_DIR : '';
for (let i = 0; i < a.length; i++) {
	if (a[i] === '--all') all = true; else if (a[i] === '--dry-run') dryRun = true;
	else if (a[i] === '--src') src = a[++i]; else if (a[i] === '--data') data = a[++i];
	else if (a[i].startsWith('-')) { console.error(`unknown flag ${a[i]}`); process.exitCode = 2; } else names.push(a[i]);
}
if (!process.exitCode) {
	if (!data) { console.error('no build data dir: pass --data DIR or set DATA_DIR (there is no default)'); process.exitCode = 2; }
	else if (!src) { console.error('no cjob state dir: pass --src DIR or set CJOB_STATE'); process.exitCode = 2; }
	else if (!all && !names.length) { console.error('usage: import-cjob-runs.mjs <name>... | --all [--dry-run] [--src DIR] [--data DIR]'); process.exitCode = 2; }
	else {
		const list = all ? await cjobJobs(src) : names;
		for (const n of list) {
			try { console.log(summaryLine(await importJob(n, { src, data, dryRun, warn: (m) => console.error(`warning: ${n}: ${m}`) }), dryRun)); }
			catch (e) { console.error(`${n}: ${e.message}`); process.exitCode = 1; }
		}
	}
}
