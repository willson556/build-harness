// lib/sections.mjs: the sidebar's custom sections (definitions in the store, membership on each chat's meta)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sections, SECTIONS_MAX } from '../lib/sections.mjs';

function fakeStore(data = {}) {
	data.sessions ||= {};
	return { data, saves: 0, saveSoon() { this.saves++; }, session(id) { return this.data.sessions[id]; }, upsertSession(id, p) { const c = (this.data.sessions[id] ||= { createdAt: 1 }); Object.assign(c, p); return c; } };
}

test('create, rename, colour, icon, order, move', () => {
	const st = fakeStore(), S = new Sections(st);
	assert.deepEqual(S.list(), []);
	const a = S.create({ name: '  Work   stuff ' }), b = S.create({ name: 'Home', hue: 3, icon: 'pin' }), c = S.create({ name: 'Ideas', at: 0 });
	assert.equal(a.name, 'Work stuff');
	assert.deepEqual(S.list().map((s) => s.name), ['Ideas', 'Work stuff', 'Home']);
	assert.deepEqual(S.list()[2], { id: b.id, name: 'Home', hue: 3, icon: 'pin' });
	S.update(a.id, { name: 'Jobs', hue: 0, icon: null });
	assert.equal(S.get(a.id).name, 'Jobs'); assert.equal(S.get(a.id).hue, 0);
	assert.throws(() => S.update(a.id, { name: 'home' }), { status: 409 }); // names are unique, any case
	assert.throws(() => S.create({ name: '' }), { status: 400 });
	assert.throws(() => S.create({ name: 'x'.repeat(61) }), { status: 400 });
	assert.throws(() => S.create({ name: 'Bad', hue: 12 }), { status: 400 });
	assert.throws(() => S.create({ name: 'Bad', icon: 'rocket' }), { status: 400 });
	S.order([b.id, c.id]); // an id left out keeps its place after the ones given
	assert.deepEqual(S.list().map((s) => s.name), ['Home', 'Ideas', 'Jobs']);
	S.move(b.id, 2);
	assert.deepEqual(S.list().map((s) => s.name), ['Ideas', 'Jobs', 'Home']);
	assert.equal(S.find('jobs').id, a.id); assert.equal(S.find('Ho').id, b.id); assert.equal(S.find('nothing'), null);
	S.create({ name: 'Jogging' });
	assert.throws(() => S.find('jo'), /could be Jobs, Jogging/);
});

test('a chat is in at most one section; delete returns chats to their projects and Undo puts them back', () => {
	const st = fakeStore({ sessions: { c1: { origin: 'build' }, c2: { origin: 'build' }, c3: { origin: 'build' } } }), S = new Sections(st);
	const a = S.create({ name: 'A' }), b = S.create({ name: 'B' });
	S.assign('c1', a.id); S.assign('c2', a.id); S.assign('c3', b.id);
	S.assign('c1', b.id); // moving it takes it out of A
	assert.equal(S.of('c1'), b.id); assert.equal(S.of('c2'), a.id);
	S.assign('c3', null); assert.equal(S.of('c3'), null); assert.equal('section' in st.data.sessions.c3, false);
	assert.throws(() => S.assign('c3', 'nosuchsect'), { status: 404 });
	const gone = S.remove(a.id);
	assert.deepEqual(gone.chats, ['c2']); assert.equal(gone.at, 0);
	assert.equal(S.of('c2'), null); assert.equal(st.data.sessions.c2.origin, 'build'); // never deleted, only unfiled
	assert.deepEqual(S.list().map((s) => s.name), ['B']);
	const back = S.restore(gone);
	assert.equal(back.id, a.id); assert.deepEqual(S.list().map((s) => s.name), ['A', 'B']); assert.equal(S.of('c2'), a.id);
	S.assign('c2', b.id); const g2 = S.remove(a.id); S.assign('c2', b.id); S.restore({ ...g2, chats: ['c2'] });
	assert.equal(S.of('c2'), b.id); // filed elsewhere since: Undo leaves it there
});

test('a stale section id on a chat counts as none', () => {
	const st = fakeStore({ sessions: { c1: { origin: 'build', section: 'gone12345' } } }), S = new Sections(st);
	assert.equal(S.of('c1'), null);
});

