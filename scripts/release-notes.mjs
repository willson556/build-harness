#!/usr/bin/env node
// What's new (docs/features/release-notes.md): the git side, for deploy.sh, ship.sh and a one-off backfill. The server never runs git;
// this writes drop files into DATA_DIR/release-notes/inbox/ (temp + rename) and the server reads them (lib/release-notes.mjs).
//
//   release-notes.mjs drop --repo R --data D --kind deploy|page|rollback --to SHA [--from SHA] [--nudge URL]
//       the commits from..to (to alone when from is missing or unknown) as one entry; --nudge POSTs URL so the server reads it now
//   release-notes.mjs check --repo R [--base master] [--head HEAD]
//       the ship lane's rule: exit 1 (and say how to fix it) when the branch changes app/ or voice-svc/ and no commit has a Release-Note line
//   release-notes.mjs backfill --repo R --data D [--until SHA]
//       every commit from the first one to --until (default master), one "history" entry per day; the server skips commits it has,
//       and Haiku writes a line for each commit (they all predate the trailer)
import { execFileSync } from 'node:child_process';
import { writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { LOG_FORMAT, parseLog, branchNeedsNote, TRAILER, AREAS } from '../app/lib/release-notes-core.mjs';

const MAX = 400;
const git = (repo, ...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
const ok = (repo, ...a) => { try { git(repo, ...a); return true; } catch { return false; } };
const arg = (argv, k, d = '') => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1] ?? d; };
const commit = (repo, ref) => (ref && ok(repo, 'cat-file', '-e', `${ref}^{commit}`) ? git(repo, 'rev-parse', ref).trim() : '');

export function rangeCommits(repo, from, to) {
	const t = commit(repo, to); if (!t) throw new Error(`no commit ${to}`);
	const f = commit(repo, from);
	// a rollback (to is older than from) has no new commits; an unknown from: just the commit itself
	const args = f ? [t, '--not', f] : ['-1', t];
	return parseLog(git(repo, 'log', `--max-count=${MAX}`, `--format=${LOG_FORMAT}`, ...args)).reverse();
}
export function writeDrop(data, name, body) {
	const dir = path.join(data, 'release-notes', 'inbox'); mkdirSync(dir, { recursive: true });
	const f = path.join(dir, `${name}.json`), t = path.join(dir, `.${name}.tmp`);
	writeFileSync(t, JSON.stringify(body)); renameSync(t, f); return f;
}
// git log by day (local time) -> history entries, oldest day first
export function byDay(commits) {
	const days = new Map();
	for (const c of commits) { const d = new Date(c.at); const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; if (!days.has(k)) days.set(k, []); days.get(k).push(c); }
	return [...days.values()].map((list) => ({ kind: 'history', at: Math.max(...list.map((c) => c.at)), to: list[list.length - 1].sha, commits: list }));
}

async function main(argv) {
	const [cmd, ...rest] = argv, repo = arg(rest, '--repo', process.cwd());
	if (cmd === 'drop') {
		const data = arg(rest, '--data'), kind = arg(rest, '--kind', 'deploy'), to = arg(rest, '--to'), from = arg(rest, '--from'), nudge = arg(rest, '--nudge');
		if (!data || !to) throw new Error('drop needs --data and --to');
		const commits = kind === 'rollback' ? [] : rangeCommits(repo, from, to);
		const entry = { kind, at: Date.now(), to: commit(repo, to) || to, ...(commit(repo, from) ? { from: commit(repo, from) } : {}), commits };
		const f = writeDrop(data, `${Date.now()}-${kind}-${entry.to.slice(0, 12)}`, entry);
		const told = commits.filter((c) => c.notes.length).length;
		console.log(`release notes: ${commits.length} commit(s), ${told} with a note -> ${f}`);
		if (nudge) { try { await fetch(nudge, { method: 'POST', signal: AbortSignal.timeout(5000) }); } catch {} } // the server's 60 s poll reads it anyway
		return 0;
	}
	if (cmd === 'check') {
		const base = arg(rest, '--base', 'master'), head = arg(rest, '--head', 'HEAD');
		const changed = git(repo, 'diff', '--name-only', `${base}...${head}`).split('\n').filter(Boolean);
		const commits = parseLog(git(repo, 'log', `--format=${LOG_FORMAT}`, `${base}..${head}`));
		if (!branchNeedsNote(changed, commits)) return 0;
		console.error(`ship: NOT queued: this branch changes app/ or voice-svc/ but none of its commits has a "${TRAILER}:" line (every change carries a user-facing recap).
Add one to your last commit, for example:
  git commit --amend --no-edit --trailer "${TRAILER}: Voice: Conversation mode waits 2 seconds of silence before it answers."
One plain sentence about what the user will notice; start with an area (${AREAS.join(', ')}) or "Fixed:" when one fits.
Nothing a user would notice (tests, refactors, scripts): "${TRAILER}: none". A hand-made emergency fix can ship with --no-note.`);
		return 1;
	}
	if (cmd === 'backfill') {
		const data = arg(rest, '--data'); if (!data) throw new Error('backfill needs --data');
		const until = commit(repo, arg(rest, '--until', 'master')); if (!until) throw new Error('no such --until');
		const commits = parseLog(git(repo, 'log', '--reverse', `--format=${LOG_FORMAT}`, until));
		const entries = byDay(commits);
		const f = writeDrop(data, `${Date.now()}-history`, { entries });
		console.log(`release notes backfill: ${commits.length} commits in ${entries.length} days -> ${f}`);
		return 0;
	}
	console.error('usage: release-notes.mjs drop|check|backfill ... (see the top of this file)'); return 2;
}
if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`release-notes: ${e.message}`); process.exitCode = 2; });
