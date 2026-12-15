// A Quick thought's wrapper kept off the screen but sent to the model (Ben, 2026-12-13, task board: "can quick thought, prompt prefix be
// sent via hidden?"): public/js/injected.js quickThought / qtWrap, lib/concierge.mjs sendThought, lib/chat.mjs deliver and read-back,
// and every view that shows his words (sidebar preview, search index, share page, rewind). New messages and transcripts from before.
process.env.CHAT_SCOPE = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { quickThought, qtBody, qtRecord, qtWrap, hintLabel, noteFields, injected } from '../public/js/injected.js';
import { qtRemember, qtTag, userPreview } from '../lib/injected-tag.mjs';
import { thoughtNote, thoughtLead, sendThought } from '../lib/concierge.mjs';
import { guessText } from '../lib/board-route.mjs';
import { tailPreview } from '../lib/transcripts.mjs';
import { lineText } from '../lib/search.mjs';
import { chunksOf } from '../lib/semantic.mjs';
import { publicEvent } from '../lib/share.mjs';
import { ChatManager } from '../lib/chat.mjs';
import { fakeQuery } from './fake-query.mjs';

const ID = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const CONT = guessText({ kind: 'continue', chat: { id: ID(7), title: 'UPS sizing' } });
const NEW = guessText({ kind: 'new', project: 'build-harness', blocked: { id: ID(8), title: 'Quick Thought Search Box', why: 'it is busy with other work' } });
const ROUTER = '(The router sent this to you rather than to a chat: a question, not work for a chat)';
// exactly what transcripts before 2026-12-13 hold (thoughtNote's words then; the user's name is whatever USER_NAME was)
const LEGACY = {
	plain: '[Quick thought from Ben, typed in the Quick thought sheet]\nupdate homeassistant',
	profile: '[Quick thought from Ben, typed in the Quick thought sheet, profile work]\nline one\nline two',
	cont: `[Quick thought from Ben, typed in the Quick thought sheet]\ncan quick thought, prompt prefix be sent via hidden?\n${CONT}`,
	newchat: `[Quick thought from Ben, typed in the Quick thought sheet, profile personal]\nmake the sidebar calmer\n${NEW}`,
	router: `[Quick thought from Ben, sent through the task board]\nwhat is the UPS runtime?\n${ROUTER}`,
	other: '[Quick thought from the user, typed in the Quick thought sheet]\n(attached)',
};

test('the model text is word for word what it was', () => {
	// thoughtNote is the old one-string form; qtWrap(record, words) must rebuild it exactly, so the Concierge and the .jsonl see no change
	for (const [acc, note, via] of [[null, '', undefined], ['work', CONT, undefined], ['personal', NEW, undefined], [null, ROUTER, 'sent through the task board']]) {
		const words = 'fix the\nthing';
		const old = `[Quick thought from ${process.env.USER_NAME || 'Ben'}, ${via || 'typed in the Quick thought sheet'}${acc ? `, profile ${acc}` : ''}]\n${words}${note ? `\n${note}` : ''}`;
		assert.equal(thoughtNote(words, acc, note, via), old);
		assert.equal(qtWrap(qtRecord({ lead: thoughtLead(acc, via), note }), words), old);
	}
});

test('older transcripts: every form of the wrapper is read as his words and its fields', () => {
	assert.deepEqual(quickThought(LEGACY.plain), { text: 'update homeassistant', qt: { lead: '[Quick thought from Ben, typed in the Quick thought sheet]', via: 'typed in the Quick thought sheet' } });
	const p = quickThought(LEGACY.profile); assert.equal(p.text, 'line one\nline two'); assert.equal(p.qt.profile, 'work'); assert.equal(p.qt.via, 'typed in the Quick thought sheet');
	const c = quickThought(LEGACY.cont); assert.equal(c.text, 'can quick thought, prompt prefix be sent via hidden?');
	assert.deepEqual(c.qt.guess, { kind: 'continue', chat: { id: ID(7), title: 'UPS sizing' } }); assert.equal(c.qt.note, CONT);
	assert.equal(hintLabel(c.qt), 'Suggested: UPS sizing');
	const n = quickThought(LEGACY.newchat); assert.equal(n.text, 'make the sidebar calmer');
	assert.deepEqual(n.qt.guess, { kind: 'new', project: 'build-harness', ruledOut: [{ id: ID(8), title: 'Quick Thought Search Box', why: 'it is busy with other work' }] });
	assert.equal(hintLabel(n.qt), 'Suggested: a new chat in build-harness');
	const r = quickThought(LEGACY.router); assert.equal(r.text, 'what is the UPS runtime?'); assert.equal(r.qt.router, 'a question, not work for a chat'); assert.equal(r.qt.via, 'sent through the task board');
	assert.equal(hintLabel(r.qt), 'Routed to the Concierge');
	assert.equal(quickThought(LEGACY.other).text, '(attached)');
	assert.deepEqual(noteFields('(The box guessed: a new chat in Home)'), { guess: { kind: 'new', project: 'Home', ruledOut: [] } });
	assert.equal(hintLabel(quickThought(LEGACY.plain).qt), '');
	// a Quick thought is still his: never one of build's own kinds
	for (const t of Object.values(LEGACY)) assert.equal(injected(t), null);
});

