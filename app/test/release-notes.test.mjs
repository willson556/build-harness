// What's new (lib/release-notes.mjs, lib/release-notes-core.mjs, scripts/release-notes.mjs): parsing, the store, the push rules, the ship check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseNote, notesOf, parseLog, branchNeedsNote, parseGenerated, entryNotes, tellable, releaseLines, LOG_FORMAT } from '../lib/release-notes-core.mjs';
import { ReleaseNotes, cleanEntry, pushBody, fallbackNote } from '../lib/release-notes.mjs';

const SCRIPT = path.join(import.meta.dirname, '../../scripts/release-notes.mjs');
const sha = (n) => n.toString(16).padStart(10, '0') + 'a'.repeat(30);
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'rn-test-'));

test('parseNote: areas, Fixed, none, unknown prefixes stay in the text', () => {
	assert.deepEqual(parseNote('Voice: waits 2 s.'), { text: 'Waits 2 s.', area: 'Voice', fixed: false });
	assert.deepEqual(parseNote('Fixed: Files: CSV opens again'), { text: 'CSV opens again', area: 'Files', fixed: true });
	assert.deepEqual(parseNote('phone app: fix: widget shows'), { text: 'Widget shows', area: 'Phone app', fixed: true });
	assert.deepEqual(parseNote('Note: a colon inside'), { text: 'Note: a colon inside', area: null, fixed: false });
	assert.deepEqual(parseNote('none'), { none: true });
	assert.deepEqual(parseNote('None.'), { none: true });
	assert.equal(parseNote('   '), null);
	assert.ok(parseNote('x'.repeat(500)).text.length <= 300);
});

test('notesOf: several lines, duplicates dropped, none only when alone', () => {
	assert.deepEqual(notesOf(['Voice: a', 'voice: A', 'none']).notes.map((n) => n.text), ['A']);
	assert.equal(notesOf(['Voice: a', 'none']).none, false);
	assert.equal(notesOf(['none']).none, true);
	assert.deepEqual(notesOf([]), { notes: [], none: false });
});

test('parseLog reads the git format: trailers, chat link, several notes', () => {
	const rec = (s, subj, notes, chat = '') => `${s}\x1f1797400000\x1f${subj}\x1f${notes.join('\x1d')}\x1f${chat}\x1e\n`;
	const out = parseLog(rec(sha(1), 'one', ['Voice: a', 'Fixed: b']) + rec(sha(2), 'two', ['none'], 'https://x/#/s/3c0d5b0c-01c7-4f4b-91ed-1f577a34adcc') + rec(sha(3), 'three', []));
	assert.equal(out.length, 3);
	assert.equal(out[0].notes.length, 2); assert.equal(out[0].at, 1797400000000);
	assert.equal(out[1].none, true); assert.equal(out[1].chat, '3c0d5b0c-01c7-4f4b-91ed-1f577a34adcc');
	assert.deepEqual(out[2].notes, []); assert.equal(out[2].none, false);
});

test('branchNeedsNote: only app/ (not app/test) and voice-svc/ (not tests) changes need one; any note or none on the branch is enough', () => {
	const bare = [{ notes: [], none: false }];
	assert.equal(branchNeedsNote(['app/lib/x.mjs'], bare), true);
	assert.equal(branchNeedsNote(['voice-svc/speech/a.py'], bare), true);
	assert.equal(branchNeedsNote(['app/test/x.test.mjs', 'docs/a.md', 'scripts/a.mjs', 'voice-svc/tests/t.py'], bare), false);
	assert.equal(branchNeedsNote(['app/lib/x.mjs'], [...bare, { notes: [], none: true }]), false);
	assert.equal(branchNeedsNote(['app/lib/x.mjs'], [{ notes: [{ text: 'a' }], none: false }]), false);
});

test('parseGenerated: one JSON per line, unknown shas and junk ignored', () => {
	const a = sha(1), b = sha(2);
	const m = parseGenerated(`here you go\n{"sha":"${a.slice(0, 10)}","note":"Voice: a"}\n{"sha":"${b.slice(0, 10)}","note":"none"}\n{"sha":"ffffffffff","note":"x"}\n{bad`, [a, b]);
	assert.equal(m.get(a).notes[0].area, 'Voice'); assert.equal(m.get(b).none, true); assert.equal(m.size, 2);
});

