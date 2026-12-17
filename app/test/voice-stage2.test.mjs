// Voice intents stage 2 (2026-12-08): screen actions, catch-up, quick thought, new chat with first words, "that chat" from context,
// the correction window and its chip, show_chat. Model stubbed (none) unless a test gives one; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Voice } from '../lib/voice.mjs';
import { contextFor } from '../lib/voice-context.mjs';

const ID = { cur: '11111111-1111-4111-8111-111111111111', jobs: '22222222-2222-4222-8222-222222222222', tax: '33333333-3333-4333-8333-333333333333', newc: '44444444-4444-4444-8444-444444444444' };
function setup() {
	const rows = [{ id: ID.cur, title: 'Current thing', project: 'Home' }, { id: ID.jobs, title: 'Kitchen remodel plan', project: 'Home' }, { id: ID.tax, title: 'Boxes 2026', project: 'Home' }];
	const sent = [], made = [], thoughts = [], emitted = [], spoke = [], events = [], chips = [];
	const mkView = (id) => ({ id, speakers: new Set(), saidLog: [], events: [], live: null, status: () => ({ title: rows.find((r) => r.id === id)?.title }), emit: (e) => emitted.push([id, e]) });
	const views = new Map(rows.map((r) => [r.id, mkView(r.id)]));
	const chat = {
		list: async () => rows, view: async (id) => views.get(id) || null, pingFeed() {}, pin() {}, archive: async () => {},
		message: async (v, x) => { sent.push([v.id, x.text]); return {}; },
		create: async ({ cwd }) => { made.push(cwd); const v = mkView(ID.newc); views.set(ID.newc, v); return v; },
		summarize: async (v) => ({ summary: `It finished the ${v.id === ID.jobs ? 'kitchen remodel' : 'other'} work. Next is the review.` })
	};
	const voice = new Voice({ chat, store: { session: () => ({}), upsertSession() {} }, file: path.join(mkdtempSync(path.join(tmpdir(), 'vs2-')), 'voice.json'), account: 'personal', projects: () => [{ name: 'Home', path: '/h' }, { name: 'birch-agent', path: '/m' }] });
	voice.interpret = async () => ({ cmd: null }); voice.nluLog = () => {}; voice.board = { add: async (x) => thoughts.push(x) };
	const sp = { epoch: 0, cut() {}, announce: (t, ev) => { spoke.push(t); if (ev) events.push(ev); }, read() {}, send: (e) => chips.push(e) };
	for (const v of views.values()) v.speakers.add(sp);
	const say = (id, t, opts = {}) => voice.hear(views.get(id), t, opts);
	return { voice, views, rows, sent, made, thoughts, emitted, spoke, events, chips, say };
}

test('prefixed and compound: "No, open a new chat and switch to it"; "new chat in birch about the camera" starts it with those words', async () => {
	const t = setup();
	let r = await t.say(ID.cur, 'No, open a new chat and switch to it.');
	assert.equal(r.command, 'open'); assert.equal(r.id, ID.newc); assert.deepEqual(t.made, ['/h']); assert.deepEqual(t.sent, [], 'nothing sent: "switch to it" is not its first message');
	await t.say(ID.cur, 'new chat in the back to school project'); assert.deepEqual(t.sent, [], 'no first words without about/saying');
	r = await t.say(ID.cur, 'New chat in birch about the camera calibration.');
	assert.deepEqual(t.made.at(-1), '/m'); assert.deepEqual(t.sent.at(-1), [ID.newc, 'the camera calibration']);
});

test('screen actions go to the page; a page that cannot carry them out is told so', async () => {
	const t = setup();
	let r = await t.say(ID.cur, 'show me the files', { caps: ['page'] });
	assert.equal(r.command, 'show'); assert.deepEqual(t.events.at(-1), { t: 'command', action: 'show', what: 'files' });
	r = await t.say(ID.cur, 'search my chats for ratgdo', { caps: ['page'] }); assert.equal(t.events.at(-1).q, 'ratgdo');
	r = await t.say(ID.cur, 'search the codebase for the timeout', { caps: ['page'] }); assert.equal(r.command, undefined, 'a search request for Claude');
	r = await t.say(ID.cur, 'mute the microphone'); assert.equal(t.events.at(-1).action, 'mute'); // no caps sent (iPhone app): all
	r = await t.say(ID.cur, 'show the board', { caps: [] });
	assert.equal(r.command, undefined, 'a client that cannot show it: the words go to Claude'); assert.deepEqual(t.sent.at(-1), [ID.cur, 'show the board']);
});

