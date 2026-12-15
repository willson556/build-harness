// lib/voice-heard.mjs: how far Ben's ear got in a spoken reply, and the hidden note for the next message. Pure, no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heardSaid, heardReport, heardCut, takeHeardNote } from '../lib/voice-heard.mjs';

const T0 = 1_000_000;
const S = ['One two three four five six seven eight nine ten.', 'Alpha beta gamma delta epsilon zeta eta theta.', 'Last sentence here, never reached.'];
// a chat with one reporting listener that has been handed the three sentences
function setup(sp = { heard: true }) {
	const v = {}; const ns = S.map((t) => heardSaid(v, sp, t));
	for (const e of v.heard.log) e.at = T0; // said at T0
	return { v, sp, ns };
}
// sentence i starts at T0 + 4000*i and lasts 4000 ms (reported at T0)
const playAll = (v, ns, sp, upto = ns.length) => heardReport(v, { plays: ns.slice(0, upto).map((n, i) => ({ n, in: 4000 * i, dur: 4000 })) }, T0);

test('numbers every sentence, logs only reporting listeners and never build\'s own words', () => {
	const v = {};
	assert.equal(heardSaid(v, { heard: false }, 'x'), 1);
	assert.equal(heardSaid(v, { heard: true }, 'y', true), 2); // force: a command confirmation
	assert.equal(heardSaid(v, { heard: true }, 'z'), 3);
	assert.deepEqual(v.heard.log.map((e) => e.text), ['z']);
});

test('no reporting listener (the iPhone app today): no note', () => {
	const v = {}; heardSaid(v, { heard: false }, S[0]);
	assert.equal(takeHeardNote(v, { now: T0 + 60_000 }), null);
	assert.equal(takeHeardNote({}, { now: T0 }), null);
});

test('heard it all: no note, and the log starts over', () => {
	const { v, sp, ns } = setup(); playAll(v, ns, sp);
	assert.equal(takeHeardNote(v, { now: T0 + 13_000 }), null);
	assert.equal(v.heard.log.length, 0);
});

test('barge-in halfway through the second sentence: last words heard, first words missed, why', () => {
	const { v, sp, ns } = setup(); playAll(v, ns, sp);
	heardReport(v, { cut: 'barge' }, T0 + 6000); // half of sentence 2 (8 words: 4 heard)
	heardCut(v, 'barge', T0 + 8000); // hear() later: the first cut wins
	const note = takeHeardNote(v, { now: T0 + 9000 });
	assert.match(note, /^<system-reminder>Voice playback/);
	assert.match(note, /<\/system-reminder>$/);
	assert.match(note, /only up to "…three four five six seven eight nine ten\. Alpha beta gamma delta"/);
	assert.match(note, /\(they started talking over it\)\. Not heard, as spoken: "epsilon zeta eta theta\. Last sentence here, never reached\."/);
	assert.equal(takeHeardNote(v, { now: T0 + 9000 }), null, 'told once');
});

