// Remove what a test run leaves behind: the transcripts of the sessions it started (they would
// show up in Sean's Archive), their folders in ~/.claude/projects, and the scratch dir itself.
//   node test/cleanup.mjs <scratch dir> [more…]
//
// This exists so nobody types `rm -rf ~/.claude/projects/$enc` again. The danger list stops that
// every time, and it is right to: with $enc empty, it deletes every session and every project's
// memory. Here the folder name is computed and checked instead of trusted.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listSessions, deleteSession } from '@anthropic-ai/claude-agent-sdk';

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const TMP = [...new Set(['/tmp', '/var/tmp', fs.realpathSync(os.tmpdir())])];
const encode = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-'); // how Claude Code names a project's folder

const dirs = process.argv.slice(2).map((d) => path.resolve(d));
if (!dirs.length) { console.error('usage: node test/cleanup.mjs <scratch dir> [more…]'); process.exit(2); }
for (const d of dirs) {
	if (!TMP.some((t) => d.startsWith(t + path.sep))) { console.error(`refusing ${d}: a test scratch dir lives under ${TMP.join(' or ')}`); process.exit(2); }
}
const under = (p) => dirs.some((d) => p === d || p.startsWith(d + path.sep));

// every folder a test session could have run in: the scratch dirs, what is inside them, and
// whatever the session store remembers (the dir may already be gone)
const cwds = new Set(dirs);
const walk = (d, depth) => {
	let entries = []; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
	for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules') { const p = path.join(d, e.name); cwds.add(p); if (depth < 3) walk(p, depth + 1); }
};
for (const d of dirs) walk(d, 1);

const mine = (await listSessions()).filter((s) => under(s.cwd || '')); // cwd is missing on image-first sessions
for (const s of mine) { cwds.add(s.cwd); await deleteSession(s.sessionId).catch((e) => console.error(`  ${s.sessionId}: ${e.message}`)); }

let folders = 0;
for (const cwd of cwds) {
	const name = encode(cwd); const folder = path.join(PROJECTS, name);
	if (!name || path.dirname(folder) !== PROJECTS || !fs.existsSync(folder)) continue;
	fs.rmSync(folder, { recursive: true, force: true }); folders++;
}
for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });

console.log(`deleted ${mine.length} test session${mine.length === 1 ? '' : 's'}, ${folders} transcript folder${folders === 1 ? '' : 's'}, ${dirs.length} scratch dir${dirs.length === 1 ? '' : 's'}`);
