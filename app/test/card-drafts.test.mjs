// Partly answered question cards in prefs.json (lib/card-drafts.mjs; Ben, 2026-12-03)
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanCardDraft, cardDraftPut, CARD_DRAFTS_MAX, CARD_DRAFT_CHARS } from '../lib/card-drafts.mjs';

const SID = '11111111-2222-4333-8444-555555555555', KEY = `${SID}:toolu_01AbC-d_9`;
const draft = { q: [{ s: ['Postgres'], o: '', n: '' }, { s: ['Auth', 'Export'], o: '', n: 'admins only' }, { s: [], o: '', n: '' }], all: 'friday', cur: 1 };

test('a draft is stored as sent, and goes to the feed event', () => {
	const P = {}, ev = {};
	cardDraftPut(P, { card: { key: KEY, v: draft } }, ev, 1000);
	assert.deepEqual(P.cards[KEY], { v: draft, at: 1000 });
	assert.deepEqual(ev.card, { key: KEY, v: draft, at: 1000 });
});

test('no card in the body: nothing happens', () => {
	const P = {}, ev = {};
	cardDraftPut(P, { accent: '#ffffff' }, ev, 1);
	assert.equal(P.cards, undefined); assert.equal(ev.card, undefined);
});

test('nothing picked or typed (or null) is a tombstone', () => {
	const P = {}, ev = {};
	cardDraftPut(P, { card: { key: KEY, v: { q: [{ s: [], o: '  ', n: '' }], all: ' ', cur: 0 } } }, ev, 5);
	assert.deepEqual(P.cards[KEY], { v: null, at: 5 });
	cardDraftPut(P, { card: { key: KEY, v: null } }, ev, 6);
	assert.deepEqual(P.cards[KEY], { v: null, at: 6 });
});

test('bad keys and shapes are refused with 400; an oversized draft with 413', () => {
	for (const key of ['', 'x', `${SID}`, `${SID}:`, `${SID}:a b`, `../${SID}:x`, 42]) assert.throws(() => cardDraftPut({}, { card: { key, v: draft } }, {}, 1), (e) => e.status === 400, String(key));
	for (const v of ['x', [1], { q: 'no' }, 5]) assert.throws(() => cleanCardDraft(v), (e) => e.status === 400);
	const big = { q: Array.from({ length: 30 }, () => ({ s: [], o: 'x'.repeat(5000), n: '' })), all: '', cur: 0 };
	assert.throws(() => cleanCardDraft(big), (e) => e.status === 413);
	assert.ok(CARD_DRAFT_CHARS >= 10_000);
});

test('values are trimmed to their shape: strings only, labels unique, cur in range', () => {
	const v = cleanCardDraft({ q: [{ s: ['A', 'A', 3, null, 'B'], o: 7, n: 'note', extra: 'dropped' }], all: 9, cur: 5, junk: true });
	assert.deepEqual(v, { q: [{ s: ['A', 'B'], o: '', n: 'note' }], all: '', cur: 0 });
});

test('old tombstones (a week) and old drafts (30 days) go; at most CARD_DRAFTS_MAX are kept, newest first', () => {
	const day = 86400_000, now = 100 * day;
	const P = { cards: { [`${SID}:tomb`]: { v: null, at: now - 8 * day }, [`${SID}:fresh-tomb`]: { v: null, at: now - day }, [`${SID}:old`]: { v: draft, at: now - 31 * day }, [`${SID}:kept`]: { v: draft, at: now - 20 * day } } };
	cardDraftPut(P, { card: { key: KEY, v: draft } }, {}, now);
	assert.deepEqual(Object.keys(P.cards).sort(), [`${SID}:fresh-tomb`, `${SID}:kept`, KEY].sort());
	const Q = { cards: {} };
	for (let i = 0; i < CARD_DRAFTS_MAX + 5; i++) Q.cards[`${SID}:c${i}`] = { v: draft, at: now - (CARD_DRAFTS_MAX + 5 - i) };
	cardDraftPut(Q, { card: { key: KEY, v: draft } }, {}, now);
	assert.equal(Object.keys(Q.cards).length, CARD_DRAFTS_MAX);
	assert.ok(Q.cards[KEY] && !Q.cards[`${SID}:c0`] && Q.cards[`${SID}:c${CARD_DRAFTS_MAX + 4}`]);
});

test('two pushes in the same millisecond stay ordered (the later one is strictly newer)', () => {
	const P = {}, e1 = {}, e2 = {};
	cardDraftPut(P, { card: { key: KEY, v: draft } }, e1, 500);
	cardDraftPut(P, { card: { key: KEY, v: { ...draft, all: 'later' } } }, e2, 500);
	assert.ok(e2.card.at > e1.card.at); assert.equal(P.cards[KEY].v.all, 'later');
});
