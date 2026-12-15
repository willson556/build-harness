// A subagent's thinking reaches the feed only as a coalesced character count ({t: sub_think, chars, parent}, not stored; lib/sub-think.mjs),
// never as text, nothing after the turn ended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subThinkPace, clearSubThink } from '../lib/sub-think.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mk = () => { const live = {}, evs = [], view = { live, emit: (e, o) => evs.push([e, o]) }; return { live, view, evs }; };
const think = (s) => ({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: s } });
test('thinking deltas are gathered per 150 ms into one count, with no text', async () => {
	const { live, view, evs } = mk();
	subThinkPace(live, view, 'tool1', think('abcd')); subThinkPace(live, view, 'tool1', think('efghij'));
	assert.equal(evs.length, 0, 'not at once');
	await sleep(220);
	assert.deepEqual(evs, [[{ t: 'sub_think', chars: 10, parent: 'tool1', parents: 1 }, { store: false }]]);
});
test('other events and empty pings add nothing', async () => {
	const { live, view, evs } = mk();
	subThinkPace(live, view, 'x', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } }); subThinkPace(live, view, 'x', think('')); subThinkPace(live, view, 'x', { type: 'content_block_start' });
	await sleep(220); assert.equal(evs.length, 0);
});
test('nothing fires after the turn ended or the process closed', async () => {
	const a = mk(); subThinkPace(a.live, a.view, 'x', think('abc')); clearSubThink(a.live); await sleep(220); assert.equal(a.evs.length, 0);
	const b = mk(); subThinkPace(b.live, b.view, 'x', think('abc')); b.view.live = null; await sleep(220); assert.equal(b.evs.length, 0);
});
test('how many subagents think in the window is counted (parents)', async () => {
	const { live, view, evs } = mk();
	subThinkPace(live, view, 'a', think('abcd')); subThinkPace(live, view, 'b', think('efgh')); subThinkPace(live, view, 'a', think('ij'));
	await sleep(220);
	assert.equal(evs.length, 1); assert.equal(evs[0][0].parents, 2); assert.equal(evs[0][0].chars, 10);
});
