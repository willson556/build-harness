// The run logic both job clocks share (lane 2 of the cjob migration, 2026-12-01): the server clock (lib/jobs-builtin.mjs) and
// `build-job exec` (tools/build-job.mjs, started by a systemd timer with no server) call the same functions, so a run leaves the
// same <UTC id>.{log,json} record whichever clock fired it. No server state in here: everything is passed in.
import { promises as fs, createWriteStream } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { baseEnv } from './bootenv.mjs';
import { claudeRun } from './runner.mjs';
import { parseAccounts } from './config.mjs';

/* The profiles a job can use: ACCOUNTS (the unit's setting) plus the ones added in Settings (DATA_DIR/accounts.json), as the server merges them
   (server.mjs). [{ name, dir|null }]. */
export async function accountList(dataDir, { spec, home = os.homedir() } = {}) {
	const list = parseAccounts(spec, home);
	let added = []; try { added = JSON.parse(await fs.readFile(path.join(dataDir, 'accounts.json'), 'utf8')); } catch {}
	for (const a of Array.isArray(added) ? added : []) if (a?.name && a?.dir && !list.some((x) => x.name === a.name)) list.push({ name: a.name, dir: a.dir });
	return list;
}
export const accountSpec = (list) => list.map((a) => `${a.name}:${a.dir || ''}`).join(',');

export const KEEP_RUNS = 200;
const exists = (p) => fs.access(p).then(() => true, () => false);
// run ids in UTC, so their order (newest last) never depends on the time zone (a TZ change, a DST night)
export const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
export const clip = (s, n) => { s = String(s ?? '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// "30s" / "10min" / "2h" / "1h30min" / a number of seconds -> ms
export function parseDuration(v, dflt = '15min') {
	const s = String(v ?? dflt).trim().toLowerCase();
	if (/^\d+$/.test(s)) return Number(s) * 1000;
	let ms = 0, rest = s;
	const re = /^(\d+(?:\.\d+)?)\s*(ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\s*/;
	while (rest) { const m = re.exec(rest); if (!m) throw new Error(`bad duration "${v}" (e.g. 30s, 10min, 2h)`); const n = Number(m[1]), u = m[2]; ms += n * (u === 'ms' ? 1 : /^s/.test(u) ? 1e3 : /^m/.test(u) ? 6e4 : /^h/.test(u) ? 36e5 : 864e5); rest = rest.slice(m[0].length); }
	if (!ms) throw new Error(`bad duration "${v}"`);
	return ms;
}

// "~" and relative cwds, as cjob's expanduser plus the projects folder for relative ones
export function cwdOf(job, home = os.homedir(), projects = null) {
	const c = String(job.cwd || '~');
	if (c === '~' || c.startsWith('~/')) return path.join(home, c.slice(1));
	if (path.isAbsolute(c)) return c;
	return path.join(projects || home, c);
}

// a promise raced against a timer: a hung NFS open/stat/read cannot be aborted, but the caller can stop waiting (the process exits at the end, a stuck thread is harmless)
export function bounded(p, ms, what = 'read') {
	let t;
	return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(`${what} timed out after ${ms} ms`), { code: 'ETIMEDOUT' })), ms); t.unref?.(); })]).finally(() => clearTimeout(t));
}

// the NAS_PROBE command (exit 0 = the share answers; a leading "~/" is the home folder); unset or missing = no check, as in cjob
export async function nasOk(probe, home = os.homedir()) {
	const p = probe && probe.startsWith('~/') ? path.join(home, probe.slice(2)) : probe;
	if (!p || !(await exists(p))) return true;
	return new Promise((resolve) => execFile(p, [], { timeout: 30_000 }, (err) => resolve(!err)));
}

/* bash -lc COMMAND in cwd, stdin /dev/null, output to `log` (a write stream). `run` is { kill(), stopped } and is filled in so the caller can
   stop the run. nice: wrap in `nice` (the server clock; a systemd unit has Nice=10 itself). extraEnv rides on top of the job's env. */
