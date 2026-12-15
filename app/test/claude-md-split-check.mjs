// One-off check for the CLAUDE.md split (roadmap stage 9, 2026-11-26):
//   node app/test/claude-md-split-check.mjs <old-rev> <new-rev>
// Every non-empty line of CLAUDE.md at <old-rev> must appear (whitespace-normalised) in CLAUDE.md or in some
// docs/features/*.md at <new-rev>. Prints each missing line and exits 1 when there are any.
import { execFileSync } from 'node:child_process';
const [oldRev, newRev] = process.argv.slice(2);
if (!oldRev || !newRev) { console.error('usage: claude-md-split-check.mjs <old-rev> <new-rev>'); process.exit(2); }
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 << 20 });
const norm = (l) => l.replace(/\s+/g, ' ').trim();
const lines = (t) => t.split('\n').map(norm).filter(Boolean);
const have = new Set(lines(git('show', `${newRev}:CLAUDE.md`)));
for (const f of git('ls-tree', '-r', '--name-only', newRev, 'docs/features/').split('\n').filter((f) => f.endsWith('.md')))
	for (const l of lines(git('show', `${newRev}:${f}`))) have.add(l);
const oldLines = lines(git('show', `${oldRev}:CLAUDE.md`));
const missing = oldLines.filter((l) => !have.has(l));
for (const l of missing) console.log('MISSING:', l.length > 200 ? l.slice(0, 200) + '...' : l);
console.log(`${oldLines.length} non-empty lines in ${oldRev}:CLAUDE.md, ${missing.length} missing from ${newRev}`);
process.exit(missing.length ? 1 : 0);
