// lib/askreply.mjs: reading a chat's whole reply to one marked message (send_message_with_reply). No server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { askText, replyAfter, askState, anchorMidTurn, newAskId, ASK_ID, JOB_NAME } from '../lib/askreply.mjs';

const ask = 'abcde12345', other = 'zzzzz99999';
const user = (text) => ({ t: 'user', uuid: 'u', text });
const said = (...texts) => ({ t: 'assistant', blocks: texts.map((text) => ({ type: 'text', text })) });
const fakeLive = (state, pending = [], tasks = []) => ({ state: () => state, pending: new Map(pending.map((p, i) => [String(i), p])), tasks: new Map(tasks.map((t, i) => [String(i), t])) });

test('ask ids and the marker line', () => {
	for (let i = 0; i < 50; i++) assert.match(newAskId(), ASK_ID);
	const t = askText(ask, 'hello', '11111111-2222-4333-8444-555555555555');
	assert.match(t.split('\n')[0], /another build chat 11111111-2222-4333-8444-555555555555 via build tools; ask abcde12345\./);
	assert.equal(t.split('\n').slice(1).join('\n'), 'hello');
});

test('a cjob job waking a chat: its header names the job and keeps the marker', () => {
	const t = askText(ask, 'do the thing', '', 'morning-check');
	assert.match(t.split('\n')[0], /^\[Scheduled job "morning-check" \(cjob\) via build tools; ask abcde12345\. .*job's result/);
	assert.equal(replyAfter([user(t), said('done it'), { t: 'result' }], ask).text, 'done it');
	assert.ok(JOB_NAME.test('morning-check') && !JOB_NAME.test('Bad Name') && !JOB_NAME.test('x"]\n'));
});

test('replyAfter collects every text block after the ask, up to the turn end', () => {
	const events = [user('earlier'), said('old answer'), user(askText(ask, 'q?')), said('first part'),
		{ t: 'assistant', blocks: [{ type: 'tool_use', name: 'Read' }] }, { t: 'assistant', parent: 'toolu_x', blocks: [{ type: 'text', text: 'subagent noise' }] },
		{ t: 'assistant', synthetic: true, blocks: [{ type: 'text', text: 'synthetic' }] }, said('second part', 'Merged: x into master'), { t: 'result', isError: false }, said('a later turn')];
	const r = replyAfter(events, ask);
	assert.equal(r.delivered, true); assert.equal(r.done, true);
	assert.equal(r.text, 'first part\n\nsecond part\n\nMerged: x into master');
	assert.equal(replyAfter(events, other).delivered, false);
	// found anywhere (a rebuilt log may put a meeting brief ahead of it)
	assert.equal(replyAfter([user(`${'y'.repeat(30000)}\n${askText(ask, 'q')}`)], ask).delivered, true);
	// a rebuilt log has no result events: the next turn's own message ends it, a mid-turn word does not
	const rebuilt = [user(askText(ask, 'q?')), said('one'), { t: 'user', text: 'also this', midTurn: true }, said('two'), user('a new turn'), said('three')];
	const rb = replyAfter(rebuilt, ask);
	assert.deepEqual([rb.done, rb.text], [true, 'one\n\ntwo']);
});

test('askState: replied, working, waiting, queued, held, failed, unknown', () => {
	const sent = user(askText(ask, 'q?'));
	const v = (events, live, queued = []) => ({ events, live, queued });
	const st = (x, meta) => askState(x, ask, meta);
	assert.equal(st(v([sent, said('done'), { t: 'result' }], fakeLive('idle'))).status, 'replied');
	assert.equal(st(v([sent, said('done'), { t: 'result' }], fakeLive('idle', [], [{ background: true }]))).background, true);
	const w = st(v([sent, said('so far')], fakeLive('running')));
	assert.deepEqual([w.status, w.reply], ['working', 'so far']);
	const q = st(v([sent, said('which one?')], fakeLive('requires_action', [{ kind: 'question' }])));
	assert.deepEqual([q.status, q.question], ['waiting', 'a question card for Ben']);
	assert.equal(st(v([], fakeLive('running'), [{ text: askText(ask, 'q?'), reason: 'after' }])).status, 'queued');
	assert.equal(st(v([], null, [{ text: askText(ask, 'q?'), reason: 'held' }])).status, 'held');
	assert.equal(st(v([], null)).status, 'unknown');
	assert.deepEqual(st({ events: [], live: null, queued: [], starting: true }).status, 'queued'); // taken off the queue, waking
	assert.equal(st(v([sent, said('ok'), user('next turn')], null)).status, 'replied');
	const f = st(v([sent, said('x'), { t: 'result', isError: true, text: 'boom' }], fakeLive('idle')));
	assert.deepEqual([f.status, f.error, f.reply], ['failed', 'boom', 'x']);
	// a log rebuilt from the transcript has no result event: a finished turn is judged by the session's timestamps
	assert.equal(st(v([sent, said('ok')], null), { lastUserAt: 10, lastResultAt: 20 }).status, 'replied');
	assert.equal(st(v([sent, said('ok')], null), { lastUserAt: 30, lastResultAt: 20 }).status, 'failed');
});

test('a turn cut by a preempt is reported as failed, saying so', () => {
	const r = replyAfter([user(askText(ask, 'q?')), said('half'), { t: 'result', isError: true, preempted: true, subtype: 'error_during_execution' }], ask);
	assert.equal(r.done, true); assert.equal(r.failed, true); assert.match(r.error, /interrupted/); assert.equal(r.text, 'half');
});

// 2026-11-19: asks go INTO a running turn by default; the reply is anchored where the CLI took the message in (transcript)
test('a mid-turn ask: not answered by text written before the CLI took it in, nor by the result of a turn that never saw it', () => {
	const q = askText(ask, 'q?');
	const mk = (events, lines) => ({ id: 's', events, live: { state: () => 'running', pending: new Map(), tasks: new Map() }, mgr: { pathFor: () => 'f' }, _lines: lines });
	const rd = (v) => ({ read: () => v._lines.map((o) => JSON.stringify(o)).join('\n') });
	// sent while the model wrote text; taken in with the Bash result (uuid r1)
	const ev = [user('work'), { t: 'user', uuid: 'b1', text: q, midTurn: true }, said('still on its own work'), { t: 'assistant', uuid: 'a1', blocks: [{ type: 'tool_use', name: 'Bash' }] }, { t: 'tool_result', uuid: 'r1', id: 't1' }, said('the answer'), { t: 'result', isError: false }];
	const v = mk(ev, [{ type: 'user', uuid: 'r1', parentUuid: 'a1' }, { type: 'attachment', uuid: 'x1', parentUuid: 'r1', attachment: { type: 'queued_command', prompt: [{ type: 'text', text: q }] } }]);
	assert.equal(anchorMidTurn(v, ask, 1, rd(v)), 4);
	// askState reads through pathFor: give it the same lines by patching the reader in a copy of the event
	const v2 = mk(ev.map((e) => ({ ...e })), v._lines); v2.events[1].anchorEv = v2.events[4];
	const st = askState(v2, ask, {});
	assert.equal(st.status, 'replied'); assert.equal(st.reply, 'the answer');
	// not taken in yet (no line in the transcript): working, even with a card open and even after a result
	const v3 = mk([user('work'), { t: 'user', uuid: 'b1', text: q, midTurn: true }, said('tail of its own work'), { t: 'result', isError: false }], []);
	v3.live.state = () => 'requires_action';
	assert.equal(anchorMidTurn(v3, ask, 1, rd(v3)), null);
	v3.mgr.pathFor = () => '/nonexistent/x.jsonl';
	assert.equal(askState(v3, ask, {}).status, 'working');
	v3.live = null; assert.equal(askState(v3, ask, {}).status, 'failed'); // gone before taking it in
	// it started a turn of its own after that result: the reply is the next turn's text
	const v4 = mk([...v3.events, said('the real answer'), { t: 'result', isError: false }], [{ type: 'user', uuid: 'p1', message: { content: q } }]);
	assert.equal(anchorMidTurn(v4, ask, 1, rd(v4)), 3);
	assert.equal(replyAfter(v4.events, ask, { from: 3 }).text, 'the real answer');
});

test('mid-turn anchor: survives the log being trimmed; a new-turn ask behind another message anchors after ITS turn', () => {
	const q = askText(ask, 'q?');
	const ev = [{ t: 'user', uuid: 'b1', text: q, midTurn: true }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'tool_use', name: 'Bash' }] }, { t: 'tool_result', uuid: 'r1' }, said('the answer'), { t: 'result' }];
	const lines = [{ type: 'attachment', uuid: 'x', parentUuid: 'r1', attachment: { type: 'queued_command' } , q }];
	const v = { events: [user('old'), user('older'), ...ev], live: {} };
	const read = () => lines.map((o) => JSON.stringify(o)).join('\n');
	assert.equal(anchorMidTurn(v, ask, 2, { read }), 4);
	v.events.splice(0, 2); // trimmed
	assert.equal(anchorMidTurn(v, ask, 0, { read: () => '' }), 2);
	// ask sent mid-turn; T1 ends; another message M runs as T2 (its own user line); the ask's line hangs off T2's last message
	const ev2 = [{ t: 'user', uuid: 'b2', text: q, midTurn: true }, said('t1 tail'), { t: 'result' }, { t: 'assistant', uuid: 'm2', blocks: [{ type: 'text', text: 'answer to M' }] }, { t: 'result' }, said('the ask answer'), { t: 'result' }];
	const v2 = { events: ev2, live: {} };
	const a2 = anchorMidTurn(v2, ask, 0, { read: () => JSON.stringify({ type: 'user', uuid: 'p', parentUuid: 'm2', message: { content: q } }) });
	assert.equal(a2, 4); assert.equal(replyAfter(ev2, ask, { from: a2 }).text, 'the ask answer');
});

