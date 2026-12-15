// lib/msg-delivery.mjs: what became of a message sent into a running turn, from the CLI's command_lifecycle frames and the
// turn's result. A stand-in process and view; no server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { trackMidTurn, onLifecycle, onResult, onClosed } from '../lib/msg-delivery.mjs';

function setup() {
	const out = [];
	const live = { inflight: new Map(), view: { emit: (e) => out.push(e) } };
	const msg = (uuid) => { const ev = { t: 'user', uuid, text: uuid, midTurn: true }; trackMidTurn(live, ev); return ev; };
	return { live, out, msg };
}
const lc = (command_uuid, state) => ({ type: 'command_lifecycle', command_uuid, state });

test('waiting until the CLI folds it in at the next step, then seen; later frames change nothing', () => {
	const { live, out, msg } = setup();
	const a = msg('a');
	assert.equal(a.delivery, 'waiting'); // set before the user event is emitted, so the page draws it at once
	onLifecycle(live, lc('a', 'queued'));
	assert.deepEqual(out, []);
	onLifecycle(live, lc('a', 'started'));
	assert.equal(a.delivery, 'seen');
	assert.deepEqual(out, [{ t: 'delivery', uuid: 'a', state: 'seen' }]);
	onLifecycle(live, lc('a', 'completed'));
	onResult(live, { type: 'result', user_message_uuids: ['x', 'a'] });
	assert.equal(out.length, 1);
	assert.equal(live.inflight.size, 0);
});

test('the turn ends before its next step: sent after this reply, then seen when its own turn starts', () => {
	const { live, out, msg } = setup();
	const a = msg('a');
	onResult(live, { type: 'result', user_message_uuids: ['first'] });
	assert.equal(a.delivery, 'next');
	onLifecycle(live, lc('a', 'started'));
	assert.deepEqual(out.map((e) => e.state), ['next', 'seen']);
});

test('a message already sent after the reply counts as seen at the next result, even unlisted and with no started frame', () => {
	const { live, out, msg } = setup();
	const a = msg('a');
	onResult(live, { type: 'result', user_message_uuids: ['first'] });
	onResult(live, { type: 'result' }); // its own turn ended; an older CLI lists nothing
	assert.equal(a.delivery, 'seen'); assert.equal(live.inflight.size, 0);
	onClosed(live); // the idle sleep later: no "lost"
	assert.deepEqual(out.map((e) => e.state), ['next', 'seen']);
});

test('a result that lists it counts as seen when no lifecycle frame came', () => {
	const { live, msg } = setup();
	const a = msg('a'), b = msg('b');
	onResult(live, { type: 'result', user_message_uuids: ['first', 'a'] });
	assert.equal(a.delivery, 'seen'); assert.equal(b.delivery, 'next');
	assert.deepEqual([...live.inflight.keys()], ['b']);
});

test('cancelled by the CLI: dropped; the process ending first: lost', () => {
	const { live, out, msg } = setup();
	msg('a'); msg('b');
	onLifecycle(live, lc('a', 'cancelled'));
	onClosed(live);
	assert.deepEqual(out, [{ t: 'delivery', uuid: 'a', state: 'dropped' }, { t: 'delivery', uuid: 'b', state: 'lost' }]);
	assert.equal(live.inflight.size, 0);
});

test('frames for messages it does not track (new turns, other uuids) are ignored', () => {
	const { live, out } = setup();
	onLifecycle(live, lc('zzz', 'started'));
	onResult(live, { type: 'result', user_message_uuids: ['zzz'] });
	onClosed(live);
	assert.deepEqual(out, []);
});
