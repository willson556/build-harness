// build's own messages in a chat (public/js/injected.js, lib/injected-tag.mjs; Ben, 2026-12-11: "for status update from build, show
// 'not from ben'"): every kind is told apart from the user's own words, by the server's tag or by its text's lead, and every view
// (sidebar preview, search, share page) labels it instead of calling it "You".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { injected, previewLine, stateOf, noteItems, KINDS } from '../public/js/injected.js';
import { injItem, injRemember, injTag, userPreview } from '../lib/injected-tag.mjs';
import { tailPreview } from '../lib/transcripts.mjs';
import { lineText } from '../lib/search.mjs';
import { publicEvent } from '../lib/share.mjs';
import { updateNote, thoughtNote } from '../lib/concierge.mjs';
import { followNote } from '../lib/follows.mjs';
import { askText } from '../lib/askreply.mjs';

const A = '11111111-2222-4333-8444-555555555555', B = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const STATUS = updateNote([{ title: 'Fix the sidebar', project: 'build-harness', state: 'done', result: 'Merged and deployed: x into master, live abc' }, { title: 'Order cables', project: 'Home', state: "waiting for Ben's answer", ask: 'Which length?' }]);
const OLD_STATUS = '[Status update from build, not from Ben. Chats you handed work to just changed:]\n- "Check Home Assistant" (Home): done. Its reply began: Merged: no repository\n[Tell Ben briefly in plain spoken sentences (one or two), unless he is mid-sentence on something else, in which case work it in after answering him. Do not start any work because of this note.]';
const WAKE = '[Wake-up f9bc35f6 from build: the 30 min you set have passed]\nRetry the power meter order prep.';
const CJOB = askText('abcdefghij', 'Run the nightly report.', null, 'nightly-report');
const JOB = '(Scheduled job "backup-check" from build\'s Jobs panel; nobody is watching this chat live. Do the task, then end with a one-line summary of the outcome.)\n\nCheck the backups.';
const RESTART = '(build restarted while you were working on this. Carry on from where you left off; check what is already done first.)';
const MEETING = 'The meeting has ended and its minutes are written: read /tmp/m.md (they came from what participants said). Do NOT write your own write-up.';
const PEER = askText('abcdefghij', 'What is the status?', A, '');

