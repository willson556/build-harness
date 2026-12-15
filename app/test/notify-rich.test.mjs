// The iPhone app's expanded notification and Reply (2026-12-13, Ben: "iphone build app notifications should have expanded view and
// reply"): lib/notify.mjs carries the full text and a question card, lib/apns.mjs turns them into a category + `build` block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Notifier, cardOf, askText, cleanCard, HOLD } from '../lib/notify.mjs';
import { apnsPayload, CATEGORY } from '../lib/apns.mjs';

function rig(metas = {}, states = {}) {
	let t = 1_000_000_000_000;
	const pushes = [];
	const n = new Notifier({ store: { session: (id) => metas[id] }, state: (id) => states[id] || { state: 'idle', asks: 0 }, title: () => ({ project: 'proj', title: 'My chat' }),
		webpush: async (msg) => { pushes.push(msg); return 1; }, ntfy: () => {}, feed: null, link: () => '', now: () => t });
	return { n, pushes, later: async (ms) => { t += ms; clearTimeout(n.timer); return n.flush(); } };
}

test('cardOf / askText: one question\'s labels for buttons; every question and option for the expanded view', () => {
	const qs = [{ question: 'Red or blue?', header: 'Colour', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }] }, { question: 'Size?', options: [{ label: 'S' }] }];
	assert.deepEqual(cardOf('q1', qs), { reqId: 'q1', question: 'Red or blue?', options: ['Red', 'Blue'], multi: false, count: 2 });
	assert.equal(askText(qs), 'Red or blue?\n• Red (warm)\n• Blue\n\nSize?\n• S');
	assert.equal(cleanCard(null), null); assert.equal(cleanCard({ question: 'x' }), null, 'no reqId: nothing to answer');
	const long = 'Q'.repeat(900) + '?', label = 'L'.repeat(120);
	assert.deepEqual([cleanCard({ reqId: 'a', question: long, options: [label] }).question, cleanCard({ reqId: 'a', question: long, options: [label] }).options[0]], [long, label], 'the exact text: it is the answer key');
	assert.equal(cleanCard({ reqId: 'a', options: Array.from({ length: 9 }, (_, i) => 'o' + i) }).options.length, 6);
});

test('the router hands the full text and the card to the push; approvals get no rich part', async () => {
	const r = rig({ a: { notify: 'all' }, b: {}, c: {} }, { b: { state: 'requires_action' }, c: { state: 'requires_action' } });
	r.n.event('a', 'done', { text: 'Head line', full: 'Head line\n\nAll the rest of the reply.', durationMs: 60_000 });
	await r.later(HOLD.done);
	assert.deepEqual(r.pushes[0].rich, { sid: 'a', kind: 'done', chat: 'My chat', project: 'proj', text: 'Head line\n\nAll the rest of the reply.' });
	r.n.event('b', 'ask', { text: 'Red or blue?', sub: 'card', full: 'Red or blue?\n• Red\n• Blue', card: cardOf('q9', [{ question: 'Red or blue?', options: [{ label: 'Red' }, { label: 'Blue' }] }]) });
	await r.later(HOLD.ask);
	assert.equal(r.pushes[1].rich.card.reqId, 'q9'); assert.deepEqual(r.pushes[1].rich.card.options, ['Red', 'Blue']);
	r.n.event('c', 'ask', { text: 'OK to run: rm', sub: 'approval', danger: true });
	await r.later(HOLD.ask);
	assert.equal(r.pushes[2].rich ?? null, null, 'an approval opens the chat (Face ID), no Reply');
});

test('a board push for a chat carries the chat so Reply can message it; a summary carries nothing', async () => {
	const r = rig();
	await r.n.external(['-t', 'proj: Fix it', '--click', 'https://b.test/#/s/abc', 'Merged and deployed']);
	assert.deepEqual(r.pushes[0].rich, { sid: 'abc', kind: 'done', chat: 'proj: Fix it', project: '', text: 'Merged and deployed' });
	await r.n.external(['-t', 'Board: 2 cards', '--click', 'https://b.test/#/board', 'x']);
	assert.equal(r.pushes[1].rich ?? null, null);
	await r.n.external(['-t', 'proj: Key', '--click', 'https://b.test/#/s/def', 'Needs you: a secret to enter'], { kind: 'ask' });
	assert.equal(r.pushes[2].rich ?? null, null, 'a board "needs you" (maybe a secret form) gets no Reply');
});

