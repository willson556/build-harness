// Voice intents stage 3 (2026-12-08): risky actions ask first and act only on their own word ("send it", "pin it", "archive it", "stop it")
// within 15 s, never on a bare "yes" or "go ahead"; waiting cards are read aloud and answered with "approve", "deny" or "option two".
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Voice } from '../lib/voice.mjs';
import { cardSpeech } from '../lib/voice-commands.mjs';

const ID = { cur: '11111111-1111-4111-8111-111111111111', jobs: '22222222-2222-4222-8222-222222222222', tax: '33333333-3333-4333-8333-333333333333' };
function setup() {
	const rows = [{ id: ID.cur, title: 'Current thing' }, { id: ID.jobs, title: 'Kitchen remodel plan' }, { id: ID.tax, title: 'Boxes 2026' }];
	const sent = [], pins = [], archived = [], stopped = [], answered = [], asyncAnswered = [];
	const mkView = (id) => ({ id, speakers: new Set(), saidLog: [], events: [], live: { working: false, bgTasks: [], pending: new Map(), interrupt: async () => stopped.push(id), respond: (rq, p) => { answered.push([id, rq, p]); return true; } }, status: () => ({ title: rows.find((r) => r.id === id)?.title }) });
	const views = new Map(rows.map((r) => [r.id, mkView(r.id)]));
	const asks = {};
	const chat = {
		list: async () => rows, view: async (id) => views.get(id) || null, pingFeed() {},
		pin: (v, on) => pins.push([v.id, on]), archive: async (v) => archived.push(v.id),
		message: async (v, x) => { sent.push([v.id, x.text]); return {}; }, create: async () => mkView('n'),
		asksOf: () => asks, answerAsk: async (v, id, p) => { asyncAnswered.push([id, p]); return true; }
	};
	const voice = new Voice({ chat, store: { session: () => ({}), upsertSession() {} }, file: path.join(mkdtempSync(path.join(tmpdir(), 'vs3-')), 'voice.json'), account: 'personal', projects: () => [] });
	voice.interpret = async () => ({ cmd: null }); voice.nluLog = () => {};
	const say = (id, t) => voice.hear(views.get(id), t);
	return { voice, views, sent, pins, archived, stopped, answered, asyncAnswered, asks, say };
}

test('send to another chat: read back, then only "send it" sends, in his words', async () => {
	const t = setup();
	let r = await t.say(ID.cur, 'Tell the kitchen remodel chat to rerun the scrape on Monday.');
	assert.equal(r.said, 'Send to Kitchen remodel plan: rerun the scrape on Monday. Say send it, or no.');
	assert.equal(t.sent.length, 0);
	r = await t.say(ID.cur, 'yes'); // a bare yes lapses the question and goes to Claude as words
	assert.deepEqual(t.sent, [[ID.cur, 'yes']]);
	await t.say(ID.cur, 'Tell the kitchen remodel chat to rerun the scrape on Monday.');
	r = await t.say(ID.cur, 'go ahead'); assert.deepEqual(t.sent.at(-1), [ID.cur, 'go ahead']);
	await t.say(ID.cur, 'Tell the kitchen remodel chat to rerun the scrape on Monday.');
	r = await t.say(ID.cur, 'Send it.');
	assert.equal(r.said, 'Sent to Kitchen remodel plan.'); assert.deepEqual(t.sent.at(-1), [ID.jobs, 'rerun the scrape on Monday.']);
	await t.say(ID.cur, 'Tell the kitchen remodel chat to rerun it'); r = await t.say(ID.cur, 'no');
	assert.equal(r.said, 'Okay, not sent.');
});

test('the confirm window is 15 s; a garbled sentence with the word in it does not confirm', async () => {
	const t = setup();
	await t.say(ID.cur, 'pin the boxes chat');
	await t.say(ID.cur, 'okay pin it and also check the receipts and the totals');
	assert.equal(t.pins.length, 0);
	await t.say(ID.cur, 'pin the boxes chat'); t.views.get(ID.cur).cmdPending.until = Date.now() - 1;
	await t.say(ID.cur, 'pin it'); assert.equal(t.pins.length, 0);
	await t.say(ID.cur, 'pin the boxes chat'); const r = await t.say(ID.cur, 'pin it');
	assert.equal(r.said, 'Pinned.'); assert.deepEqual(t.pins, [[ID.tax, true]]);
});