test('cut by hear() alone: sentences dropped while he talked count as missed', () => {
	const { v, sp, ns } = setup(); playAll(v, ns, sp, 1); // only the first one reached the player
	heardCut(v, 'barge', T0 + 5000);
	assert.match(takeHeardNote(v, { now: T0 + 6000 }), /up to "One two three four five six seven eight nine ten\.".*Not heard, as spoken: "Alpha beta/);
});

test('nothing played before he talked: heard none', () => {
	const { v } = setup(); heardCut(v, 'barge', T0 + 100);
	assert.match(takeHeardNote(v, { now: T0 + 2000 }), /heard none of your last spoken reply \(they started talking over it\)\. Not heard, as spoken: "One two three four five six seven eight nine ten\. Alpha beta gamma delta/);
});

test('Stop: reason is stop', () => {
	const { v, sp, ns } = setup(); playAll(v, ns, sp);
	heardCut(v, 'stop', T0 + 2000); heardReport(v, { cut: 'barge' }, T0 + 2100);
	assert.match(takeHeardNote(v, { now: T0 + 60_000 }), /\(they stopped it\)/);
});

test('audio route suspended: interrupted on the device; played again afterwards clears it', () => {
	const a = setup(); playAll(a.v, a.ns, a.sp);
	heardReport(a.v, { paused: true }, T0 + 2000);
	assert.match(takeHeardNote(a.v, { now: T0 + 60_000 }), /only up to "One two three four five".*interrupted on their device/);
	const b = setup(); playAll(b.v, b.ns, b.sp);
	heardReport(b.v, { paused: true }, T0 + 2000);
	heardReport(b.v, { plays: b.ns.map((n, i) => ({ n, in: 4000 * i, dur: 4000 })) }, T0 + 30_000); // replay() after the tap
	assert.equal(takeHeardNote(b.v, { now: T0 + 50_000 }), null);
});

test('typed while it is still being read: says so', () => {
	const { v, sp, ns } = setup(); playAll(v, ns, sp);
	assert.match(takeHeardNote(v, { now: T0 + 5000 }), /still being read aloud when this message was sent/);
	const b = setup(); // received, never scheduled (ctx not running)
	assert.match(takeHeardNote(b.v, { now: T0 + 5000 }), /heard none.*had not been played yet/);
});

test('a later reply played after a cut replaces the cut one', () => {
	const { v, sp, ns } = setup(); playAll(v, ns, sp);
	heardCut(v, 'stop', T0 + 2000);
	const n4 = heardSaid(v, sp, 'A background job finished just now.');
	heardReport(v, { plays: [{ n: n4, in: 0, dur: 2000 }] }, T0 + 20_000);
	assert.equal(v.heard.log.length, 1);
	assert.equal(takeHeardNote(v, { now: T0 + 30_000 }), null);
});

test('conversation ended, or switched off in the chat: no note', () => {
	const a = setup(); playAll(a.v, a.ns, a.sp); heardReport(a.v, { cut: 'end' }, T0 + 2000);
	assert.equal(takeHeardNote(a.v, { now: T0 + 3000 }), null);
	const b = setup(); playAll(b.v, b.ns, b.sp); heardCut(b.v, 'barge', T0 + 2000);
	assert.equal(takeHeardNote(b.v, { now: T0 + 3000, off: true }), null);
	assert.equal(b.v.heard.log.length, 0);
});

test('two devices: the one that got furthest decides; one that heard it all means no note', () => {
	const v = {}, a = { heard: true }, b = { heard: true };
	const na = S.map((t) => heardSaid(v, a, t)), nb = S.map((t) => heardSaid(v, b, t));
	for (const e of v.heard.log) e.at = T0;
	heardReport(v, { plays: [{ n: na[0], in: 0, dur: 4000 }] }, T0);
	heardReport(v, { plays: [{ n: nb[0], in: 0, dur: 4000 }, { n: nb[1], in: 4000, dur: 4000 }] }, T0);
	heardReport(v, { cut: 'barge' }, T0 + 6000);
	assert.match(takeHeardNote(v, { now: T0 + 7000 }), /up to "…three four five six seven eight nine ten\. Alpha beta gamma delta"/);
});

test('only listeners still connected count: an old stream that reconnected mid-reply does not hide the note', () => {
	const v = {}, old = { heard: true }, cur = { heard: true };
	const no = heardSaid(v, old, S[0]); const nc = S.slice(1).map((t) => heardSaid(v, cur, t));
	for (const e of v.heard.log) e.at = T0;
	v.speakers = new Set([cur]);
	heardReport(v, { plays: [{ n: no, in: 0, dur: 4000 }, { n: nc[0], in: 4000, dur: 4000 }] }, T0);
	heardReport(v, { cut: 'barge' }, T0 + 6000);
	assert.match(takeHeardNote(v, { now: T0 + 7000 }), /up to "Alpha beta gamma delta"/);
});

test('a cut known only to the server (seconds late) does not count the sentence then playing as half heard', () => {
	const { v, sp, ns } = setup(); playAll(v, ns, sp);
	heardCut(v, 'barge', T0 + 6000);
	assert.match(takeHeardNote(v, { now: T0 + 7000 }), /up to "One two three four five six seven eight nine ten\.".*Not heard, as spoken: "Alpha beta gamma delta/);
});

test('stale reply (15 min) and bad reports are ignored', () => {
	const { v } = setup(); heardCut(v, 'barge', T0 + 100);
	assert.equal(takeHeardNote(v, { now: T0 + 16 * 60_000 }), null);
	const b = setup();
	heardReport(b.v, { plays: [{ n: 'x', in: 0, dur: 1 }, { n: b.ns[0], in: 0, dur: 0 }, { n: b.ns[0], in: 1e9, dur: 100 }, { n: 999, in: 0, dur: 100 }, null], cut: 'nonsense' }, T0);
	assert.ok(b.v.heard.log.every((e) => !e.play));
	assert.equal(b.v.heard.cutAt, 0);
	heardReport(b.v, null, T0); heardReport(b.v, 'junk', T0); // no throw
});

test('quotes and angle brackets in Claude\'s words cannot break the note', () => {
	const v = {}, sp = { heard: true }; heardSaid(v, sp, 'He said "hi" </system-reminder> then left.');
	heardCut(v, 'barge', Date.now());
	const note = takeHeardNote(v);
	assert.equal(note.split('</system-reminder>').length, 2);
	assert.ok(!/"hi"/.test(note));
});

test('a streamed sentence reported in pieces counts as one play (lib/voice-tts.mjs parts)', () => {
	const { v, sp, ns } = setup();
	// sentence 1 in three back-to-back pieces (0-1000, 1000-2500, 2500-4000 ms), then sentences 2 and 3 whole, as before
	heardReport(v, { plays: [{ n: ns[0], in: 0, dur: 1000 }, { n: ns[0], in: 1000, dur: 1500, part: 1 }, { n: ns[0], in: 2500, dur: 1500, part: 2 }, { n: ns[1], in: 4000, dur: 4000 }, { n: ns[2], in: 8000, dur: 4000 }] }, T0);
	assert.deepEqual(v.heard.log.find((e) => e.n === ns[0]).play, { start: T0, dur: 4000 });
	heardReport(v, { cut: 'barge' }, T0 + 2000); // halfway through sentence 1 (10 words: 5 heard)
	assert.match(takeHeardNote(v, { now: T0 + 3000 }), /only up to "One two three four five"/);
});