test('his own words that only mention a lead are left alone', () => {
	for (const t of ['why do we cap the gpu?', 'see "[Quick thought from Ben, typed in the Quick thought sheet]" in the log', '[Quick thought from Ben] no via', '[Quick thought from Ben, typed in the Quick thought sheet]', '']) {
		assert.equal(quickThought(t), null, t); assert.equal(qtBody(t), t);
	}
	// a hint-looking line in the middle of his text stays
	const mid = `[Quick thought from Ben, typed in the Quick thought sheet]\nfirst\n${CONT}\nlast line`;
	assert.equal(quickThought(mid).text, `first\n${CONT}\nlast line`);
});

test('the session record strips the exact lead and hint it was sent with, even if the wording changes later', () => {
	const rec = { lead: '[A quick one from Ben, typed]', via: 'typed', note: '(The box guessed: continue in “X” abc)' };
	const map = qtRemember({}, 'u1', rec);
	assert.deepEqual(qtTag(map, 'u1', `${rec.lead}\nhello\n${rec.note}`), { text: 'hello', qt: { lead: rec.lead, via: 'typed', note: rec.note, guess: { kind: 'continue', chat: { id: 'abc', title: 'X' } } } });
	assert.equal(qtTag(map, 'u2', 'plain words'), null); // not recorded and no lead: his own message
	assert.equal(qtTag({}, 'u3', LEGACY.plain).text, 'update homeassistant'); // not recorded: the text's lead
	let m = {}; for (let i = 0; i < 60; i++) m = qtRemember(m, 'k' + i, rec);
	assert.equal(Object.keys(m).length, 40); assert.ok(!m.k0 && m.k59);
});

test('sidebar preview, search index, meaning index and share page show his words only', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'qt-'));
	try {
		const file = path.join(dir, 't.jsonl');
		const user = (text) => JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text }] } });
		writeFileSync(file, user(LEGACY.newchat) + '\n');
		assert.equal(tailPreview(file), 'You: make the sidebar calmer');
		for (const t of Object.values(LEGACY)) {
			const s = lineText(user(t));
			assert.doesNotMatch(s, /Quick thought from|The box guessed|The router sent/, s);
			assert.equal(s, quickThought(t).text);
		}
		// search still finds his words (no regression for a plain message either)
		assert.match(lineText(user(LEGACY.cont)), /prompt prefix/);
		assert.equal(lineText(user('a plain message about the gpu cap')), 'a plain message about the gpu cap');
		const long = `[Quick thought from Ben, typed in the Quick thought sheet]\n${'the semantic index should only see these words '.repeat(3)}\n${CONT}`;
		assert.deepEqual(chunksOf(user(long)).map((c) => c.text), ['the semantic index should only see these words '.repeat(3).trim()]);
		// the live event (server sends his words + qt) and an old event read by its text: both clean on the public page, no guess
		const pubNew = publicEvent({ t: 'user', text: 'make the sidebar calmer', qt: quickThought(LEGACY.newchat).qt });
		const pubOld = publicEvent({ t: 'user', text: LEGACY.newchat });
		for (const p of [pubNew, pubOld]) { assert.equal(p.text, 'make the sidebar calmer'); assert.equal(p.quick, true); assert.equal(p.qt, undefined); assert.doesNotMatch(JSON.stringify(p), new RegExp(ID(8))); }
		assert.equal(publicEvent({ t: 'user', text: 'hello' }).quick, undefined);
		assert.equal(userPreview({ t: 'user', text: 'make the sidebar calmer', qt: {} }), 'You: make the sidebar calmer');
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'qt-chat-'));
	const sessions = {};
	const store = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id] || null, upsertSession(id, p) { sessions[id] = { ...(sessions[id] || {}), ...p }; }, saveSoon() {}, flush() {} };
	const fake = fakeQuery();
	const mgr = new ChatManager({ store, dataDir: dir, query: fake.query, startup: fake.startup });
	mgr.pingFeed ||= () => {};
	return { dir, store, fake, mgr, done: () => { for (const v of mgr.views.values()) { if (v.live) { v.live.ended = true; v.live.wake?.(); } } fake.last?.end(); rmSync(dir, { recursive: true, force: true }); } };
}