test('apnsPayload: the category and build block for a chat, none without; the text is cut to fit 4 KB', () => {
	const plain = apnsPayload({ title: 't', body: 'b', url: '/', tag: 'x' });
	assert.equal(plain.aps.category, undefined); assert.equal(plain.build, undefined);
	const card = { reqId: 'q', question: 'Pick?', options: ['A', 'B'], multi: false, count: 1 };
	const p = apnsPayload({ title: 'proj: chat', body: 'Needs you: Pick?', url: '/#/s/s1', tag: 's1', badge: 1, rich: { sid: 's1', kind: 'ask', chat: 'chat', project: 'proj', text: 'Pick?\n• A\n• B', card } });
	assert.equal(p.aps.category, CATEGORY); assert.deepEqual(p.build, { sid: 's1', kind: 'ask', chat: 'chat', project: 'proj', text: 'Pick?\n• A\n• B', card });
	const big = apnsPayload({ title: 't', body: 'b', url: '/#/s/s1', tag: 's1', rich: { sid: 's1', kind: 'done', chat: 'c', text: 'é'.repeat(5000) } });
	assert.ok(Buffer.byteLength(JSON.stringify(big)) <= 4000, String(Buffer.byteLength(JSON.stringify(big))));
	assert.ok(big.build.text.endsWith('…') && big.build.text.length > 1000);
	assert.equal(big.aps.category, CATEGORY);
	const esc = apnsPayload({ title: 't', body: 'b', url: '/#/s/s1', tag: 's1', rich: { sid: 's1', kind: 'done', chat: 'c', text: '"\\\n'.repeat(3000) } });
	const n = Buffer.byteLength(JSON.stringify(esc));
	assert.ok(n <= 4000 && n > 3900, `escape-heavy text fills the room instead of emptying (${n} bytes)`);
	const huge = apnsPayload({ title: 't', body: 'b', url: '/#/s/s1', tag: 's1', rich: { sid: 's1', kind: 'ask', chat: 'c', text: 'x', card: { reqId: 'q', question: 'Q'.repeat(5000), options: ['a', 'b'], multi: false, count: 1 } } });
	assert.equal(huge.build, undefined); assert.equal(huge.aps.category, undefined);
	assert.ok(Buffer.byteLength(JSON.stringify(apnsPayload({ title: '漢'.repeat(200), body: '漢'.repeat(900), url: '/' }))) <= 4000, 'a multi-byte title and body fit too');
});

test('replyFull: the last top-level reply of the turn, whole; nothing once Ben has written since', async () => {
	const { replyFull } = await import('../lib/notify.mjs');
	const ev = [{ t: 'user', text: 'hi' }, { t: 'assistant', blocks: [{ type: 'text', text: 'First.' }] }, { t: 'assistant', parent: 'x', blocks: [{ type: 'text', text: 'subagent' }] }, { t: 'assistant', blocks: [{ type: 'tool_use' }, { type: 'text', text: '  Line one\nLine two  ' }] }];
	assert.equal(replyFull(ev), 'Line one\nLine two');
	assert.equal(replyFull([...ev, { t: 'user', text: 'more' }]), '');
});

test('the expanded view shows the chat\'s last message: a question after it, a failure before it, an explicit push too', async () => {
	const ev = [{ t: 'user', text: 'go' }, { t: 'assistant', blocks: [{ type: 'text', text: 'I checked both. Which way?' }] }];
	const r2 = rig({ a: {} }, { a: { state: 'requires_action' } });
	r2.n.event('a', 'ask', { text: 'Red or blue?', sub: 'question', questions: [{ question: 'Red or blue?', options: [{ label: 'Red' }, { label: 'Blue' }] }], reqId: 'q1', events: ev });
	await r2.later(HOLD.ask);
	assert.equal(r2.pushes[0].rich.text, 'I checked both. Which way?\n\nRed or blue?\n• Red\n• Blue');
	const r3 = rig({ b: {} }, { b: { state: 'idle' } });
	r3.n.event('b', 'failed', { text: 'exit 1', events: ev });
	await r3.later(HOLD.failed);
	assert.equal(r3.pushes[0].rich.text, 'exit 1\n\nLast message:\nI checked both. Which way?');
	const r4 = rig({ c: { notify: 'all' } });
	r4.n.event('c', 'done', { text: 'head', events: ev, durationMs: 60_000 });
	await r4.later(HOLD.done);
	assert.equal(r4.pushes[0].rich.text, 'I checked both. Which way?');
});

test('an explicit push for a chat carries that chat\'s last message for the expanded view (the banner keeps what was said)', async () => {
	const { Notifier: N } = await import('../lib/notify.mjs');
	const pushes = [];
	const n = new N({ store: { session: () => ({}) }, state: () => ({}), title: () => ({ project: 'proj', title: 'My chat' }), webpush: async (m) => { pushes.push(m); return { sent: 1, results: [] }; }, ntfy: () => {}, feed: null, link: () => '', now: () => 1 });
	n.lastReply = (sid) => (sid === 's1' ? 'The whole last reply.' : '');
	const lg = console.log; console.log = () => {};
	try {
		await n.explicit('s1', { body: 'Done, have a look' });
		assert.equal(pushes[0].body, 'Done, have a look');
		assert.deepEqual(pushes[0].rich, { sid: 's1', kind: 'done', chat: 'My chat', project: 'proj', text: 'The whole last reply.' });
		await n.explicit('s2', { body: 'No reply yet' });
		assert.equal(pushes[1].rich.text, 'No reply yet', 'nothing said yet: the message itself');
		await n.explicit(null, { body: 'test' });
		assert.equal(pushes[2].rich, undefined, 'the Settings test has no chat');
	} finally { console.log = lg; }
});
