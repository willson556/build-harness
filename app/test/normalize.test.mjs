// normalize() (lib/chat.mjs): SDK / transcript messages -> page events, as a table of shapes. No claude, no server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../lib/chat.mjs';

const view = () => ({ id: 'aaaaaaaa-1111-4222-8333-444444444444', replayCards: new Map(), live: null,
	mgr: { dataDir: '/tmp/none', store: { session: () => ({}) }, secretsOf: () => ({}), cacheImage: () => '/cache/x.png' } });
const asst = (content, o = {}) => ({ type: 'assistant', uuid: 'u1', message: { id: 'm1', content }, ...o });
const usr = (content, o = {}) => ({ type: 'user', uuid: 'u2', message: { role: 'user', content }, ...o });
const live = (m, v = view()) => normalize(m, v, { live: true });
const disk = (m, v = view()) => normalize(m, v, { live: false });

const rows = [
	['assistant text', () => live(asst([{ type: 'text', text: 'hello' }])), (o) => { assert.equal(o.length, 1); assert.equal(o[0].t, 'assistant'); assert.deepEqual(o[0].blocks, [{ type: 'text', text: 'hello' }]); assert.equal(o[0].parent, null); }],
	['blank assistant text is dropped', () => live(asst([{ type: 'text', text: '  ' }])), (o) => assert.equal(o.length, 0)],
	['thinking block', () => live(asst([{ type: 'thinking', thinking: 'hm' }])), (o) => assert.deepEqual(o[0].blocks, [{ type: 'thinking', text: 'hm' }])],
	['tool_use', () => live(asst([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }])), (o) => assert.deepEqual(o[0].blocks[0], { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } })],
	['subagent message keeps its parent', () => live(asst([{ type: 'text', text: 'x' }], { parent_tool_use_id: 'p1' })), (o) => assert.equal(o[0].parent, 'p1')],
	['AskUserQuestion live: no card here (canUseTool posts it)', () => live(asst([{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [] } }])), (o) => { assert.equal(o.length, 1); assert.equal(o[0].blocks[0].type, 'tool_use'); }],
	['AskUserQuestion from disk: a question card', () => { const v = view(); const o = disk(asst([{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Q?' }] } }]), v); return { o, v }; },
		({ o, v }) => { assert.deepEqual(o.map((e) => e.t), ['question']); assert.equal(o[0].reqId, 'q1'); assert.equal(v.replayCards.get('q1'), 'AskUserQuestion'); }],
	['ExitPlanMode from disk: a plan card', () => disk(asst([{ type: 'tool_use', id: 'p1', name: 'ExitPlanMode', input: { plan: 'do it' } }])), (o) => assert.equal(o.at(-1).t, 'plan')],
	['synthetic assistant (rate limit)', () => live(asst([{ type: 'text', text: 'limit' }], { error: 'rate_limit' })), (o) => assert.equal(o[0].synthetic, true)],
	['tool_result', () => live(usr([{ type: 'tool_result', tool_use_id: 't1', content: 'out' }])), (o) => assert.deepEqual(o.map((e) => [e.t, e.id, e.text, e.isError]), [['tool_result', 't1', 'out', false]])],
	['tool_result error with image parts', () => live(usr([{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'bad' }, { type: 'image', source: {} }] }])), (o) => { assert.equal(o[0].isError, true); assert.equal(o[0].images, 1); assert.equal(o[0].text, 'bad'); }],
	['own message live: not echoed', () => live(usr('typed by Ben')), (o) => assert.equal(o.length, 0)],
	['own message from disk: a user event', () => disk(usr('typed by Ben')), (o) => { assert.equal(o[0].t, 'user'); assert.equal(o[0].text, 'typed by Ben'); }],
	['move note after his words is not shown in his bubble (2026-12-02)', () => disk(usr([{ type: 'text', text: 'how do i access on mobile?' }, { type: 'text', text: '<system-reminder>This conversation was moved by another build chat (the move_chat tool) to /x.</system-reminder>' }])), (o) => { assert.equal(o.length, 1); assert.equal(o[0].text, 'how do i access on mobile?'); }],
	['a message of only reminders shows nothing', () => disk(usr([{ type: 'text', text: '<system-reminder>Your last request was refused because the login ...</system-reminder>' }, { type: 'text', text: '<system-reminder>Another note</system-reminder>' }])), (o) => assert.equal(o.length, 0)],
	['a shared-desktop note with its screen shows nothing on reload (2026-12-07 review: it was a picture bubble)', () => disk(usr([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } }, { type: 'text', text: '<system-reminder>Ben is driving desktop :200 (x) in build\'s viewer, sharing these actions with this chat live. 11:00:00 to 11:00:04: - clicked at (1, 2) A screenshot of the screen at the end is attached.</system-reminder>' }])), (o) => assert.equal(o.length, 0)],
	['his own picture with a hidden note still shows', () => disk(usr([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } }, { type: 'text', text: '<system-reminder>Another note</system-reminder>' }])), (o) => { assert.equal(o.length, 1); assert.deepEqual(o[0].images, ['/cache/x.png']); }],
	['reminder glued to the end of one text block is cut', () => disk(usr('real words\n\n<system-reminder>note</system-reminder>')), (o) => assert.equal(o[0].text, 'real words')],
	['disk events carry the transcript time', () => disk(usr('hi', { timestamp: '2026-11-20T10:00:00.000Z' })), (o) => assert.equal(o[0].ts, Date.parse('2026-11-20T10:00:00.000Z'))],
	['replayed message is skipped', () => disk(usr('again', { isReplay: true })), (o) => assert.equal(o.length, 0)],
	['subagent prompt is not shown', () => disk(usr('do the thing', { parent_tool_use_id: 'p1' })), (o) => assert.equal(o.length, 0)],
	['system-reminder text is hidden', () => disk(usr('<system-reminder>note</system-reminder>')), (o) => assert.equal(o.length, 0)],
	['isMeta text is hidden', () => disk(usr('anything', { isMeta: true })), (o) => assert.equal(o.length, 0)],
	['interrupt marker becomes a Stopped note', () => disk(usr('[Request interrupted by user]')), (o) => assert.deepEqual(o.map((e) => [e.t, e.text]), [['note', 'Stopped.']])],
	['task notification', () => live(usr('<task-notification><task-id>b1</task-id><status>completed</status><summary>Done it</summary></task-notification>')), (o) => { assert.equal(o[0].t, 'taskdone'); assert.equal(o[0].taskId, 'b1'); assert.equal(o[0].status, 'completed'); assert.equal(o[0].summary, 'Done it'); }],
	['message from another session', () => live(usr('Another Claude session sent a message:\n<cross-session-message from-name="side">hello there</cross-session-message>')), (o) => { assert.equal(o[0].t, 'peer'); assert.equal(o[0].from, 'side'); assert.equal(o[0].text, 'hello there'); }],
	['compaction summary', () => live(usr('This session is being continued from a previous conversation. Summary...')), (o) => { assert.equal(o[0].t, 'compact'); assert.equal(o[0].trigger, 'summary'); }],
	['isCompactSummary flag', () => live(usr('anything', { isCompactSummary: true })), (o) => assert.equal(o[0].t, 'compact')],
	['attached file line becomes a chip from disk', () => disk(usr('look\nAttached file: /tmp/none/uploads/s/ab-1-x.pdf (PDF, 3 pages; open it with the Read tool)')), (o) => { assert.equal(o[0].t, 'user'); assert.equal(o[0].text, 'look'); assert.equal(o[0].files.length, 1); assert.equal(o[0].files[0].pages, 3); }],
	['empty user message', () => live(usr([])), (o) => assert.equal(o.length, 0)],
	['an unknown message type is ignored, not thrown', () => live({ type: 'rate_limit_event' }), (o) => assert.equal(o.length, 0)]
];
for (const [name, run, check] of rows) test('normalize: ' + name, () => check(run()));
