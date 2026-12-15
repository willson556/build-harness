// Tracked sends (lib/board-track.mjs; Ben, 2026-12-11: one buildctl `send` tool, "should track as a parameter"): a card for work
// sent to a chat by name (or to a new chat) that moves on the chat's status line like a dispatched card, the short note and the
// guard lines, and taking the card away when the send failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.ACCOUNTS = 'personal:,work:/tmp/none'; process.env.BOARD_NOTIFY = '0';
const { Board } = await import('../lib/board.mjs');
const { trackSend, untrack, TRACK_NOTE } = await import('../lib/board-track.mjs');

function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'board-track-'));
	const home = path.join(dir, 'home'), proj = path.join(dir, 'proj'), careful = path.join(dir, 'careful');
	for (const d of [home, proj, careful]) mkdirSync(d);
	const meta = {};
	const chat = { views: new Map(), working: () => 0, models: [], list: async () => [], store: { session: (id) => meta[id], upsertSession: (id, m) => { meta[id] = { ...meta[id], ...m }; } }, view: async () => null };
	const b = new Board({ chat, dataDir: dir, projects: () => [{ name: 'Home', path: home }, { name: 'proj', path: proj }, { name: 'careful', path: careful }] });
	b.catalog = () => [{ name: 'Home', path: home }, { name: 'proj', path: proj }, { name: 'careful', path: careful, auto: false }];
	return { b, meta, proj, careful };
}

test('a tracked send to a named chat: a card in Doing on that chat, from the caller, closed by its status line', async () => {
	const { b, meta, proj } = setup();
	const t = await trackSend(b, { session: 'chat1', text: 'also handle the empty list case', from: 'concierge', cwd: proj });
	assert.match(t.card, /^[0-9a-f]{8}$/); assert.equal(t.project, 'proj');
	assert.ok(t.note.includes(TRACK_NOTE)); assert.doesNotMatch(t.note, /question card/, 'nothing risky: no guard lines');
	const c = b.data.cards.find((x) => x.id === t.card);
	assert.equal(c.col, 'doing'); assert.equal(c.session, 'chat1'); assert.equal(c.from, 'concierge'); assert.equal(c.tracked, true); assert.equal(c.newChat, false);
	assert.equal(b.updates(0).find((u) => u.card === t.card)?.chat, 'chat1', 'listed in the caller\'s recent_updates');
	meta.chat1 = { lastResultAt: Date.now() + 5, preview: 'Done: the empty list case is handled' };
	b.sync();
	assert.equal(c.col, 'done');
});

test('no status line: it goes to Review like a dispatched card', async () => {
	const { b, meta, proj } = setup();
	const t = await trackSend(b, { session: 'chat2', text: 'look at the cache', from: 'concierge', cwd: proj, newChat: true });
	meta.chat2 = { lastResultAt: Date.now() + 5, preview: 'I looked at it.' };
	b.sync();
	assert.equal(b.data.cards.find((x) => x.id === t.card).col, 'review');
});

test('a tracked card on an existing chat in Review moves on to Done with a later closing line (reviewer, 2026-12-11)', async () => {
	const { b, meta, proj } = setup();
	const t = await trackSend(b, { session: 'chat6', text: 'tidy the notes', cwd: proj });
	const c = b.data.cards.find((x) => x.id === t.card);
	meta.chat6 = { lastResultAt: Date.now() + 5, preview: 'Here is a first pass.' }; b.sync();
	assert.equal(c.col, 'review');
	meta.chat6 = { lastResultAt: Date.now() + 50, preview: 'Done: the notes are tidied' }; b.sync();
	assert.equal(c.col, 'done');
	assert.deepEqual(await untrack(b, t.card), { removed: false }, 'a finished card is never taken away');
});

test('risky words and an auto:false project add the board\'s guard lines', async () => {
	const { b, careful } = setup();
	const t = await trackSend(b, { session: 'chat3', text: 'send an email to the client with the quote', cwd: careful });
	assert.match(t.note, /question card/); assert.match(t.note, /need their OK before anything changes/);
});

test('untrack removes only a tracked card; empty text and no session are errors', async () => {
	const { b, proj } = setup();
	const t = await trackSend(b, { session: 'chat4', text: 'x y z', cwd: proj });
	assert.deepEqual(await untrack(b, t.card), { removed: true });
	assert.equal(b.data.cards.some((x) => x.id === t.card), false);
	assert.deepEqual(await untrack(b, t.card), { removed: false });
	await assert.rejects(trackSend(b, { session: 'chat5', text: '  ' }), /nothing to track/);
	await assert.rejects(trackSend(b, { text: 'hi' }), /session/);
});