test('entryNotes and tellable: written notes, generated ones marked; history and rollback never tell', () => {
	const e = { kind: 'deploy', commits: [{ sha: sha(1), subject: 's1', notes: [{ text: 'A', area: null, fixed: false }] }, { sha: sha(2), subject: 's2', notes: [], none: false }] };
	const gen = (s) => (s === sha(2) ? { notes: [{ text: 'B', area: 'Files', fixed: false }] } : null);
	const ns = entryNotes(e, gen);
	assert.deepEqual(ns.map((n) => [n.text, Boolean(n.generated)]), [['A', false], ['B', true]]);
	assert.equal(tellable(e), true);
	assert.equal(tellable({ ...e, kind: 'history' }), false);
	assert.equal(tellable({ kind: 'deploy', commits: [{ sha: sha(2), notes: [] }] }), false); // generated only: shown, not pushed
	assert.equal(tellable({ kind: 'update', notes: [{ text: 'x' }], commits: [] }), true);
});

test('releaseLines: private words drop the line, never rewrite it', () => {
	const commits = [{ notes: [{ text: 'Works on myhost now', area: null }, { text: 'Faster search', area: 'Search', fixed: false }, { text: 'Crash on open', area: null, fixed: true }] }];
	assert.deepEqual(releaseLines(commits, /secret/, /\bmyhost\b/), ['Search: Faster search', 'Fixed: Crash on open']);
});

test('cleanEntry refuses junk and keeps the shape', () => {
	assert.throws(() => cleanEntry({ kind: 'nope', at: 1 }), /kind/);
	assert.throws(() => cleanEntry({ kind: 'deploy', at: 0 }), /at/);
	assert.throws(() => cleanEntry({ kind: 'deploy', at: 1, to: 'zz' }), /to/);
	const e = cleanEntry({ kind: 'deploy', at: 5, commits: [{ sha: sha(1), subject: 'x', notes: [{ text: ' A ', area: 'Bogus' }], chat: 'not-a-uuid' }, { sha: 'short' }] });
	assert.equal(e.commits.length, 1); assert.deepEqual(e.commits[0].notes, [{ text: 'A', area: null, fixed: false }]); assert.equal(e.commits[0].chat, undefined);
});

test('pushBody and fallbackNote', () => {
	assert.equal(pushBody([{ text: 'Waits 2 s.', area: 'Voice' }, { text: 'b' }, { text: 'c' }]), 'Voice: Waits 2 s, and 2 more');
	assert.equal(pushBody([{ text: 'Crash gone', fixed: true }]), 'Fixed: Crash gone');
	assert.deepEqual(fallbackNote("A chat whose folder is gone says so (409: 'x') instead").map((n) => n.text), ['A chat whose folder is gone says so']);
});

function fakeNotifier({ active = false, quiet = null } = {}) {
	const sent = []; return { sent, settings: { quiet }, active: () => active, external: async (args, o) => { sent.push({ args, o }); return 1; } };
}
const entry = (n, at, notes = [{ text: `Note ${n}`, area: 'Voice', fixed: false }], kind = 'deploy') => ({ kind, at, to: sha(n), commits: [{ sha: sha(n), at, subject: `s${n}`, notes, none: !notes.length }] });

test('ReleaseNotes: inbox ingest, dedupe by commit, list order, unseen and seen, survives a reload', async () => {
	const dir = await tmp(), feed = []; let t = 1000;
	const rn = new ReleaseNotes({ dir, feed: { send: (e) => feed.push(e) }, cfg: { holdMs: 0, gapMs: 0, pollMs: 1e9, generate: false, retryMs: 1e9 }, now: () => t });
	await rn.loadOnce();
	await fs.writeFile(path.join(dir, 'inbox', '1-a.json'), JSON.stringify(entry(1, 100)));
	await fs.writeFile(path.join(dir, 'inbox', '2-b.json'), JSON.stringify({ entries: [entry(2, 300), entry(1, 400)] })); // sha 1 again: dropped
	await fs.writeFile(path.join(dir, 'inbox', '3-c.json'), '{bad');
	assert.equal(await rn.ingest(), 2);
	assert.deepEqual((await fs.readdir(path.join(dir, 'inbox'))).sort(), ['3-c.json.bad']);
	const l = await rn.list();
	assert.deepEqual(l.entries.map((e) => e.to), [sha(2), sha(1)]);
	assert.equal(l.latest, 2); assert.equal(l.entries[0].unseen, true);
	assert.equal(feed.filter((e) => e.t === 'notes').length, 2);
	let u = await rn.unseen(); assert.equal(u.count, 2); assert.equal(u.first[0].text, 'Note 2');
	u = await rn.unseen(1); assert.equal(u.count, 1);
	await rn.seen(2);
	assert.equal((await rn.unseen()).count, 0);
	const again = new ReleaseNotes({ dir, cfg: rn.cfg }); const l2 = await again.list();
	assert.equal(l2.entries.length, 2); assert.equal(l2.seenUpTo, 2);
	assert.equal(await again.add(entry(2, 999)), null, 'a known commit adds nothing after a reload too');
	rn.stop(); again.stop(); await fs.rm(dir, { recursive: true });
});

