#!/usr/bin/env node
// Auto-rename prompt check on real chats (Ben, 2026-12-08): for the N most recent chats in build's store, print the current title,
// what master's naming prompt says now, what this tree's prompt says, and the topic check (keep: true) against both the current
// title and the new one (the new one should be kept: a title that is stable on the same chat). Makes real small-model calls
// (about 4 per chat, RENAME_MODEL or haiku); read-only: nothing is renamed.
//   node tools/autoname-compare.mjs [--n=20] [--json=out.json] [--no-old]
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), lib = path.join(here, '..', 'lib');
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const N = Number(arg('n', 20)), OUT = arg('json', ''), OLD = !process.argv.includes('--no-old');
const HOME = os.homedir(), DATA = process.env.DATA_DIR || path.join(HOME, '.local/state/build');
const dirs = { personal: path.join(HOME, '.claude'), work: path.join(HOME, '.claude-work') };

const { nameChat, readTurns } = await import(path.join(lib, 'autoname.mjs'));
let oldName = null, oldFile = path.join(lib, '.autoname-master.tmp.mjs');
if (OLD) { writeFileSync(oldFile, execFileSync('git', ['show', 'master:app/lib/autoname.mjs'], { cwd: here })); oldName = (await import(oldFile)).nameChat; }

function find(id, cwd, account) {
	const projects = path.join(dirs[account] || dirs.personal, 'projects');
	const guess = path.join(projects, String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
	return existsSync(guess) ? guess : null;
}
function envFor(account) {
	const env = { ...process.env }; for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE') delete env[k];
	delete env.CLAUDE_CONFIG_DIR; if (account === 'work') env.CLAUDE_CONFIG_DIR = dirs.work; return env;
}
const folderOf = (cwd) => (cwd && path.resolve(cwd) !== HOME ? path.basename(cwd) : '');

const meta = JSON.parse(readFileSync(path.join(DATA, 'meta.json'), 'utf8')).sessions || {};
const picked = [];
for (const [id, m] of Object.entries(meta).sort((a, b) => (b[1].lastResultAt || 0) - (a[1].lastResultAt || 0))) {
	if (picked.length >= N) break;
	if (!m.title || m.concierge || m.job || m.origin === 'job' || m.meeting || id.startsWith('app-')) continue;
	const file = find(id, m.cwd, m.account || 'personal'); if (!file) continue;
	const turns = await readTurns(file); if (turns.length < 4) continue;
	picked.push({ id, m, file, turns: turns.length, account: m.account || 'personal' });
}

let done = 0;
const tryName = (fn) => fn().catch((e) => `(error: ${String(e?.message || e).slice(0, 60)})`);
async function one(c) {
	const o = { env: envFor(c.account), cwd: HOME, project: folderOf(c.m.cwd) };
	const cur = c.m.title;
	const [oldT, newT, keepCur] = await Promise.all([
		OLD ? tryName(() => oldName(c.file, { ...o, current: cur })) : null,
		tryName(() => nameChat(c.file, { ...o, current: cur })),
		tryName(() => nameChat(c.file, { ...o, current: cur, keep: true })),
	]);
	const keepNew = newT && !newT.startsWith('(error') ? await tryName(() => nameChat(c.file, { ...o, current: newT, keep: true })) : null;
	process.stderr.write(`${++done}/${picked.length}\n`);
	return { id: c.id.slice(0, 8), account: c.account, folder: o.project, messages: c.turns, ben: c.m.titleByUser && !c.m.titleAuto, current: cur, old: oldT, new: newT, checkCurrent: keepCur ?? 'KEEP', checkNew: keepNew ?? 'KEEP' };
}
const rows = []; const queue = [...picked];
await Promise.all([0, 1, 2, 3].map(async () => { while (queue.length) rows.push(await one(queue.shift())); }));
rows.sort((a, b) => picked.findIndex((p) => p.id.startsWith(a.id)) - picked.findIndex((p) => p.id.startsWith(b.id)));
if (OLD) rmSync(oldFile, { force: true });
if (OUT) writeFileSync(OUT, JSON.stringify(rows, null, 2));
const w = (s, n) => String(s ?? '').padEnd(n).slice(0, n);
console.log(`${w('chat', 9)}${w('msgs', 5)}${w('current', 33)}${OLD ? w('old prompt now', 33) : ''}${w('new prompt', 33)}${w('check: current', 33)}check: new`);
for (const r of rows) console.log(`${w(r.id, 9)}${w(r.messages, 5)}${w(r.current + (r.ben ? ' *' : ''), 33)}${OLD ? w(r.old, 33) : ''}${w(r.new, 33)}${w(r.checkCurrent, 33)}${r.checkNew}`);
console.log('\n* = named by Ben (never replaced automatically). check = the topic check (keep: true): KEEP or the title it would switch to.');