export function runCmd({ name, job, cwd, log, run, nice = true, extraEnv = {}, now = () => Date.now() }) {
	return new Promise((resolve) => {
		const ms = parseDuration(job.timeout);
		const env = { ...baseEnv(), ...Object.fromEntries(Object.entries(job.env || {}).map(([k, v]) => [k, String(v)])), BUILD_JOB: name, BUILD_JOB_NAME: name, ...extraEnv };
		const cmd = ['bash', '-lc', job.command];
		// nice 10, absolute like cjob's unit (Nice=10): nice's -n is relative to build's own niceness
		const argv = nice ? ['nice', '-n', String(Math.max(0, 10 - os.getPriority())), ...cmd] : cmd;
		const p = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
		let tail = '', timedOut = false;
		const take = (b) => { log.write(b); tail = (tail + b.toString()).slice(-4000); };
		p.stdout.on('data', take); p.stderr.on('data', take);
		const killAll = (sig) => { try { process.kill(-p.pid, sig); } catch {} };
		run.kill = () => { run.stopped = true; killAll('SIGTERM'); setTimeout(() => killAll('SIGKILL'), run.killGraceMs ?? 5000).unref?.(); };
		if (run.stopped) run.kill(); // stopped before the process existed
		const t = setTimeout(() => { timedOut = true; log.write(`\n[build] timed out after ${job.timeout}\n`); run.kill(); }, ms);
		p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, rc: -1, summary: e.message }); });
		p.on('close', (code, sig) => {
			clearTimeout(t);
			const last = tail.trim().split('\n').filter(Boolean).at(-1) || '';
			const why = timedOut ? `timed out after ${job.timeout}` : run.stopped ? 'stopped' : null;
			resolve({ ok: code === 0 && !why, rc: code ?? (sig ? 128 : -1), summary: why ? `${why}${last ? ': ' + last : ''}` : last });
		});
	});
}

/* A claude job, as cjob ran it: `claude -p PROMPT --output-format json --model M --permission-mode P [--max-turns N] [--allowedTools …]` in cwd, stdin
   closed, with the job's env on top of build's and CLAUDE_CONFIG_DIR of the job's account (cfgDir: a folder; null = Claude Code's default; undefined =
   leave the job's own env alone). --session-id is ours (a fresh uuid), so even a run that times out or dies has a transcript to link. The summary is the
   JSON `result`; cost, turns and is_error come from it. -> { ok, rc, summary, cost, turns, session, account, cwd } (the finishRun record). */
export async function runClaudeJob({ name, job, cwd, log, run, account = null, cfgDir, sessionId = randomUUID(), claude = claudeRun, env: baseE = baseEnv(), settings = null }) { // settings: --settings JSON (the default auto-compact point, lib/compaction.mjs scheduledSettings)
	const env = { ...baseE, ...Object.fromEntries(Object.entries(job.env || {}).map(([k, v]) => [k, String(v)])), BUILD_JOB: name, BUILD_JOB_NAME: name, CJOB_NAME: name };
	if (cfgDir === null) delete env.CLAUDE_CONFIG_DIR; else if (cfgDir) env.CLAUDE_CONFIG_DIR = cfgDir;
	const args = ['-p', job.prompt, '--output-format', 'json', '--session-id', sessionId, '--model', job.model || 'sonnet', '--permission-mode', job.permission_mode || 'bypassPermissions'];
	if (job.max_turns) args.push('--max-turns', String(job.max_turns)); if (settings) args.push('--settings', settings);
	if (job.allowed_tools?.length) args.push('--allowedTools', ...job.allowed_tools);
	log.write(`# $ ${clip(['claude', ...args].map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : JSON.stringify(a))).join(' '), 500)}${account ? `  (account ${account}${env.CLAUDE_CONFIG_DIR ? ', ' + env.CLAUDE_CONFIG_DIR : ''})` : ''}\n`);
	const base = { session: sessionId, ...(account ? { account } : {}), cwd };
	const r = await claude(args, { cwd, env, run, timeout: parseDuration(job.timeout) });
	if (r.stderr) log.write(r.stderr.endsWith('\n') ? r.stderr : r.stderr + '\n');
	if (r.timedOut) { log.write(`\n[build] timed out after ${job.timeout}\n`); return { ...base, ok: false, rc: 124, summary: `timed out after ${job.timeout}` }; }
	if (run.stopped) { log.write('\n[build] stopped\n'); return { ...base, ok: false, rc: 143, summary: 'stopped' }; }
	if (r.error && r.code == null) { log.write(`\n[build] ${r.error.message}\n`); return { ...base, ok: false, rc: 127, summary: r.error.message }; }
	let rc = r.code ?? (r.signal ? 128 : 1), summary = '', j = null;
	try { j = JSON.parse(r.stdout); summary = String(j.result || '').trim(); if (j.is_error) rc ||= 1; }
	catch { summary = r.stdout.trim().split('\n').filter(Boolean).at(-1) || r.stderr.trim().split('\n').filter(Boolean).at(-1) || ''; }
	log.write(`\n${j ? summary : r.stdout}\n`);
	return { ...base, ok: rc === 0, rc, summary, cost: j?.total_cost_usd ?? null, turns: j?.num_turns ?? null, session: (j?.session_id && /^[0-9a-f-]{36}$/i.test(j.session_id) ? j.session_id : sessionId) };
}

