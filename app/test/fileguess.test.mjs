// guessRel(): where a relative file reference lives when it is not under the session's folder
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guessRel, mentions, tailStats } from '../lib/fileguess.mjs';

const R = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fguess-')));
const w = (p, t = 'x') => { const f = path.join(R, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return f; };
test.after(() => fs.rmSync(R, { recursive: true, force: true }));
const proj = path.join(R, 'ws', 'proj'), opts = (o = {}) => ({ cwd: proj, transcript: null, roots: [path.join(R, 'ws'), path.join(R, 'home')], projects: path.join(R, 'ws'), home: path.join(R, 'home'), ...o });

test('mentions: absolute paths ending in the reference, latest first, and cwds', () => {
	const t = `{"cwd":"/a/b"} read /a/b/app/lib/x.mjs then "/c/wt/app/lib/x.mjs" and /a/lib/x.mjs.bak-old ~/p/lib/x.mjs, {"cwd":"/c/wt"}`;
	const m = mentions(t, 'lib/x.mjs', '/h');
	assert.deepEqual(m.paths, ['/h/p/lib/x.mjs', '/c/wt/app/lib/x.mjs', '/a/b/app/lib/x.mjs']);
	assert.deepEqual(m.cwds, ['/c/wt', '/a/b']);
	assert.deepEqual(mentions('see /a/../etc/lib/x.mjs', 'lib/x.mjs').paths, []);
});

test('one folder down, in a worktree, a parent, a sibling checkout, the workspace', async () => {
	const a = w('ws/proj/app/lib/board.mjs');
	assert.deepEqual(await guessRel('lib/board.mjs', opts()), [a]);
	assert.deepEqual(await guessRel('./lib/board.mjs', opts()), [a]);
	const wt = w('ws/proj/.claude/worktrees/feat/app/test/new.test.mjs');
	assert.deepEqual(await guessRel('app/test/new.test.mjs', opts()), [wt]);
	const up = w('ws/proj/docs/A.md');
	assert.deepEqual(await guessRel('docs/A.md', opts({ cwd: path.join(proj, 'app', 'gone') })), [up]); // a folder that no longer exists
	const sib = w('ws/proj-wt/app/only.mjs');
	assert.deepEqual(await guessRel('app/only.mjs', opts()), [sib]);
	const other = w('ws/maple/docs/HOTKEYS.md');
	assert.deepEqual(await guessRel('docs/HOTKEYS.md', opts({ cwd: path.join(R, 'home') })), [other]);
});

test('the chat\'s own mention wins over a newer file elsewhere; newest first within a tier', async () => {
	const old = w('ws/proj/.claude/worktrees/one/app/z.mjs'), neu = w('ws/proj/.claude/worktrees/two/app/z.mjs');
	fs.utimesSync(old, new Date(Date.now() - 86400e3), new Date(Date.now() - 86400e3));
	assert.deepEqual(await guessRel('app/z.mjs', opts()), [neu, old]);
	const tr = w('home/t.jsonl', JSON.stringify({ cwd: proj, text: `edited ${old}` }) + '\n');
	assert.equal((await guessRel('app/z.mjs', opts({ transcript: tr })))[0], old);
	const far = w('ws/far/deep/er/q.mjs'), tr2 = w('home/t2.jsonl', JSON.stringify({ cwd: path.join(R, 'ws/far/deep') }) + '\n');
	assert.deepEqual(await guessRel('er/q.mjs', opts({ transcript: tr2 })), [far]); // a folder the chat worked in
});

test('nothing outside the roots, no .., no absolute, nothing when it does not exist', async () => {
	const out = w('outside/sec/f.txt'), tr = w('home/t3.jsonl', `read ${out}\n{"cwd":"${path.join(R, 'outside')}"}`);
	assert.deepEqual(await guessRel('sec/f.txt', opts({ transcript: tr })), []);
	assert.deepEqual(await guessRel('../proj/docs/A.md', opts()), []);
	assert.deepEqual(await guessRel('/etc/passwd', opts()), []);
	assert.deepEqual(await guessRel('no/such.md', opts()), []);
});

test('the transcript tail is read once for concurrent and repeated calls, and again when the file changes', async () => {
	const tr = w('home/shared.jsonl', JSON.stringify({ cwd: proj }) + '\n');
	const before = tailStats.reads;
	await Promise.all([1, 2, 3, 4, 5].map((i) => guessRel(`nope/${i}.mjs`, opts({ transcript: tr }))));
	await guessRel('nope/6.mjs', opts({ transcript: tr }));
	assert.equal(tailStats.reads - before, 1);
	fs.appendFileSync(tr, '{"x":1}\n');
	await guessRel('nope/7.mjs', opts({ transcript: tr }));
	assert.equal(tailStats.reads - before, 2);
});
