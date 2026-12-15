// System prompt segments (lib/prompts.mjs; Ben, 2026-11-19): built-ins equal the old constants, edits/resets/new segments/kind
// lists, a chat's own prompt (add / replace), hand edits of prompts.json, and ChatManager.promptStale. No server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompts, kindOf, PHONE_NOTE, VOICE_NOTE } from '../lib/prompts.mjs';
import { CONCIERGE_NOTE } from '../lib/concierge.mjs';
import { ChatManager } from '../lib/chat.mjs';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'prompts-'));

test('built-ins: the same text each kind of chat was given before segments', () => {
	const p = new Prompts(tmp());
	assert.equal(p.compose('chat'), PHONE_NOTE);
	assert.equal(p.compose('convo'), VOICE_NOTE);
	assert.equal(p.compose('concierge'), `${PHONE_NOTE}\n\n${CONCIERGE_NOTE}`, 'the concierge does not assume voice');
	assert.equal(p.compose('concierge', { convo: true }), `${VOICE_NOTE}\n\n${CONCIERGE_NOTE}`, 'in conversation mode it gets the Conversation text');
	assert.equal(p.compose('concierge', { convo: true }, { convo: false }), `${PHONE_NOTE}\n\n${CONCIERGE_NOTE}`, 'a running chat keeps the state it started in');
	assert.equal(p.note('convoOn'), `<system-reminder>Conversation mode was just switched ON for this chat: ${VOICE_NOTE}</system-reminder>`);
	assert.match(p.note('convoOff'), /^<system-reminder>Conversation mode was just switched OFF for this chat: the user is reading/);
	assert.equal(kindOf({}), 'chat'); assert.equal(kindOf({ convo: true }), 'convo'); assert.equal(kindOf({ voice: true }), 'chat'); assert.equal(kindOf({ concierge: true, convo: true }), 'concierge');
});

test('editing a shared segment changes every kind that uses it; reset brings the built-in back and stores nothing', () => {
	const d = tmp(), p = new Prompts(d);
	p.putSegment({ id: 'convo', text: 'Speak briefly.' });
	assert.equal(p.compose('convo'), 'Speak briefly.');
	assert.equal(p.compose('concierge', { convo: true }), `Speak briefly.\n\n${CONCIERGE_NOTE}`);
	const v = p.view().segments.find((s) => s.id === 'convo'); assert.equal(v.edited, true); assert.equal(v.builtinText, VOICE_NOTE);
	assert.equal(new Prompts(d).compose('convo'), 'Speak briefly.', 'saved to disk');
	p.putSegment({ id: 'convo', reset: true });
	assert.equal(p.compose('convo'), VOICE_NOTE);
	assert.deepEqual(JSON.parse(readFileSync(path.join(d, 'prompts.json'), 'utf8')).segments, {});
	assert.throws(() => p.putSegment({ id: 'convo', remove: true }), /cannot be removed/);
	assert.throws(() => p.putSegment({ id: 'nope', text: 'x' }), /No such segment/);
	rmSync(d, { recursive: true, force: true });
});

test('a new segment, kind lists in order, delete takes it out everywhere', () => {
	const d = tmp(), p = new Prompts(d);
	const { id } = p.putSegment({ name: '  Ben  likes ', text: ' Call him Ben. ' });
	assert.match(id, /^s-[0-9a-f]{8}$/);
	assert.equal(p.segment(id).name, 'Ben likes'); assert.equal(p.segment(id).text, 'Call him Ben.');
	p.putKind({ kind: 'concierge', segments: [id, 'concierge'] });
	p.putKind({ kind: 'chat', segments: ['phone', id] });
	assert.equal(p.compose('concierge'), `${PHONE_NOTE}\n\nCall him Ben.\n\n${CONCIERGE_NOTE}`, 'base kind first, a segment in both only once');
	assert.equal(p.compose('chat'), `${PHONE_NOTE}\n\nCall him Ben.`);
	assert.throws(() => p.putKind({ kind: 'chat', segments: ['ghost'] }), /No such segment/);
	assert.throws(() => p.putKind({ kind: 'bogus', segments: [] }), /kind/);
	p.putSegment({ id, remove: true });
	assert.equal(p.compose('chat'), PHONE_NOTE); assert.deepEqual(p.kindSegments('concierge'), ['concierge']);
	p.putKind({ kind: 'concierge', reset: true }); assert.deepEqual(p.kindSegments('concierge'), ['concierge']);
	p.putKind({ kind: 'convo', segments: [] }); assert.equal(p.compose('convo'), '', 'a kind with no segments adds nothing');
	p.putKind({ kind: 'chat', segments: ['phone'] });
	assert.equal(JSON.parse(readFileSync(path.join(d, 'prompts.json'), 'utf8')).kinds.chat, undefined, 'the default list is not stored');
	assert.throws(() => p.putSegment({ name: '', text: 'x' }), /name/);
	assert.throws(() => p.putSegment({ name: 'big', text: 'x'.repeat(40_001) }), /Too long/);
	rmSync(d, { recursive: true, force: true });
});

test('a chat\'s own prompt goes after the shared segments, never in place of them', () => {
	const p = new Prompts(tmp());
	assert.equal(p.compose('chat', { systemPrompt: '  Answer in French. ' }), `${PHONE_NOTE}\n\nAnswer in French.`);
	assert.equal(p.compose('concierge', { convo: true, systemPrompt: 'Be brief.', systemPromptMode: 'replace' }), `${VOICE_NOTE}\n\n${CONCIERGE_NOTE}\n\nBe brief.`, 'an old replace flag is ignored');
	assert.equal(p.compose('convo', { systemPrompt: '   ' }), VOICE_NOTE);
});

