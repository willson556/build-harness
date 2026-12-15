// Short sidebar titles (Ben, 2026-12-04, "shorten names"): the 32-character cut, the folder name in the naming prompt, the board's
// short title and its fallbacks, and which chats get the one automatic retitle. No model calls: `ask` / `name` are injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.ACCOUNTS = 'personal:'; process.env.BOARD_NOTIFY = '0';
const { cleanTitle, cutTitle, nameChat, TITLE_RULES } = await import('../lib/autoname.mjs');
const { shortOf, shortFromText, eligible, recheckable, retitleOnce, queuedRename, staleCheck, CHECK_FIRST } = await import('../lib/shorttitle.mjs');
const { autoRetitle } = await import('../lib/config.mjs');
const { Board } = await import('../lib/board.mjs');

test('cleanTitle cuts a long answer at a word boundary to at most 32 characters', () => {
	const t = cleanTitle('Ingest data from bkxln8018 into the workspace');
	assert.ok(t.length <= 32, t);
	assert.equal(t, 'Ingest Data from bkxln8018'); // cut at a word, no dangling "into"
	assert.equal(cleanTitle('Approval cards: Haiku check'), 'Approval Cards Haiku Check'); // no colon separator
	assert.equal(cutTitle('x'.repeat(50)).length, 32); // one long word is cut where it stands
	assert.equal(cutTitle('a b', 32), 'a b');
	assert.ok(!/[\s,:-]$/.test(cutTitle('Something, something: something else entirely here')));
});

