// Cross-feature checks (speaker edits + re-transcribe + undo share one write path, Meeting.rewrite): a pin or speaker and a reworded text
// both survive whichever came first; undoing a speaker edit never brings old words back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting } from '../lib/meeting.mjs';
import { editSpeakers, undoEdit } from '../lib/meeting-edit.mjs';

const SID = '11111111-1111-4111-8111-111111111111', at = Date.now() - 60_000;
const setup = () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'meeting-wiring-')), m = new Meeting({ dir });
	for (let i = 0; i < 6; i++) m.add(SID, { src: 'mic', who: i % 2 ? 'B' : 'A', text: `words ${i}`, at: at + i * 1000 });
	m.get(SID).lines.forEach((l, i) => { l.spk = (i % 2) + 1; }); // two speakers
	const disk = () => readFileSync(path.join(dir, `${SID}.jsonl`), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
	return { dir, m, disk };
};
const range = { from: 0, to: 6 };

test('a reworded line keeps its pin, and a pinned line keeps its new words, in the file', () => {
	const { dir, m, disk } = setup();
	try {
		editSpeakers(m, SID, { action: 'line', n: 1, spk: 1 }, range); // line 1 moves to speaker 1, pinned
		assert.equal(m.reword(SID, new Map([[1, 'reworded one'], [2, 'reworded two']])), 2);
		const d = disk();
		assert.equal(d[1].text, 'reworded one'); assert.equal(d[1].pin, true); assert.equal(d[1].spk, 1);
		assert.equal(d[2].text, 'reworded two');
		editSpeakers(m, SID, { action: 'line', n: 3, spk: 1 }, range); // a speaker edit AFTER a reword rewrites the file from the same lines
		const e = disk();
		assert.equal(e[1].text, 'reworded one'); assert.equal(e[2].text, 'reworded two'); assert.equal(e[3].pin, true); assert.equal(e[1].pin, true);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a speaker edit between two re-transcribe batches loses neither, and undo does not restore old words', () => {
	const { dir, m, disk } = setup();
	try {
		assert.equal(m.reword(SID, new Map([[0, 'batch one a'], [1, 'batch one b']])), 2);
		const r = editSpeakers(m, SID, { action: 'line', n: 2, spk: 2 }, range);
		assert.equal(m.reword(SID, new Map([[2, 'batch two a'], [3, 'batch two b']])), 2);
		let d = disk();
		assert.deepEqual(d.map((l) => l.text), ['batch one a', 'batch one b', 'batch two a', 'batch two b', 'words 4', 'words 5']);
		assert.equal(d[2].pin, true); assert.equal(d[2].spk, 2);
		// the reword did not touch the speakers, so the token is still valid; undoing it restores the speaker, not the words
		assert.equal(undoEdit(m, SID, r.undo, null), true);
		d = disk();
		assert.deepEqual(d.map((l) => l.text), ['batch one a', 'batch one b', 'batch two a', 'batch two b', 'words 4', 'words 5']);
		assert.equal(d[2].pin, undefined); assert.equal(d[2].spk, 1);
		assert.match(readFileSync(path.join(dir, `${SID}.txt`), 'utf8'), /batch two a/);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test('rewrite refuses to shrink the file: reword and speaker edits both go through that guard', () => {
	const { dir, m, disk } = setup();
	try {
		const s = m.get(SID); s.loaded = 9; // a torn state: fewer lines than were loaded
		assert.equal(m.reword(SID, new Map([[0, 'x']])), 0);
		assert.equal(disk()[0].text, 'words 0');
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