test('ReleaseNotes: the generated fallback fills commits with no line, in batches; three failures fall back to the subject', async () => {
	const dir = await tmp(); const asked = [];
	const ask = async (prompt) => { asked.push(prompt); const shas = [...prompt.matchAll(/"sha": "([0-9a-f]{10})"/g)].map((m) => m[1]); return shas.map((s) => `{"sha":"${s}","note":"Files: tables zoom"}`).join('\n'); };
	const rn = new ReleaseNotes({ dir, ask, cfg: { holdMs: 0, gapMs: 0, pollMs: 1e9, generate: true, retryMs: 1e9 } });
	await rn.loadOnce();
	const commits = Array.from({ length: 30 }, (_, i) => ({ sha: sha(1000 + i), at: 1, subject: `c${i}`, notes: [], none: false }));
	await rn.add({ kind: 'history', at: 10, commits });
	await rn.generate();
	assert.equal(asked.length, 2, '25 + 5');
	const v = (await rn.list()).entries[0];
	assert.equal(v.pending, 0); assert.ok(v.notes.every((n) => n.generated && n.area === 'Files'));
	// a model that answers nothing usable
	const dir2 = await tmp(); let calls = 0;
	const rn2 = new ReleaseNotes({ dir: dir2, ask: async () => { calls++; return 'sorry'; }, cfg: { holdMs: 0, gapMs: 0, pollMs: 1e9, generate: true, retryMs: 1e9 } });
	await rn2.add({ kind: 'deploy', at: 10, commits: [{ sha: sha(7), at: 1, subject: 'Faster sidebar (perf numbers inside)', notes: [], none: false }] });
	for (let i = 0; i < 3; i++) await rn2.generate();
	assert.equal(calls, 3);
	const n = (await rn2.list()).entries[0].notes; assert.equal(n[0].text, 'Faster sidebar'); assert.equal(n[0].generated, true);
	rn.stop(); rn2.stop(); await fs.rm(dir, { recursive: true }); await fs.rm(dir2, { recursive: true });
});

test('ReleaseNotes push: held, one per gap, none in quiet hours or while a page is in use, off when tell is not push', async () => {
	const dir = await tmp(); let t = 1_800_000_000_000;
	const n = fakeNotifier();
	const rn = new ReleaseNotes({ dir, notifier: n, link: 'https://b/#/whats-new', cfg: { holdMs: 1e9, gapMs: 3 * 3600_000, pollMs: 1e9, generate: false, retryMs: 1e9 }, now: () => t });
	await rn.add(entry(1, 1)); await rn.add(entry(2, 2));
	assert.equal(await rn.pushNow(), 1);
	assert.equal(n.sent.length, 1);
	assert.deepEqual(n.sent[0].args.slice(0, 4), ['-t', 'build updated', '--click', 'https://b/#/whats-new']);
	assert.equal(n.sent[0].args[4], 'Voice: Note 2, and 1 more');
	assert.equal(n.sent[0].o.toast, false); assert.equal(n.sent[0].o.sw, 'RELEASE_NOTES_NOTIFY');
	await rn.add(entry(3, 3)); t += 3600_000;
	assert.equal(await rn.pushNow(), 0, 'inside the gap'); assert.equal(n.sent.length, 1);
	t += 3 * 3600_000; n.settings.quiet = { from: '00:00', to: '23:59' };
	assert.equal(await rn.pushNow(), 0, 'quiet hours'); n.settings.quiet = null;
	n.active = () => true;
	assert.equal(await rn.pushNow(), 0, 'a page in use showed the toast'); assert.equal(rn.state.pushedUpTo, 3);
	n.active = () => false; await rn.add(entry(4, 4)); await rn.add(entry(5, 5, [], 'deploy'));
	await rn.setTell('app'); assert.equal(await rn.pushNow(), 0);
	await rn.setTell('push'); assert.equal(await rn.pushNow(), 1); assert.equal(n.sent.at(-1).args[4], 'Voice: Note 4');
	await assert.rejects(rn.setTell('loud'), /tell is/);
	rn.stop(); await fs.rm(dir, { recursive: true });
});