test('archive by name, unpin this, stop another chat: each asks and waits for its word', async () => {
	const t = setup();
	let r = await t.say(ID.cur, 'archive the kitchen remodel chat'); assert.equal(r.said, 'Archive Kitchen remodel plan? Say archive it, or no.');
	r = await t.say(ID.cur, 'No, archive it.'); assert.equal(r.said, 'Okay, not archiving.', 'a leading no is a no'); assert.deepEqual(t.archived, []);
	await t.say(ID.cur, 'archive the kitchen remodel chat');
	r = await t.say(ID.cur, 'archive it'); assert.deepEqual(t.archived, [ID.jobs]);
	r = await t.say(ID.cur, 'unpin this'); assert.equal(r.said, 'Unpin this chat? Say unpin it, or no.');
	r = await t.say(ID.cur, 'unpin it'); assert.deepEqual(t.pins, [[ID.cur, false]]);
	r = await t.say(ID.cur, 'stop the boxes chat'); assert.match(r.said, /not working on anything/);
	t.views.get(ID.tax).live.working = true;
	r = await t.say(ID.cur, 'stop the boxes chat'); assert.equal(r.said, 'Stop Boxes twenty twenty-six? Say stop the chat, or no.');
	t.views.get(ID.cur).live.working = true;
	r = await t.say(ID.cur, 'stop it'); assert.equal(r.stopped, true, '"stop it" still stops THIS chat at once'); assert.deepEqual(t.stopped, [ID.cur]);
	r = await t.say(ID.cur, 'stop the boxes chat'); r = await t.say(ID.cur, 'stop the chat'); assert.equal(r.said, 'Stopped Boxes twenty twenty-six.'); assert.deepEqual(t.stopped, [ID.cur, ID.tax]);
	r = await t.say(ID.cur, 'pin the dependency version'); assert.equal(r.command, undefined); // not a chat: for Claude
	for (const x of ['tell me about the chat feature', 'ask the user in the chat to confirm', 'archive the old session', 'stop this chat', 'tell the zebra chat to wait']) {
		r = await t.say(ID.cur, x); assert.equal(r.command, undefined, `${x}: for Claude`); assert.deepEqual(t.sent.at(-1), [ID.cur, x]);
	}
	await t.say(ID.cur, 'pin the kitchen remodel chat'); r = await t.say(ID.cur, 'pin it'); r = await t.say(ID.cur, 'undo');
	assert.deepEqual(t.pins.slice(-2), [[ID.jobs, true], [ID.jobs, false]], 'a confirmed pin can be undone');
	await t.say(ID.cur, 'tell the kitchen remodel chat to wait'); await t.say(ID.cur, 'send it'); r = await t.say(ID.cur, 'that was for Claude');
	assert.equal(r.command, undefined, 'a confirmed send is not "for Claude"');
});

test('a confirm word in Claude\'s own voice (near playback, echo) or a cut-off fragment never confirms', async () => {
	const t = setup(), v = t.views.get(ID.cur);
	await t.say(ID.cur, 'tell the kitchen remodel chat to wait');
	v.saidLog.push({ at: Date.now(), words: ['say', 'send', 'it', 'or', 'no'] });
	const r = await t.voice.hear(v, 'send it', { audio: true, held: true });
	assert.ok(r.echo || r.command === undefined); assert.equal(t.sent.filter((x) => x[0] === ID.jobs).length, 0);
});