test('sendThought: the Concierge gets the wrapper, the chat shows his words and the marks', async () => {
	const t = await setup();
	try {
		const r = await sendThought(t.mgr, { cwd: t.dir, text: 'can quick thought, prompt prefix be sent via hidden?', account: 'personal', note: CONT });
		const v = t.mgr.views.get(r.session), events = []; v.taps.add((e) => events.push(e));
		await tick(60);
		const sent = t.fake.last.sent.at(-1), blocks = sent.message.content;
		const texts = (Array.isArray(blocks) ? blocks : [{ type: 'text', text: blocks }]).filter((b) => b.type === 'text').map((b) => b.text);
		// what Claude reads (and the .jsonl keeps): the old words exactly
		assert.ok(texts.includes(thoughtNote('can quick thought, prompt prefix be sent via hidden?', 'personal', CONT)), JSON.stringify(texts));
		// what every view gets: his words, the record beside them
		const u = v.events.find((e) => e.t === 'user');
		assert.equal(u.text, 'can quick thought, prompt prefix be sent via hidden?');
		assert.equal(u.qt.profile, 'personal'); assert.equal(u.qt.guess.chat.id, ID(7)); assert.equal(u.qt.lead, thoughtLead('personal'));
		assert.equal(u.command, undefined);
		// remembered by uuid for a reload
		assert.equal(t.store.session(r.session).qts[u.uuid].note, CONT);
		// a slash at the start of his words is not a command any more (it used to sit behind the lead)
		const s2 = await sendThought(t.mgr, { cwd: t.dir, text: '/clear the stale worktrees' });
		assert.equal(s2.to, 'concierge');
	} finally { t.done(); }
});

test('a queued Quick thought keeps its record across a save and shows his words in the queue', async () => {
	const t = await setup();
	try {
		const v = await t.mgr.create({ cwd: t.dir });
		const live = await t.mgr.wake(v); live.send('busy', 'u0'); // a turn is running: `after` waits in the queue
		const qt = qtRecord({ lead: thoughtLead(null), note: NEW });
		await t.mgr.message(v, { text: 'make the sidebar calmer', qt, when: 'after' });
		assert.equal(v.queued.at(-1).text, 'make the sidebar calmer');
		const saved = t.store.session(v.id).queued.at(-1);
		assert.equal(saved.text, 'make the sidebar calmer'); assert.equal(saved.qt.note, NEW);
	} finally { t.done(); }
});

test('a reload from the .jsonl: his words and the marks, from the record or the text; the mode note stays hidden', async () => {
	const { normalize } = await import('../lib/chat.mjs');
	const meta = { qts: { u2: { lead: thoughtLead('work'), via: 'typed in the Quick thought sheet', profile: 'work', note: CONT } } };
	const view = (m = {}) => ({ id: 'aaaaaaaa-1111-4222-8333-444444444444', replayCards: new Map(), live: null, mgr: { dataDir: '/tmp/none', store: { session: () => m }, secretsOf: () => ({}), cacheImage: () => '/cache/x.png' } });
	const usr = (text) => ({ type: 'user', uuid: 'u2', message: { role: 'user', content: [{ type: 'text', text }, { type: 'text', text: '<system-reminder>This message was typed; conversation mode is OFF.</system-reminder>' }] } });
	const [a] = normalize(usr(thoughtNote('hello there', 'work', CONT)), view(meta), { live: false });
	assert.equal(a.t, 'user'); assert.equal(a.text, 'hello there'); assert.equal(a.qt.guess.chat.title, 'UPS sizing'); assert.equal(a.qt.profile, 'work');
	const [b] = normalize(usr(LEGACY.newchat), view(), { live: false }); // before 2026-12-13: no record
	assert.equal(b.text, 'make the sidebar calmer'); assert.equal(b.qt.guess.ruledOut[0].title, 'Quick Thought Search Box');
	const [c] = normalize(usr('just me'), view(), { live: false });
	assert.equal(c.text, 'just me'); assert.equal(c.qt, undefined);
});

test('a one-line title (the SDK\'s first prompt) drops the lead and the hint, even one cut short', async () => {
	const { qtFlat } = await import('../public/js/injected.js');
	assert.equal(qtFlat('[Quick thought from Ben, typed in the Quick thought sheet, profile personal] can it be hidden? (The box guessed: a new chat in build-harness; “Quick Thought Search B…'), 'can it be hidden?');
	assert.equal(qtFlat('[Quick thought from Ben, typed in the Quick thought sheet] fix it (The box gu…'), 'fix it');
	assert.equal(qtFlat('[Quick thought from Ben, typed in the Quick thought sheet] read (The Hobbit) now'), 'read (The Hobbit) now');
	assert.equal(qtFlat('a plain title (The box guessed: x)'), 'a plain title (The box guessed: x)'); // no lead: his own
	assert.equal(qtFlat(undefined), undefined);
});