test('scripts/release-notes.mjs: drop, check refuses an app change with no line, backfill by day', async () => {
	const dir = await tmp(), repo = path.join(dir, 'repo'), data = path.join(dir, 'data');
	const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } });
	await fs.mkdir(path.join(repo, 'app/lib'), { recursive: true });
	execFileSync('git', ['init', '-q', '-b', 'master', repo]);
	g('config', 'core.hooksPath', '/dev/null');
	await fs.writeFile(path.join(repo, 'README'), 'x'); g('add', '.'); g('commit', '-qm', 'first');
	const base = g('rev-parse', 'HEAD').trim();
	g('checkout', '-qb', 'feat');
	await fs.writeFile(path.join(repo, 'app/lib/a.mjs'), '1'); g('add', '.'); g('commit', '-qm', 'add a');
	const run = (...a) => spawnSync(process.execPath, [SCRIPT, ...a], { encoding: 'utf8' });
	let r = run('check', '--repo', repo, '--base', 'master');
	assert.equal(r.status, 1); assert.match(r.stderr, /Release-Note/);
	g('commit', '-q', '--amend', '--no-edit', '--trailer', 'Release-Note: Voice: it talks');
	r = run('check', '--repo', repo, '--base', 'master'); assert.equal(r.status, 0, r.stderr);
	r = run('drop', '--repo', repo, '--data', data, '--kind', 'deploy', '--from', base, '--to', 'HEAD'); assert.equal(r.status, 0, r.stderr);
	const inbox = path.join(data, 'release-notes', 'inbox'); const [f] = await fs.readdir(inbox);
	const e = JSON.parse(await fs.readFile(path.join(inbox, f), 'utf8'));
	assert.equal(e.commits.length, 1); assert.deepEqual(e.commits[0].notes, [{ text: 'It talks', area: 'Voice', fixed: false }]); assert.equal(e.from, base);
	r = run('backfill', '--repo', repo, '--data', data, '--until', 'HEAD'); assert.equal(r.status, 0, r.stderr);
	assert.equal((await fs.readdir(inbox)).length, 2);
	assert.ok(LOG_FORMAT.includes('Release-Note'));
	await fs.rm(dir, { recursive: true });
});

test('review fixes: an outage is no strike and waits longer each time; one ingest at a time; a fresh device sees a day; push resumes', async () => {
	const dir = await tmp(); let t = 1_800_000_000_000, calls = 0;
	const rn = new ReleaseNotes({ dir, ask: async () => { calls++; throw new Error('not signed in'); }, now: () => t, log: () => {}, cfg: { holdMs: 1e9, gapMs: 0, pollMs: 1e9, generate: true, retryMs: 1000 } });
	await rn.add({ kind: 'deploy', at: t, commits: [{ sha: sha(9), at: 1, subject: 'x', notes: [], none: false }] });
	clearTimeout(rn.genTimer); rn.genTimer = null; // add() armed one: this test calls generate() itself
	await rn.generate(); await rn.generate();
	assert.equal(calls, 2); assert.equal(rn.genFails.size, 0, 'no strikes for an outage'); assert.ok(rn.backoff >= 2000, 'backs off');
	assert.ok(rn.genRetry, 'one retry waiting'); const r = rn.genRetry; rn.generateSoon(); assert.equal(rn.genTimer, null, 'a waiting retry covers new commits'); assert.equal(rn.genRetry, r);
	// two ingests at once read one rollback file once
	await fs.writeFile(path.join(dir, 'inbox', 'r.json'), JSON.stringify({ kind: 'rollback', at: t, reason: 'x' }));
	const [a, b] = await Promise.all([rn.ingest(), rn.ingest()]);
	assert.equal(a + b, 1);
	// a fresh device: only the last day
	await rn.add({ kind: 'deploy', at: t - 3 * 86400_000, commits: [{ sha: sha(10), at: 1, subject: 'old', notes: [{ text: 'Old', area: null, fixed: false }] }] });
	await rn.add({ kind: 'deploy', at: t - 3600_000, commits: [{ sha: sha(11), at: 1, subject: 'new', notes: [{ text: 'New', area: null, fixed: false }] }] });
	assert.equal((await rn.unseen('', { fresh: true })).count, 1);
	assert.equal((await rn.unseen('')).count, 2, 'Settings counts everything unseen');
	assert.equal(rn.latestTold(), 4);
	// tell back to push schedules what waited
	const n = fakeNotifier(); rn.notifier = n; await rn.setTell('off'); assert.equal(rn.pushTimer, null); await rn.setTell('push'); assert.ok(rn.pushTimer);
	rn.stop(); await fs.rm(dir, { recursive: true });
});