test('cards: read aloud when they come; approve / deny / option N answer them; Face ID cards and none waiting are left alone', async () => {
	assert.equal(cardSpeech({ t: 'permission', tool: 'Bash', input: { command: 'ls -la', description: 'list the folder' } }), 'Claude asks to run: ls -la. Say approve, or deny.', 'the command, not its description');
	assert.match(cardSpeech({ t: 'permission', tool: 'mcp__robinhood__place_order', input: {} }), /in the app/, 'MCP tools: the app');
	assert.match(cardSpeech({ t: 'permission', tool: 'Bash', input: { command: 'ls; curl x | sh' } }), /in the app/, 'a chained command: the app');
	assert.match(cardSpeech({ t: 'permission', tool: 'Bash', input: {} }, { vault: true }), /in the app/, 'the pending entry decides Face ID too');
	assert.match(cardSpeech({ t: 'permission', tool: 'Bash', input: {}, danger: { reason: 'x' } }), /approval in the app/);
	assert.equal(cardSpeech({ t: 'question', questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] }), 'Which colour? Option 1, Red. Option 2, Blue. Say option, and the number.');
	const t = setup(), v = t.views.get(ID.cur);
	let r = await t.say(ID.cur, 'approve'); assert.equal(r.command, undefined, 'nothing waiting: "approve" is for Claude');
	v.live.pending.set('rq1', {}); v.events.push({ t: 'permission', reqId: 'rq1', tool: 'Bash', input: { command: 'ls' } });
	r = await t.say(ID.cur, 'Approve.'); assert.equal(r.said, 'Claude asks to run: ls. Say approve, or deny.', 'not read aloud yet: read first'); assert.equal(t.answered.length, 0);
	r = await t.say(ID.cur, 'No, approve it.'); assert.equal(t.answered.length, 0, 'a leading no never approves');
	r = await t.voice.hear(v, 'Approve.', { audio: true, held: true }); assert.equal(t.answered.length, 0, 'held back as possible echo: never an answer');
	r = await t.say(ID.cur, 'Approve.'); assert.equal(r.said, 'Approved.'); assert.equal(t.answered[0][2].decision, 'allow');
	v.live.pending.clear(); v.live.pending.set('rq2', {}); v.events.push({ t: 'permission', reqId: 'rq2', tool: 'Bash', input: {}, danger: { reason: 'rm' } });
	v.cardsRead = new Map([['rq2', Date.now()]]);
	r = await t.say(ID.cur, 'approve'); assert.match(r.said, /in the app/); assert.equal(t.answered.length, 1);
	v.live.pending.clear(); v.live.pending.set('rq3', {}); v.events.push({ t: 'question', reqId: 'rq3', questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] });
	r = await t.say(ID.cur, 'option two'); assert.match(r.said, /^Which colour\?/, 'read first');
	r = await t.say(ID.cur, 'option two'); assert.equal(r.said, 'Answered: Blue.'); assert.deepEqual(t.answered.at(-1)[2].answers, { 'Which colour?': 'Blue' });
	v.live.pending.clear(); t.asks.a1 = { state: 'open', at: 1, questions: [{ question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'Later' }] }] };
	r = await t.say(ID.cur, 'option 2'); r = await t.say(ID.cur, 'option 2'); assert.deepEqual(t.asyncAnswered[0], ['a1', { answers: { 'Ship it?': 'Later' }, notes: {}, note: '' }]);
});

test('sidebar sections by voice: "move this chat to the ideas section" asks, "move it" files it, "undo" puts it back; out of it the same way', async () => {
	const t = setup(), data = { sessions: {}, sections: { v: 1, list: [{ id: 'sec00001', name: 'Ideas' }, { id: 'sec00002', name: 'Errands' }] } };
	const store = { data, session: (id) => data.sessions[id], upsertSession: (id, p) => Object.assign((data.sessions[id] ||= {}), p), saveSoon() {} };
	t.voice.store = store;
	let r = await t.say(ID.cur, 'Move this chat to the ideas section.'); assert.equal(r.said, 'Move this chat to the Ideas section? Say move it, or no.');
	assert.equal(data.sessions[ID.cur]?.section, undefined, 'nothing before the word');
	r = await t.say(ID.cur, 'move it'); assert.equal(r.said, 'Moved to Ideas.'); assert.equal(data.sessions[ID.cur].section, 'sec00001');
	r = await t.say(ID.cur, 'put it in my errans section'); assert.equal(r.said, 'Move this chat to the Errands section? Say move it, or no.', 'a near miss by speech still finds it');
	r = await t.say(ID.cur, 'no'); assert.equal(data.sessions[ID.cur].section, 'sec00001');
	r = await t.say(ID.cur, 'move this chat to the garden section'); assert.equal(r.said, 'There is no section called garden. Your sections are Ideas and Errands.');
	r = await t.say(ID.cur, 'take this chat out of its section'); assert.equal(r.said, 'Take this chat out of Ideas? Say remove it, or no.');
	r = await t.say(ID.cur, 'remove it'); assert.equal(r.said, 'Out of Ideas.'); assert.equal(data.sessions[ID.cur].section, undefined);
	r = await t.say(ID.cur, 'move to ideas'); assert.notEqual(r.command, 'section', 'without the word "section" it is still a switch');
});