test('replyAfter splits narration from the final answer at the turn\'s last tool call', () => {
	const tool = { t: 'assistant', blocks: [{ type: 'tool_use', name: 'Bash' }] };
	const ev = [user(askText(ask, 'q?')), said("I'll start from master."), tool, { t: 'assistant', blocks: [{ type: 'text', text: 'Fixing the flick.' }, { type: 'tool_use', name: 'Edit' }] },
		{ t: 'assistant', parent: 'toolu_x', blocks: [{ type: 'text', text: 'subagent noise' }, { type: 'tool_use', name: 'Read' }] }, // a subagent's tool call is not the turn's
		said('Done: the flick sends.', 'Merged: x into master'), { t: 'result' }];
	const r = replyAfter(ev, ask);
	assert.equal(r.text, "I'll start from master.\n\nFixing the flick.\n\nDone: the flick sends.\n\nMerged: x into master");
	assert.equal(r.final, 'Done: the flick sends.\n\nMerged: x into master');
	assert.equal(r.narration, "I'll start from master.\n\nFixing the flick.");
	// no tool call: all of it is the answer
	const plain = replyAfter([user(askText(ask, 'q?')), said('one', 'two'), { t: 'result' }], ask);
	assert.deepEqual([plain.final, plain.narration], ['one\n\ntwo', '']);
	// it ended on a tool call with nothing after: its last text block stands as the answer
	const ended = replyAfter([user(askText(ask, 'q?')), said('a'), tool, said('b'), tool, { t: 'result' }], ask);
	assert.deepEqual([ended.final, ended.narration], ['b', 'a']);
	// askState passes the split only when there is narration
	const st = askState({ events: ev, live: fakeLive('idle'), queued: [] }, ask);
	assert.deepEqual([st.status, st.final, st.narration], ['replied', r.final, r.narration]);
	assert.equal('final' in askState({ events: [user(askText(ask, 'q?')), said('x'), { t: 'result' }], live: fakeLive('idle'), queued: [] }, ask), false);
});

test('narration and final answer share the 60k cap, the final answer first', () => {
	const big = 'n'.repeat(50_000), fin = 'f'.repeat(20_000), tool = { t: 'assistant', blocks: [{ type: 'tool_use', name: 'Bash' }] };
	const r = replyAfter([user(askText(ask, 'q?')), said(big), tool, said(fin), { t: 'result' }], ask);
	assert.equal(r.final, fin);
	assert.ok(r.narration.startsWith('n'.repeat(40_000)) && r.narration.endsWith('[... cut at 40000 characters]'));
	assert.ok(r.final.length + r.narration.length <= 60_100);
	const huge = replyAfter([user(askText(ask, 'q?')), said(big), tool, said('f'.repeat(70_000)), { t: 'result' }], ask);
	assert.equal(huge.narration, ''); assert.match(huge.final, /cut at 60000 characters\]$/);
	// askState still passes the split, so the note carries the final answer, not the narration-first whole
	const hs = askState({ events: [user(askText(ask, 'q?')), said(big), tool, said('f'.repeat(70_000)), { t: 'result' }], live: fakeLive('idle'), queued: [] }, ask);
	assert.deepEqual([hs.narration, hs.final.slice(0, 3)], ['', 'fff']);
});
