// A new chat's colour (lib/marks.mjs): a shuffled bag of the identicon hues, so chats made one after another differ.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { IDENT_HUES, identHash, pickHue, hueOf, HueBag } from '../lib/marks.mjs';
import { markOf, cleanMark } from '../lib/chat.mjs';

const seeded = (s) => () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };

test('the palette and the hash match the page (public/js/marks.js)', async () => {
	const src = await fs.readFile(new URL('../public/js/marks.js', import.meta.url), 'utf8');
	assert.equal(JSON.stringify(IDENT_HUES), JSON.stringify(JSON.parse(/IDENT_HUES = (\[[^\]]+\])/.exec(src)[1])));
	const page = /export const identHash = (\(id\) => \{.*?\});/.exec(src)[1];
	const fn = new Function('return ' + page)(); // eslint-disable-line no-new-func
	for (const id of ['a', '0f6c1e2a-1111-4222-8333-944455556666', 'folder:Home']) assert.equal(identHash(id), fn(id));
});

test('twelve new chats in a row get twelve different hues, in a random order', () => {
	const orders = new Set();
	for (let s = 1; s <= 20; s++) {
		const recent = [], rand = seeded(s);
		for (let i = 0; i < 12; i++) recent.push(pickHue(recent, [], rand));
		assert.equal(new Set(recent).size, 12, recent.join());
		orders.add(recent.join());
	}
	assert.ok(orders.size > 15, 'the bag is shuffled, not one fixed rotation');
});

const fakeStore = () => { const sessions = {}; return { data: { sessions }, session: (id) => sessions[id] }; };
// what ChatManager.create does: pick, then store the hue as the chat's autoHue
let n = 0;
const make = (bag, store, open) => { const id = 'c' + (++n); const h = bag.next(id, open); store.data.sessions[id] = { createdAt: Date.now() + n, autoHue: h }; return { id, h }; };

test('the bag refills: consecutive chats always differ, and each round of twelve uses every hue once', () => {
	for (let s = 1; s <= 10; s++) {
		const store = fakeStore(), bag = new HueBag(store, { rand: seeded(s) }), got = [];
		for (let i = 0; i < 240; i++) {
			const { h } = make(bag, store);
			assert.ok(IDENT_HUES.includes(h));
			if (got.length) assert.notEqual(h, got.at(-1));
			got.push(h);
		}
		for (let r = 0; r < 240; r += 12) assert.equal(new Set(got.slice(r, r + 12)).size, 12, 'round ' + r / 12);
		for (let r = 12; r < 240; r += 12) assert.ok(!got.slice(r - 4, r).includes(got[r]), 'a new round avoids the last few chats');
		assert.ok(new Set(Array.from({ length: 19 }, (_, k) => got.slice(k * 12 + 12, k * 12 + 24).join())).size > 15, 'rounds are reshuffled');
	}
});

test('without the bag in memory (after a restart), the round is read back from the newest chats', () => {
	for (let s = 1; s <= 20; s++) {
		const recent = [], rand = seeded(s);
		for (let i = 0; i < 12; i++) recent.push(pickHue(recent, [], rand));
		assert.equal(new Set(recent).size, 12);
		const h = pickHue(recent, [], rand);
		assert.ok(!recent.slice(-4).includes(h));
	}
});

test('open chats are avoided while that leaves a choice', () => {
	const open = IDENT_HUES.slice(0, 10);
	for (let s = 1; s <= 20; s++) assert.ok(!open.includes(pickHue([], open, seeded(s))));
	const h = pickHue([IDENT_HUES[3]], IDENT_HUES, seeded(3)); // every hue is open: still not the one just before
	assert.notEqual(h, IDENT_HUES[3]);
});

test('old chats keep the hash; a given or picked hue wins', () => {
	const id = 'abc';
	assert.equal(hueOf(id, {}), IDENT_HUES[identHash(id) % 12]);
	assert.equal(hueOf(id, { autoHue: 46 }), 46);
	assert.equal(hueOf(id, { autoHue: 46, mark: { hue: 300 } }), 300);
});

test('markOf: autoHue goes out as {hue, auto}; a picked hue has no auto; cleanMark never stores autoHue', () => {
	assert.equal(markOf({}), null);
	assert.deepEqual(markOf({ autoHue: 140 }), { hue: 140, auto: true });
	assert.deepEqual(markOf({ autoHue: 140, mark: { seed: 'x' } }), { seed: 'x', hue: 140, auto: true });
	assert.deepEqual(markOf({ autoHue: 140, mark: { hue: 4 } }), { hue: 4 });
	assert.deepEqual(markOf({ autoHue: 140, mark: null }), { hue: 140, auto: true });
	assert.equal(cleanMark({ hue: null }, { hue: 4 }), null); // Auto: back to the given hue (autoHue stays in meta)
});

test('HueBag reads the newest chats once, then carries on from memory', () => {
	const store = fakeStore(), sessions = store.data.sessions, now = Date.now();
	sessions.old1 = { createdAt: now - 3000, autoHue: 4 };
	sessions.old2 = { createdAt: now - 2000, autoHue: 28 };
	sessions.meet = { createdAt: now - 1000, meetingOnly: true };
	const bag = new HueBag(store, { rand: seeded(7) });
	const got = [4, 28];
	for (let i = 0; i < 10; i++) got.push(make(bag, store).h);
	assert.equal(new Set(got).size, 12);
	assert.deepEqual(bag.round.length, 12); // the two old chats were read back as this round
});

test('open chats: a new chat avoids an open chat\'s colour', () => {
	const store = fakeStore(); store.data.sessions.live = { autoHue: 190 };
	for (let s = 1; s <= 20; s++) { const bag = new HueBag(store, { rand: seeded(s) }); bag.recent = []; bag.round = []; assert.notEqual(bag.next('x' + s, ['live']), 190); }
});

test('a colour changed in a Mark box counts at once, and never empties the round (regression)', () => {
	for (let s = 1; s <= 30; s++) {
		const store = fakeStore(), bag = new HueBag(store, { rand: seeded(s) }), made = [];
		for (let i = 0; i < 10; i++) made.push(make(bag, store));
		// one chat is set to a hue another chat of the round already has, then back to Auto
		store.data.sessions[made[3].id].mark = { hue: made[7].h };
		const left = IDENT_HUES.filter((x) => !made.some((m) => m.h === x));
		const a = make(bag, store).h; assert.ok(left.includes(a) || a === made[3].h, `${a} reuses a colour still shown`);
		delete store.data.sessions[made[3].id].mark;
		const b = make(bag, store).h;
		const shown = made.map((m) => m.h).concat(a);
		assert.ok(!shown.includes(b), `round ${s}: ${b} repeats one of ${shown}`);
	}
});

test('hidden chats (job runs, side chats) and pruned ones give their colour back to the bag', () => {
	for (let s = 1; s <= 30; s++) {
		const store = fakeStore(), bag = new HueBag(store, { rand: seeded(s) }), shown = [];
		for (let i = 0; i < 11; i++) {
			const m = make(bag, store);
			if (i === 2) store.data.sessions[m.id].origin = 'job'; // what jobs-builtin sets right after create
			else if (i === 5) delete store.data.sessions[m.id]; // pruned
			else shown.push(m.h);
		}
		const hues = Array.from({ length: 3 }, () => make(bag, store).h);
		assert.equal(new Set([...shown, ...hues]).size, 12, `round ${s}: the two freed colours and the last one are used before any repeat`);
	}
});