test('a hand edit of prompts.json is read; while it is broken the last good copy stands and nothing saves over it', () => {
	const d = tmp(), p = new Prompts(d), f = path.join(d, 'prompts.json');
	assert.equal(p.compose('chat'), PHONE_NOTE);
	writeFileSync(f, JSON.stringify({ segments: { phone: { name: 'Phone page', text: 'by hand' } } })); utimesSync(f, new Date(), new Date(Date.now() + 5000));
	assert.equal(p.compose('chat'), 'by hand');
	writeFileSync(f, '{nope'); utimesSync(f, new Date(), new Date(Date.now() + 10000));
	assert.equal(p.compose('chat'), 'by hand');
	assert.throws(() => p.putSegment({ id: 'convo', text: 'x' }), /cannot be read/);
	assert.equal(readFileSync(f, 'utf8'), '{nope', 'his half-done edit is left alone');
	writeFileSync(f, '{}'); utimesSync(f, new Date(), new Date(Date.now() + 15000));
	assert.equal(p.compose('chat'), PHONE_NOTE);
	rmSync(d, { recursive: true, force: true });
});

test('Object.prototype names are not segments or kinds', () => {
	const p = new Prompts(tmp());
	assert.throws(() => p.putSegment({ id: 'constructor', name: 'x', text: 'y' }), /No such segment/);
	assert.throws(() => p.putKind({ kind: 'constructor', segments: [] }), (e) => e.status === 400);
	assert.throws(() => p.putKind({ kind: 'chat', segments: ['toString'] }), /No such segment/);
	assert.equal(p.segment('__proto__'), null);
	assert.equal(p.compose('hasOwnProperty'), '');
});

test('promptStale: an idle process on an old prompt is replaced at the next message, a busy one is not', () => {
	const d = tmp(), meta = {};
	const store = { data: { sessions: {}, unpinnedAt: 1 }, session: () => meta, upsertSession() {}, saveSoon() {} };
	const mgr = new ChatManager({ store, dataDir: d });
	const v = { id: 'aaaaaaaa-1111-4222-8333-444444444444', queued: [], live: { working: false, pending: new Map(), bgTasks: [], promptKind: 'chat', promptText: mgr.prompts.compose('chat', meta) } };
	assert.equal(mgr.promptStale(v), false);
	meta.convo = true; assert.equal(mgr.promptStale(v), false, 'switching conversation mode alone goes by the on/off note');
	meta.systemPrompt = 'Be terse.'; assert.equal(mgr.promptStale(v), true, 'its own prompt changed');
	v.live.working = true; assert.equal(mgr.promptStale(v), false, 'never mid-turn');
	v.live.working = false; v.live.promptText = mgr.prompts.compose('chat', meta); assert.equal(mgr.promptStale(v), false);
	mgr.prompts.putSegment({ id: 'phone', text: 'new phone text' }); assert.equal(mgr.promptStale(v), true, 'a segment it uses changed');
	v.live.bgTasks = [{}]; assert.equal(mgr.promptStale(v), false, 'background work keeps it running');
	v.live.bgTasks = []; v.live.tasks = new Map([['wf', { background: true, type: 'local_workflow' }]]); assert.equal(mgr.promptStale(v), false, 'a workflow known only from task events keeps it running (deep busy)');
	v.live.tasks.clear(); assert.equal(mgr.promptStale(v), true, 'idle again: stale');
	rmSync(d, { recursive: true, force: true });
});

test('a prompts.json from before the merge: an edited Voice is the Conversation text, convo-on maps to it (2026-11-19)', () => {
	const d = tmp();
	writeFileSync(path.join(d, 'prompts.json'), JSON.stringify({ segments: { voice: { name: 'Voice', text: 'My voice rules.' }, 'convo-on': { name: 'On', text: 'old on' } }, kinds: { concierge: ['voice', 'concierge'], convoOn: ['convo-on'], convo: ['voice', 'convo-on'] } }));
	const p = new Prompts(d);
	assert.equal(p.compose('convo'), 'My voice rules.');
	assert.equal(p.compose('concierge', { convo: true }), `My voice rules.\n\n${CONCIERGE_NOTE}`, 'an old concierge list [voice, concierge] does not get the text twice');
	assert.equal(p.note('convoOn'), '<system-reminder>Conversation mode was just switched ON for this chat: My voice rules.</system-reminder>');
	assert.ok(!p.view().segments.some((s) => s.id === 'voice' || s.id === 'convo-on'));
	rmSync(d, { recursive: true, force: true });
});

test('switched on follows the Conversation list; switched off sits inside the Conversation tab (2026-11-19)', () => {
	const p = new Prompts(tmp());
	assert.ok(!p.view().kinds.some((k) => k.id === 'convoOn'), 'no tab of its own');
	assert.equal(p.view().kinds.find((k) => k.id === 'convoOff').within, 'convo');
	assert.throws(() => p.putKind({ kind: 'convoOn', segments: [] }), /Conversation chats list/);
	p.putSegment({ id: 'convo', text: 'Talk short.' });
	assert.equal(p.note('convoOn'), '<system-reminder>Conversation mode was just switched ON for this chat: Talk short.</system-reminder>');
	const id = p.putSegment({ name: 'Extra', text: 'And slow.' }).id; p.putKind({ kind: 'convo', segments: ['convo', id] });
	assert.equal(p.note('convoOn'), '<system-reminder>Conversation mode was just switched ON for this chat: Talk short.\n\nAnd slow.</system-reminder>');
});