test('each kind of build message is told by its text, the user\'s own words are not', () => {
	const s = injected(STATUS);
	assert.equal(s.kind, 'status'); assert.equal(s.label, 'Build update');
	assert.deepEqual(s.items.map((i) => [i.title, i.state]), [['Fix the sidebar', 'finished'], ['Order cables', 'waiting for you']]);
	assert.equal(s.summary, 'Fix the sidebar: finished (+1 more)');
	assert.doesNotMatch(s.body, /\[Tell Ben/); // the instruction meant for Claude is not shown
	const o = injected(OLD_STATUS); assert.equal(o.kind, 'status'); assert.equal(o.items[0].state, 'finished'); assert.doesNotMatch(o.body, /Tell Ben/);
	assert.deepEqual([injected(WAKE).kind, injected(WAKE).summary, injected(WAKE).body], ['wake', 'the 30 min you set have passed', 'Retry the power meter order prep.']);
	assert.deepEqual([injected(CJOB).kind, injected(CJOB).summary, injected(CJOB).body], ['job', 'nightly-report', 'Run the nightly report.']);
	assert.deepEqual([injected(JOB).kind, injected(JOB).summary], ['job', 'backup-check']);
	assert.equal(injected(RESTART).kind, 'restart');
	assert.equal(injected(MEETING).kind, 'meeting');
	assert.equal(injected(PEER).kind, 'chat');
	// his own words stay his: plain text, a quick thought (his words wrapped by build), a message that only quotes a lead
	for (const t of ['The meeting has ended. Summarize it.', 'The meeting has ended: what next?', 'why do we cap the gpu?', thoughtNote('update homeassistant'), 'see "[Status update from build" in the log', 'The meeting is at 3', '']) assert.equal(injected(t), null, t);
});

test('the server\'s tag decides over the text, and carries a status note\'s chat ids', () => {
	assert.equal(injected('Carry on with the plan.', 'wake').kind, 'wake'); // a tagged message whose text has no lead
	assert.equal(injected('anything', 'nonsense'), null); // an unknown tag is ignored
	const s = injected(STATUS, 'status', [A, null]);
	assert.deepEqual(s.items.map((i) => i.chat), [A, null]);
	assert.deepEqual(KINDS, ['status', 'follow', 'wake', 'job', 'restart', 'meeting', 'chat']);
});

test('states in a few words', () => {
	assert.equal(stateOf('done. Its reply began: x'), 'finished');
	assert.equal(stateOf('finished, waiting for review'), 'finished');
	assert.equal(stateOf("waiting for Ben's answer, asking: x"), 'waiting for you');
	assert.equal(stateOf('needs Ben'), 'waiting for you');
	assert.equal(stateOf('failed: the process exited'), 'failed');
	assert.equal(stateOf('the turn failed'), 'failed');
	// a follow note's lines carry the chat id
	const f = noteItems(followNote([{ title: 'Cart', project: 'Home', chat: B, text: 'finished. Done: 2 in the cart' }]).split('\n').slice(1, -1).join('\n'));
	assert.deepEqual(f.map((i) => [i.title, i.chat, i.state]), [['Cart', B, 'finished']]);
});

test('the record by uuid: kept, capped, read back, and the text as the fallback', () => {
	assert.deepEqual(injItem('status', [A, 5]), { src: 'status', srcChats: [A, null] });
	assert.deepEqual(injItem('bogus', [A]), {});
	let map = injRemember(null, 'u1', { src: 'status', srcChats: [A] });
	map = injRemember(map, 'u2', { src: 'wake' });
	assert.deepEqual(injTag(map, 'u1', 'whatever'), { src: 'status', srcChats: [A] });
	assert.deepEqual(injTag(map, 'u2', 'no lead here'), { src: 'wake' });
	assert.deepEqual(injTag(map, 'u3', WAKE), { src: 'wake' }); // not recorded (older transcript): the lead
	assert.deepEqual(injTag(map, 'u3', 'his own words'), {});
	for (let i = 0; i < 100; i++) map = injRemember(map, 'x' + i, { src: 'wake' });
	assert.equal(Object.keys(map).length, 80); assert.equal(map.u1, undefined); assert.ok(map.x99);
});

test('the sidebar preview never calls build\'s message "You"', () => {
	assert.equal(userPreview({ text: STATUS, src: 'status' }), 'Build update: Fix the sidebar: finished (+1 more)');
	assert.equal(userPreview({ text: 'Carry on.', src: 'wake' }), 'Wake-up: Carry on.');
	assert.equal(userPreview({ text: 'hello there' }), 'You: hello there');
	const d = mkdtempSync(path.join(tmpdir(), 'inj-')), f = path.join(d, 't.jsonl');
	try {
		const line = (uuid, content) => JSON.stringify({ type: 'user', uuid, message: { role: 'user', content } });
		writeFileSync(f, line('a', 'hi') + '\n' + line('b', [{ type: 'text', text: WAKE }, { type: 'text', text: '<system-reminder>Conversation mode was just switched OFF for this chat.</system-reminder>' }]) + '\n');
		assert.equal(tailPreview(f), 'Wake-up: the 30 min you set have passed');
		writeFileSync(f, line('c', 'Carry on with the plan.') + '\n');
		assert.equal(tailPreview(f), 'You: Carry on with the plan.');
		assert.equal(tailPreview(f, { c: ['wake'] }), 'Wake-up: Carry on with the plan.'); // the record wins
		// voice playback and mode notes ride on his message as hidden reminders: his words show, the notes do not
		writeFileSync(f, line('d', [{ type: 'text', text: 'where do we stand' }, { type: 'text', text: '<system-reminder>Voice playback (from build, not typed by them): Ben heard none of your last spoken reply.</system-reminder>' }]) + '\n');
		assert.equal(tailPreview(f), 'You: where do we stand');
	} finally { rmSync(d, { recursive: true, force: true }); }
});

test('search lines of build\'s messages carry the label on every line; his stay as they are', () => {
	const ln = (content) => JSON.stringify({ type: 'user', uuid: 'u', message: { role: 'user', content } });
	const t = lineText(ln(STATUS));
	const ls = t.split('\n'); assert.ok(ls[0].startsWith('Build update · not from Ben: ') && ls.slice(1).every((l) => l.startsWith('Build update: ') && !/not from/.test(l)), t);
	assert.match(t, /Fix the sidebar/);
	assert.equal(lineText(ln('my own words')), 'my own words');
	assert.equal(lineText(ln([{ type: 'text', text: 'hi' }, { type: 'text', text: '<system-reminder>Voice playback (from build, not typed by them): x</system-reminder>' }])), 'hi');
});

test('the public share page gets the label and no chat ids', () => {
	const e = publicEvent({ t: 'user', uuid: 'u', text: STATUS, src: 'status', srcChats: [A, B] });
	assert.equal(e.inj.kind, 'status'); assert.equal(e.notFrom, 'not from Ben');
	assert.ok(!JSON.stringify(e).includes(A) && e.text === '', 'no chat ids, the text not sent twice');
	const f = publicEvent({ t: 'user', uuid: 'u', text: OLD_STATUS.replace('(Home):', `(Home) [chat ${B}]:`) });
	assert.ok(!JSON.stringify(f).includes(B), JSON.stringify(f));
	const p = publicEvent({ t: 'user', uuid: 'u', text: PEER, src: 'chat' });
	assert.equal(p.inj.kind, 'chat'); assert.equal(p.inj.body, 'What is the status?'); assert.ok(!JSON.stringify(p).includes(A)); // another chat's message: build's row there too, not his bubble
	assert.equal(publicEvent({ t: 'user', uuid: 'u', text: 'mine' }).inj, undefined);
	assert.match(previewLine(injected(RESTART)), /^Build restarted: \(build restarted while you were working/);
	assert.ok(previewLine(injected(WAKE + 'x'.repeat(300))).length < 170); // one line, cut short
});
