// The hidden "spoken or typed, conversation mode on or off" note on every message Ben sends himself (Ben, 2026-12-10: "make sure
// that each agent is aware of when the prompt came in by convo mode and whether or not conversation mode is on/off").
// A stand-in view and process (no server, no Claude): what deliver() hands the process, what message() keeps, and that the note
// never shows in a reloaded transcript or the chat list's first prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager, normalize } from '../lib/chat.mjs';
import { msgModeNote, PHONE_NOTE, VOICE_NOTE } from '../lib/prompts.mjs';
import { stripReminders } from '../lib/reminders.mjs';

function setup({ convo = false } = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'msgmode-'));
	const meta = { convo };
	const store = { data: { sessions: {}, unpinnedAt: 1 }, session: () => meta, upsertSession(_id, p) { Object.assign(meta, p); }, saveSoon() {} };
	const mgr = new ChatManager({ store, dataDir: dir });
	const v = { id: 'bbbbbbbb-1111-4222-8333-444444444444', cwd: dir, account: 'personal', queued: [], starting: false, saveQueue() {}, pushStatus() {}, emit() {} };
	mgr.views.set(v.id, v); mgr.guard = () => {};
	const sent = [];
	mgr.ensureLive = async () => ({ working: false, spoke: true, send: (c) => sent.push(c) });
	mgr.payerStale = () => false; mgr.promptStale = () => false; mgr.spares = { recheck: async () => {} };
	return { mgr, v, meta, sent, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const texts = (content) => content.filter((b) => b.type === 'text').map((b) => b.text);

test('the note says spoken or typed and the mode at delivery, right after his words', async () => {
	const SPOKEN_ON = '<system-reminder>This message was spoken (speech recognition); conversation mode is ON.</system-reminder>';
	const TYPED_ON = '<system-reminder>This message was typed; conversation mode is ON.</system-reminder>';
	const TYPED_OFF = '<system-reminder>This message was typed; conversation mode is OFF.</system-reminder>';
	assert.equal(msgModeNote('spoken', true), SPOKEN_ON);
	const t = setup({ convo: true });
	await t.mgr.deliver(t.v, { text: 'hello', images: [], files: [], via: 'spoken' });
	await t.mgr.deliver(t.v, { text: 'typed now', images: [], files: [], via: 'typed' });
	t.meta.convo = false; // switched off between messages: the next note says so
	await t.mgr.deliver(t.v, { text: 'still typing', images: [], files: [], via: 'typed' });
	assert.deepEqual(texts(t.sent[0]).slice(0, 2), ['hello', SPOKEN_ON]);
	assert.deepEqual(texts(t.sent[1]).slice(0, 2), ['typed now', TYPED_ON]);
	assert.deepEqual(texts(t.sent[2]).slice(0, 2), ['still typing', TYPED_OFF]);
	t.done();
});

test('no note on build\'s own hidden messages or on messages without a via (other chats, the board, wake-ups, jobs)', async () => {
	const t = setup({ convo: true });
	await t.mgr.deliver(t.v, { text: '<system-reminder>build note</system-reminder>', images: [], files: [], hidden: true, via: 'typed' });
	await t.mgr.deliver(t.v, { text: '[Message from another chat] hi', images: [], files: [] });
	for (const c of t.sent) assert.ok(!texts(c).some((x) => /This message was (spoken|typed)/.test(x)), 'no mode note');
	t.done();
});

test('message() keeps a valid via for his own words only: dropped on system messages and unknown values', async () => {
	const t = setup();
	const items = []; t.mgr.start = async (_v, item) => { items.push(item); return { queued: false }; };
	t.mgr.saveUpload = () => ({}); t.v.prepChain = null;
	await t.mgr.message(t.v, { text: 'a', via: 'spoken' });
	await t.mgr.message(t.v, { text: 'b', via: 'typed' });
	await t.mgr.message(t.v, { text: 'c', via: 'spoken', system: true });
	await t.mgr.message(t.v, { text: 'd', via: 'shouted' });
	await t.mgr.message(t.v, { text: 'e' });
	assert.deepEqual(items.map((i) => i.via ?? null), ['spoken', 'typed', null, null, null]);
	t.done();
});

test('a reloaded transcript and the first-prompt reader show his words without the note', () => {
	const note = msgModeNote('spoken', true);
	const m = { type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'what time is it' }, { type: 'text', text: note }] } };
	const view = { id: null, mgr: { store: { session: () => ({}) }, cacheImage: () => '' } };
	const evs = [normalize(m, view, {})].flat().filter(Boolean);
	const u = evs.find((e) => e.t === 'user');
	assert.ok(u, 'a user event');
	assert.equal(u.text, 'what time is it');
	assert.equal(stripReminders(note), '', 'a block that is only the note shows nothing');
});

test('both notes tell the agent about the per-message note, briefly', () => {
	assert.match(PHONE_NOTE, /carries a note: typed or spoken, and whether conversation mode is on\. The newest note is current; ON means/);
	assert.match(VOICE_NOTE, /carries a note: spoken or typed, and whether conversation mode is on\. The newest note is current; OFF means/);
});