test('catch-up says "Checking" at once and the summary when it comes; quick thought goes to the board in his words', async () => {
	const t = setup();
	const r = await t.say(ID.cur, 'catch me up on the kitchen remodel chat');
	assert.equal(r.said, 'Checking Kitchen remodel plan.');
	await new Promise((ok) => setTimeout(ok, 10));
	assert.match(t.spoke.at(-1), /finished the kitchen remodel work/);
	await t.say(ID.cur, 'Quick thought: buy more PETG filament.');
	assert.equal(t.thoughts[0].text, 'buy more PETG filament.'); assert.equal(t.thoughts[0].source, 'voice');
});

test('"switch to that chat" opens the chat the last turn linked to', async () => {
	const t = setup(); const v = t.views.get(ID.cur);
	v.events.push({ t: 'user', text: 'start a chat about boxes' }, { t: 'assistant', blocks: [{ type: 'text', text: `Started it: [Boxes](#/s/${ID.tax}).` }] });
	const r = await t.say(ID.cur, 'switch to that chat');
	assert.equal(r.id, ID.tax);
	const c = contextFor(t.voice, v, t.rows, { screen: 'the chat; files pane open' });
	assert.match(c.lines, /just linked to, started or reported on \(newest first\): c3/); assert.match(c.lines, /On screen: the chat; files pane open/); assert.match(c.lines, /last reply ended/);
});

test('correction window: undo, that was for Claude, no I meant X; outside it the words go to Claude', async () => {
	const t = setup();
	let r = await t.say(ID.cur, 'next chat'); assert.equal(r.id, ID.jobs);
	assert.equal(t.chips.at(-1).action, 'chip'); assert.equal(t.chips.at(-1).undo, true); assert.equal(t.chips.at(-1).decision, r.decision);
	r = await t.say(ID.jobs, 'undo'); assert.equal(r.id, ID.cur); assert.match(r.said, /Going back to Current thing/);
	r = await t.say(ID.cur, 'next chat');
	r = await t.say(ID.jobs, 'that was for Claude');
	assert.equal(r.id, ID.cur); assert.deepEqual(t.sent.at(-1), [ID.cur, 'next chat']);
	r = await t.say(ID.cur, 'switch to kitchen remodel');
	r = await t.say(ID.jobs, 'No, I meant the boxes one'); assert.equal(r.id, ID.tax);
	assert.equal(t.voice.backTo.get(ID.tax), ID.cur, '"back" from the corrected chat returns to where he started');
	r = await t.say(ID.tax, 'I said use the other file'); assert.equal(r.command, undefined, '"I meant <not a chat>" goes to Claude'); assert.deepEqual(t.sent.at(-1), [ID.tax, 'I said use the other file']);
	r = await t.say(ID.cur, 'what is running'); r = await t.say(ID.cur, 'undo that'); assert.equal(r.command, undefined, 'undo after a command with nothing to undo: for Claude');
	r = await t.say(ID.cur, 'next chat'); r = await t.say(ID.tax, 'undo'); assert.equal(r.command, undefined, 'the window is per chat');
	r = await t.say(ID.jobs, 'next chat');
	t.voice.last.at -= 60_000;
	r = await t.say(ID.tax, 'undo'); assert.equal(r.command, undefined); assert.deepEqual(t.sent.at(-1), [ID.tax, 'undo']);
});

test('the chip\'s buttons: Send as message = "that was for Claude"; a stale decision is refused', async () => {
	const t = setup();
	const r = await t.say(ID.cur, 'next chat');
	assert.equal((await t.voice.correct(t.views.get(ID.cur), r.decision + 1, 'undo')).done, false);
	const c = await t.voice.correct(t.views.get(ID.cur), r.decision, 'for_claude'); // posted from the chat that was left, as the chip does
	assert.equal(c.done, true); assert.deepEqual(t.sent.at(-1), [ID.cur, 'next chat']); assert.equal(c.id, ID.cur, 'and the screen goes back there');
	const r2 = await t.say(ID.cur, 'next chat'), u = await t.voice.correct(t.views.get(ID.cur), r2.decision, 'undo');
	assert.equal(u.command, 'open'); assert.equal(u.id, ID.cur);
});

test('show_chat: a conversation follows like a spoken switch; a plain page gets a show event', async () => {
	const t = setup();
	let r = await t.voice.show(t.views.get(ID.cur), ID.jobs);
	assert.equal(r.via, 'conversation'); assert.equal(t.events.at(-1).action, 'open'); assert.equal(t.events.at(-1).id, ID.jobs);
	t.views.get(ID.tax).speakers.clear();
	r = await t.voice.show(t.views.get(ID.tax), ID.jobs);
	assert.equal(r.via, 'page'); assert.deepEqual(t.emitted.at(-1), [ID.tax, { t: 'show', id: ID.jobs, title: 'Kitchen remodel plan' }]);
});