// open a run's log: DATA/jobs-state/<name>/runs/<id>.log
export async function openLog(stateDir, name, id) {
	const dir = path.join(stateDir, name, 'runs'), logPath = path.join(dir, `${id}.log`);
	await fs.mkdir(dir, { recursive: true });
	return { dir, logPath, log: createWriteStream(logPath, { flags: 'a' }) };
}

/* End a run: close the log, write <id>.json (the one record format both clocks use), prune. rec = { ok, rc, summary, cost?, turns?, session? }.
   Returns the record as written. */
export async function finishRun({ dir, id, logPath, log, trigger, start, end, rec }) {
	await new Promise((r) => { log.once('error', r); log.end(r); }); // a broken log stream must not stop the record being written
	const out = { ok: Boolean(rec.ok), rc: rec.rc ?? (rec.ok ? 0 : 1), trigger, start: start / 1000, duration: Math.round((end - start) / 100) / 10,
		summary: clip(rec.summary, 2000), log: logPath, ...(rec.cost != null ? { cost_usd: rec.cost } : {}), ...(rec.turns != null ? { turns: rec.turns } : {}), ...(rec.session ? { session_id: rec.session } : {}), ...(rec.account ? { account: rec.account } : {}), ...(rec.cwd && rec.account ? { cwd: rec.cwd } : {}), ...(rec.skipped ? { skipped: true } : {}) };
	await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(out, null, 1));
	await pruneRuns(dir);
	return out;
}

export async function pruneRuns(dir) {
	try { const js = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort(); for (const f of js.slice(0, Math.max(0, js.length - KEEP_RUNS))) { await fs.rm(path.join(dir, f), { force: true }); await fs.rm(path.join(dir, f.replace(/\.json$/, '.log')), { force: true }); } } catch {}
}

// ok of the newest record in a runs dir (null = none), for the push rules; read BEFORE this run's record is written
export async function lastOk(dir) {
	try {
		const js = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort();
		for (const f of js.reverse().slice(0, 30)) { try { const r = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')); if (!r.skipped) return Boolean(r.ok); } catch {} }
	} catch {}
	return null;
}

/* cjob's push rules (tools/cjob/cjob record()): a failure pushes only on the ok -> failed transition (a job that runs every minute
   cannot spam the phone), "recovered" once when it comes back, notify = always pushes every success, never = nothing.
   prevOk: null = no earlier run. -> argv for the `notify` CLI, or null. */
export function pushArgs(name, job, out, prevOk) {
	const first = (String(out.summary || '').split('\n')[0] || '').slice(0, 200), wasOk = prevOk == null || prevOk;
	if (!out.ok && job.notify !== 'never' && wasOk) return ['-t', `job ✗ ${name}`, '-p', '4', '--tags', 'x', `exit ${out.rc} after ${out.duration}s\n${first}`];
	if (out.ok && job.notify === 'always') return ['-t', `job ✓ ${name}`, '-p', '3', '--tags', 'white_check_mark', first || 'ok'];
	if (out.ok && !wasOk && job.notify !== 'never') return ['-t', `job ↺ ${name} recovered`, '-p', '3', '--tags', 'white_check_mark', first || 'ok'];
	return null;
}

// a run asked for by hand through systemd (the panel's Run, `build-job run`) cannot pass an argument to the template unit: a marker file says so
export const markManual = async (stateDir, name) => { await fs.mkdir(path.join(stateDir, name), { recursive: true }); await fs.writeFile(path.join(stateDir, name, 'manual'), String(Date.now())); };
export const clearManual = (stateDir, name) => fs.rm(path.join(stateDir, name, 'manual'), { force: true }).catch(() => {});
export async function takeManual(stateDir, name, maxAgeMs = 120_000) {
	const f = path.join(stateDir, name, 'manual');
	try { const t = Number(await fs.readFile(f, 'utf8')); await fs.rm(f, { force: true }); return Date.now() - t < maxAgeMs; } catch { return false; }
}