test('the naming prompt asks for short titles and carries the folder name', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'short-'));
	try {
		const f = path.join(dir, 's.jsonl');
		writeFileSync(f, JSON.stringify({ type: 'user', message: { role: 'user', content: 'check if build is frozen' } }) + '\n');
		let seen;
		const title = await nameChat(f, { project: 'build-harness', ask: async (prompt, o) => { seen = { prompt, o }; return 'Build frozen on the Mac?'; } });
		assert.equal(title, 'Build Frozen on the Mac?');
		assert.match(seen.prompt, /folder.*build-harness/);
		assert.match(TITLE_RULES, /24 characters/);
		const none = await nameChat(f, { ask: async (prompt) => { seen = { prompt }; return 'x'; } }); assert.equal(none, 'X');
		assert.doesNotMatch(seen.prompt, /folder/);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('shortOf: the dispatcher\'s short field, else the card title cut to 32; the rules path cuts the text', () => {
	assert.equal(shortOf('"Haiku check on approval cards."', 'Add independent Haiku analysis to approval cards'), 'Haiku Check on Approval Cards');
	assert.doesNotMatch(TITLE_RULES, /\w: \w[^"]*"\s*$/); // the rules' own examples have no "Topic: detail"
	assert.equal(shortOf(undefined, 'Add independent Haiku analysis to approval cards'), 'Add independent Haiku analysis');
	assert.equal(shortOf('', 'Fix it'), 'Fix it');
	assert.ok(shortOf(42, 'word '.repeat(30)).length <= 32);
	assert.ok(shortFromText('please look into why the sidebar rows are cut off on the phone').length <= 24);
	assert.equal(shortFromText('  '), 'New chat');
});

test('a dispatched board chat gets the short title, marked automatic', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'short-board-'));
	try {
		const home = path.join(dir, 'home'); mkdirSync(home);
		const meta = {}; let n = 0;
		const chat = { views: new Map(), working: () => 0, models: [], list: async () => [], store: { session: (id) => meta[id], upsertSession: (id, m) => { meta[id] = { ...meta[id], ...m }; } }, view: async () => null, message: async () => {}, create: async ({ cwd, account }) => { const id = `s${++n}`; meta[id] = { cwd, account }; return { id, cwd, account, queued: [] }; } };
		const b = new Board({ chat, dataDir: dir, projects: () => [{ name: 'Home', path: home }] });
		let short;
		b.triage = async (text) => ({ title: 'Add independent Haiku analysis to approval cards', ...(short ? { short } : {}), account: 'personal', project: null, projectName: 'Home', target: 'new', brief: text, reason: 'r', auto: true, by: 'model' });
		for (const [s, want] of [['Approval cards: Haiku check', 'Approval Cards Haiku Check'], [undefined, 'Add independent Haiku analysis']]) {
			short = s;
			const c = await b.add({ text: 'add haiku analysis to the approval cards' });
			for (let i = 0; i < 200 && !b.data.cards.find((x) => x.id === c.id)?.session; i++) await new Promise((r) => setTimeout(r, 10));
			const id = b.data.cards.find((x) => x.id === c.id).session;
			assert.equal(meta[id].title, want);
			assert.equal(meta[id].titleByUser, true); assert.equal(meta[id].titleAuto, true);
		}
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('eligible: only chats Ben has not named, once', () => {
	const ok = { id: 'abc' };
	assert.equal(eligible({ title: 'Claude auto title' }, ok), true);                     // Claude Code's own title
	assert.equal(eligible({ title: 'Board title', titleByUser: true, titleAuto: true }, ok), true); // a board chat
	assert.equal(eligible({ title: 'Mine', titleByUser: true }, ok), false);              // renamed by Ben
	assert.equal(eligible({ title: 'Mine', titleByUser: true, titleAuto: false }, ok), false); // adopted /rename
	assert.equal(eligible({ title: 'x', titleAuto: true, autoNamed: true }, ok), false);   // already done once
	assert.equal(eligible({ title: 'x', concierge: true }, ok), false);
	assert.equal(eligible({ title: 'x', job: 'nightly', titleByUser: true, titleAuto: true }, ok), false);
	assert.equal(eligible({ title: 'x', origin: 'job' }, ok), false);
	assert.equal(eligible({ title: 'x' }, { id: 'abc', appSession: true }), false);
	assert.equal(eligible(undefined, ok), false);
});

test('retitleOnce renames once, keeps the title automatic, and never overwrites Ben\'s rename', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'short-retitle-'));
	try {
		const file = path.join(dir, 'x.jsonl'); writeFileSync(file, '');
		const meta = { c1: { title: 'Board title that is long', titleByUser: true, titleAuto: true } };
		const renamed = [];
		let gap = null; // a hook run inside rename's own write, to play Ben's PATCH landing there
		const mgr = { store: { session: (id) => meta[id], upsertSession: (id, m) => { meta[id] = { ...meta[id], ...m }; } }, renames: new Map(),
			rename: (v, t, { stale } = {}) => queuedRename(mgr, v, { stale, write: async () => { await gap?.(v); },
				done: () => { renamed.push(t); meta[v.id] = { ...meta[v.id], title: t, titleByUser: true, titleAuto: false }; } }) };
		const v = { id: 'c1', cwd: path.join(dir, 'proj'), account: 'personal' };
		const ENV = { on: true };
		const names = []; const name = async (f, o) => { names.push(o); return 'Short One'; };
		const run = (x = v, env = ENV) => retitleOnce(mgr, x, { ...env, name, fileOf: () => file });
		assert.equal(retitleOnce(mgr, v, { on: false, name, fileOf: () => file }), null); // switched off: nothing happens
		assert.equal(meta.c1.autoNamed, undefined);
		assert.equal(await run(), 'Short One');
		assert.deepEqual(renamed, ['Short One']);
		assert.deepEqual([meta.c1.titleAuto, meta.c1.autoNamed, meta.c1.titleByUser], [true, true, true]);
		assert.equal(names[0].project, 'proj');
		assert.equal(run(), null); // named once; later turns only count until a checkpoint
		assert.equal(names.length, 1);
		assert.deepEqual([meta.c1.nameTurns, meta.c1.nameNext], [2, CHECK_FIRST]);
		assert.equal(run(), null); assert.equal(names.length, 1); // turn 3
		// turn 4: the topic check (keep: true, with the current title); the model keeps it (null), nothing is renamed
		names.length = 0; let answer = null; const check = async (f, o) => { names.push(o); return answer; };
		const runC = () => retitleOnce(mgr, v, { ...ENV, name: check, fileOf: () => file });
		assert.equal(await runC(), null);
		assert.deepEqual([names.length, names[0].keep, names[0].current], [1, true, 'Short One']);
		assert.deepEqual(renamed, ['Short One']);
		assert.deepEqual([meta.c1.nameTurns, meta.c1.nameNext], [4, 10]);
		// a kept title still gets Title Case at its check, words unchanged (an older sentence-case title)
		meta.cs = { title: 'Sidebar fold styles', titleByUser: true, titleAuto: true, autoNamed: true, nameTurns: 3, nameNext: 4 };
		assert.equal(await retitleOnce(mgr, { ...v, id: 'cs' }, { ...ENV, name: check, fileOf: () => file }), 'Sidebar Fold Styles');
		names.length = 1; renamed.pop();
		for (let t = 5; t < 10; t++) assert.equal(runC(), null);
		assert.equal(names.length, 1); // no calls between checkpoints
		answer = 'New topic'; assert.equal(await runC(), 'New topic'); // turn 10: the topic really changed
		assert.deepEqual(renamed, ['Short One', 'New topic']);
		assert.deepEqual([meta.c1.titleAuto, meta.c1.nameNext], [true, 25]);
		// a title Ben chose is never checked again
		meta.c1 = { ...meta.c1, titleAuto: false, nameNext: 11 }; assert.equal(runC(), null); assert.equal(names.length, 2);
		assert.equal(recheckable({ title: 'x', autoNamed: true, titleAuto: true, job: 'j' }, { id: 'a' }), false);
		// a checkpoint with no transcript counts nothing; a failed first naming is named afresh (keep: false) at its next checkpoint
		meta.c6 = { title: 'CLI title', autoNamed: true, nameTurns: 3, nameNext: 4 };
		assert.equal(recheckable(meta.c6, { id: 'c6' }), false); // not automatic, no retry: never checked
		meta.c6.nameRetry = true;
		assert.equal(retitleOnce(mgr, { ...v, id: 'c6' }, { ...ENV, name: check, fileOf: () => null }), null);
		assert.deepEqual([meta.c6.nameTurns, meta.c6.nameNext], [3, 4]);
		const before = names.length; answer = 'Named at last';
		assert.equal(await retitleOnce(mgr, { ...v, id: 'c6' }, { ...ENV, name: check, fileOf: () => file }), 'Named at last');
		assert.equal(names.at(-1).keep, undefined); assert.equal(names.length, before + 1);
		assert.deepEqual([meta.c6.titleAuto, meta.c6.nameRetry, meta.c6.nameNext], [true, false, 10]);
		// the first naming failing marks the retry
		meta.c7 = { title: 'CLI title' };
		assert.equal(await retitleOnce(mgr, { ...v, id: 'c7' }, { ...ENV, fileOf: () => file, name: async () => { throw new Error('timed out'); } }), null);
		assert.deepEqual([meta.c7.autoNamed, meta.c7.nameRetry], [true, true]);
		assert.equal(recheckable({ ...meta.c7, titleByUser: true, titleAuto: false }, { id: 'c7' }), false); // then Ben named it: no retry
		// no transcript yet: nothing is marked, the next turn tries again
		meta.c3 = { title: 'x' };
		assert.equal(retitleOnce(mgr, { ...v, id: 'c3' }, { ...ENV, name, fileOf: () => null }), null);
		assert.equal(meta.c3.autoNamed, undefined);
		// Ben renames while the model thinks: his name stands
		meta.c2 = { title: 'Auto', titleByUser: true, titleAuto: true };
		const slow = retitleOnce(mgr, { ...v, id: 'c2' }, { ...ENV, fileOf: () => file, name: async () => { meta.c2 = { ...meta.c2, title: 'Ben\'s', titleAuto: false }; return 'Model title'; } });
		await slow; assert.equal(meta.c2.title, 'Ben\'s'); assert.equal(renamed.length, 3);
		// Ben renames while the retitle's own rename is in flight (inside its transcript write): his name stands
		meta.c4 = { title: 'Auto', titleByUser: true, titleAuto: true };
		const v4 = { ...v, id: 'c4' };
		let bens; gap = async () => { gap = null; bens = mgr.rename(v4, 'Ben mid-write'); }; // his PATCH starts (bumps the sequence) while ours is writing, and queues behind it
		assert.equal(await retitleOnce(mgr, v4, { ...ENV, fileOf: () => file, name }), null);
		await bens;
		assert.equal(meta.c4.title, 'Ben mid-write'); assert.equal(meta.c4.titleAuto, false);
		assert.deepEqual(renamed.slice(3), ['Ben mid-write']);
		// a rename of Ben's queued before the retitle's write is not undone either
		meta.c5 = { title: 'Auto', titleByUser: true, titleAuto: true };
		const v5 = { ...v, id: 'c5' }, st = staleCheck(mgr, v5, file);
		mgr.renames.set('c5', 1); // his rename started
		assert.equal(await mgr.rename(v5, 'Model', { stale: st }), false);
		assert.equal(meta.c5.title, 'Auto');
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('AUTO_RETITLE: on for the live service, off in tests and throwaway instances unless asked', () => {
	assert.equal(autoRetitle({}), true);
	assert.equal(autoRetitle({ BUILD_TEST_INSTANCE: '/tmp/x' }), false);
	assert.equal(autoRetitle({ BUILD_TEST_INSTANCE: '/tmp/x', AUTO_RETITLE: '1' }), true);
	assert.equal(autoRetitle({ AUTO_RETITLE: '0' }), false);
	assert.equal(autoRetitle({ NODE_TEST_CONTEXT: '1' }), false);
});