test('migration safety: malformed kept aside, bad entries dropped, newer version read-only', () => {
	const bad = fakeStore({ sections: 'oops' }); const S1 = new Sections(bad);
	assert.deepEqual(S1.list(), []); assert.equal(bad.data.sectionsBad, 'oops');
	const mixed = fakeStore({ sections: { v: 1, list: [{ id: 'abcdef1', name: 'Ok', extra: 7 }, { id: 'abcdef1', name: 'Dup' }, { id: 'x', name: 'Short id' }, null, { id: 'abcdef2', name: '' }] } });
	const S2 = new Sections(mixed);
	assert.deepEqual(S2.list(), [{ id: 'abcdef1', name: 'Ok', hue: null, icon: null }]);
	assert.equal(mixed.data.sections.list[0].extra, 7); // unknown fields are kept
	const newer = fakeStore({ sections: { v: 9, list: [{ id: 'abcdef1', name: 'Future' }], future: true } }), S3 = new Sections(newer);
	assert.deepEqual(S3.list(), []); assert.equal(S3.readOnly, true);
	assert.throws(() => S3.create({ name: 'X' }), { status: 409 });
	assert.equal(newer.data.sections.future, true); assert.equal(newer.data.sections.list[0].name, 'Future'); // untouched
});

test('at most SECTIONS_MAX sections', () => {
	const S = new Sections(fakeStore());
	for (let i = 0; i < SECTIONS_MAX; i++) S.create({ name: 'S' + i });
	assert.throws(() => S.create({ name: 'One more' }), /at most/);
});

test('order inside a section: a new filing goes to the bottom, orderChats sets it, taking a chat out drops its number, delete and Undo keep it', () => {
	const st = fakeStore({ sessions: { c1: { origin: 'b' }, c2: { origin: 'b' }, c3: { origin: 'b' }, c4: { origin: 'b', section: 'x' } } }), S = new Sections(st);
	const a = S.create({ name: 'A' });
	S.assign('c1', a.id); S.assign('c2', a.id); S.assign('c3', a.id);
	assert.deepEqual(['c1', 'c2', 'c3'].map((c) => st.data.sessions[c].sectOrder), [0, 1, 2]);
	S.assign('c2', a.id); assert.equal(st.data.sessions.c2.sectOrder, 1, 'filing it where it is changes nothing');
	assert.deepEqual(S.orderChats(a.id, ['c3', 'c1']), ['c3', 'c1', 'c2']);
	assert.deepEqual(['c3', 'c1', 'c2'].map((c) => st.data.sessions[c].sectOrder), [0, 1, 2]);
	assert.throws(() => S.orderChats('nosuch1', []), { status: 404 });
	S.assign('c1', null); assert.equal('sectOrder' in st.data.sessions.c1, false);
	S.assign('c1', a.id); assert.equal(st.data.sessions.c1.sectOrder, 3, 'back at the bottom');
	const gone = S.remove(a.id); assert.equal('sectOrder' in st.data.sessions.c3, false);
	S.restore(gone); assert.deepEqual(['c3', 'c2', 'c1'].map((c) => st.data.sessions[c].sectOrder), [0, 2, 3]);
});

test('layout: sections interleave with pinned projects; the s: slots follow the sections order; delete and Undo keep the slot', () => {
	const S = new Sections(fakeStore());
	const a = S.create({ name: 'A' }), b = S.create({ name: 'B' });
	assert.deepEqual(S.layout(), []);
	assert.deepEqual(S.setLayout(['s:' + b.id, 'p:build-harness', 's:' + a.id]), ['s:' + b.id, 'p:build-harness', 's:' + a.id]);
	assert.deepEqual(S.list().map((x) => x.name), ['B', 'A'], 'the sections list follows the layout');
	S.order([a.id, b.id]); // the Sections view's up/down
	assert.deepEqual(S.layout(), ['s:' + a.id, 'p:build-harness', 's:' + b.id], 'the section slots take the new order');
	for (const bad of ['x', ['q:1'], ['s:BAD!'], Array.from({ length: 201 }, (_, i) => 'p:' + i)]) assert.throws(() => S.setLayout(bad), { status: 400 });
	const gone = S.remove(a.id); assert.deepEqual(S.layout(), ['p:build-harness', 's:' + b.id]);
	S.restore(gone); assert.deepEqual(S.layout(), ['s:' + a.id, 'p:build-harness', 's:' + b.id]);
});

test('filing into a section with chats that have no place yet: they get places first (newest first), the new one goes last', () => {
	const st = fakeStore({ sessions: { old1: { origin: 'b', section: 'abcdef1', lastUserAt: 100 }, old2: { origin: 'b', section: 'abcdef1', lastUserAt: 200 }, n: { origin: 'b' } }, sections: { v: 1, list: [{ id: 'abcdef1', name: 'A' }] } }), S = new Sections(st);
	S.assign('n', 'abcdef1');
	assert.deepEqual(['old2', 'old1', 'n'].map((c) => st.data.sessions[c].sectOrder), [0, 1, 2]);
});
