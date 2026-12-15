// The page protocol (lib/protocol.mjs) against the code: View.status() keys, the event types the server emits, the feed's frames,
// and what the page handles. A new status key, event type or feed frame that is not listed in lib/protocol.mjs fails here; so does
// a type only one side knows (unless it is in the explicit allow-lists below, with the reason).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { View } from '../lib/chat.mjs';
import { STATUS_KEYS, EVENT_TYPES, FEED_TYPES, OTHER_STREAM_TYPES } from '../lib/protocol.mjs';

const APP = path.join(import.meta.dirname, '..');
const read = (...p) => readFileSync(path.join(APP, ...p), 'utf8');
const dir = (d, ext = '.mjs') => readdirSync(path.join(APP, d)).filter((f) => f.endsWith(ext)).map((f) => path.join(d, f));
const firsts = (src, re) => [...src.matchAll(re)].map((m) => m[1]);
const set = (a) => [...new Set(a)].sort();

// types the server sends that the page does not handle, and the reverse: none today. A new one-sided type must be added here
// on purpose, with its reason.
// chat: sub_think is not rendered (renderEv ignores it): only js/chat-sounds.js reads it, through buildTaps.live
const SERVER_ONLY = { chat: ['sub_think'], feed: [] };
const PAGE_ONLY = { chat: [], feed: [] };

function mkView(meta = {}, live = null) {
	const mgr = { store: { session: () => meta }, openAsks: () => 0, openAskIds: () => [], openSecrets: () => 0, mics: { list: () => [] }, follows: { list: () => [] }, spares: { kindOf: () => 'oauth' } };
	const v = new View(mgr, 's1', '/tmp');
	v.live = live;
	return v;
}

test('status(): an asleep chat sends exactly the listed keys', () => {
	const st = mkView().status();
	assert.deepEqual(Object.keys(st).sort(), Object.keys(STATUS_KEYS).sort());
	// the page does arithmetic on the counts (app.js: st.asks - st.secrets), so their JS type is part of the contract
	assert.equal(typeof st.asks, 'number'); assert.equal(typeof st.secrets, 'number'); assert.ok(Array.isArray(st.askIds) && Array.isArray(st.promptKinds));
});

test('status(): a chat with a running process sends exactly the listed keys', () => {
	const live = { state: () => 'running', bgTasks: [{ id: 't1' }], taskOutputs: new Map([['t1', 1]]), taskList: () => [], pending: new Map([['r1', {}], ['r2', { kind: 'permission', danger: true }], ['r3', { kind: 'plan' }], ['r4', { kind: 'question' }]]), model: 'm', mode: 'default', turnStart: 5, activity: { kind: 'requesting' }, payer: null };
	const st = mkView({ convo: true, effort: 'high' }, live).status();
	assert.deepEqual(Object.keys(st).sort(), Object.keys(STATUS_KEYS).sort());
	assert.equal(st.state, 'running'); assert.deepEqual(st.pending, ['r1', 'r2', 'r3', 'r4']); assert.deepEqual(st.approvals, [{ id: 'r2', kind: 'permission', danger: true }, { id: 'r3', kind: 'plan', danger: false }]); assert.equal(st.bgTasks[0].hasOutput, true); assert.equal(st.effort, 'high');
});

test('every emit({ t: ... }) and log push in the server code is a listed event type', () => {
	// every lib and route file: send({ / emit(s, { / postMessage are not matched, so the other streams' writers add nothing here
	const files = [...dir('lib'), 'server.mjs', ...dir('routes')];
	const T = `\\{ *(?:\\.\\.\\.[\\w.]+, *)?t: *['"]([\\w-]+)['"]`;
	const found = [];
	for (const f of files) {
		const src = read(f);
		found.push(...firsts(src, new RegExp(`\\b(?:\\w+\\.)*emit\\(${T}`, 'g')), ...firsts(src, new RegExp(`\\bout\\.push\\(${T}`, 'g')),
			...firsts(src, new RegExp(`\\blog\\(${T}`, 'g')), ...firsts(src, new RegExp(`=> \\(${T}`, 'g')), ...firsts(src, new RegExp(`\\bevents\\.(?:unshift|push)\\(${T}`, 'g')));
	}
	assert.ok(found.length > 60, `the scan found only ${found.length} emits: the patterns no longer match the code`);
	const unknown = set(found).filter((t) => !EVENT_TYPES[t]);
	assert.deepEqual(unknown, [], 'event types emitted but missing from EVENT_TYPES in lib/protocol.mjs');
	// and the list holds nothing nobody emits (stream frames are written by the route, not emit)
	const stream = new Set(Object.entries(EVENT_TYPES).filter(([, e]) => e.via === 'stream').map(([t]) => t));
	const dead = Object.keys(EVENT_TYPES).filter((t) => !stream.has(t) && !found.includes(t) && t !== 'status');
	assert.deepEqual(dead, [], 'listed in EVENT_TYPES but never emitted');
});

// every file that could write to a stream: all of lib/, routes/ and server.mjs
const SERVER_FILES = () => [...dir('lib'), ...dir('routes'), 'server.mjs'];

test('every feed frame and stream frame in the server code is listed, and the other streams list what they send', () => {
	const found = [];
	for (const f of SERVER_FILES()) {
		const src = read(f);
		// SSE frames written as `data: ...` strings or JSON.stringify({ t: ... }) (the feed, the chat stream's own frames, the terminal)
		for (const line of src.split('\n')) if (/data: /.test(line) || /JSON\.stringify\(\{ *t:/.test(line)) found.push(...firsts(line, /\{\\?"t\\?":\\?"([\w-]+)/g), ...firsts(line, /JSON\.stringify\(\{ *t: '([\w-]+)'/g));
		// the feed's own sinks: feed.send({ t: ... }) (lib/feed.mjs after roadmap stage 2) and the prefs route's `ev = { t: 'prefs' ... }`
		found.push(...firsts(src, /\bfeed\.(?:send|write|push)\(\{ *t: *'([\w-]+)'/g), ...firsts(src, /\bev = \{ *t: *'([\w-]+)'/g));
		if (/class Feed\b/.test(src)) found.push(...firsts(src, /\bthis\.send\(\{ *t: *'([\w-]+)'/g));
	}
	const streamFrames = Object.entries(EVENT_TYPES).filter(([, e]) => e.via === 'stream').map(([t]) => t);
	const known = new Set([...Object.keys(FEED_TYPES), ...streamFrames, ...Object.values(OTHER_STREAM_TYPES).flatMap((o) => Object.keys(o))]);
	assert.deepEqual(set(found).filter((t) => !known.has(t)), [], 'frames written but not listed in FEED_TYPES / EVENT_TYPES (via stream) / OTHER_STREAM_TYPES');
	for (const t of Object.keys(FEED_TYPES)) assert.ok(found.includes(t), `FEED_TYPES lists ${t} but no code writes it`);
	for (const t of streamFrames) assert.ok(found.includes(t), `EVENT_TYPES lists the stream frame ${t} but no code writes it`);
	// the other streams
	const pick = (f, re) => set(firsts(read(f), re));
	const listed = (k) => Object.keys(OTHER_STREAM_TYPES[k]);
	const meet = [...pick('lib/meeting.mjs', /\bemit\([\w.()]+, \{ *t: '([\w-]+)'/g), ...pick('lib/meeting.mjs', /\bf\(\{ *t: '([\w-]+)'/g), ...pick('lib/meeting-watch.mjs', /\bemit\([^,]+, \{ *t: '([\w-]+)'/g), 'mics'];
	assert.deepEqual(set(meet).filter((t) => !listed('meeting').includes(t)), [], 'meeting types missing from OTHER_STREAM_TYPES');
	assert.deepEqual(pick('lib/voice.mjs', /\bsend\(\{ *t: '([\w-]+)'/g).filter((t) => !listed('voice').includes(t)), [], 'voice types missing from OTHER_STREAM_TYPES');
	assert.deepEqual(set([...firsts(read('routes/term.mjs'), /\{\\?"t\\?":\\?"([\w-]+)/g), ...firsts(read('routes/term.mjs'), /\{ t: '([\w-]+)'/g)]).filter((t) => !listed('term').includes(t)), [], 'terminal types missing from OTHER_STREAM_TYPES');
});

// the body of `function <name>(` up to the next top-level function
function fnBody(src, name) {
	const i = src.indexOf(`function ${name}(`);
	assert.ok(i >= 0, `function ${name} not found in app.js`);
	const j = src.indexOf('\nfunction ', i + 10);
	return src.slice(i, j < 0 ? undefined : j);
}

test('the page handles the types the server sends, and sends none the server does not', () => {
	const app = readFileSync(path.join(APP, 'public/app.js'), 'utf8');
	const evT = /\bev\.t\s*[!=]==\s*'([\w-]+)'/g;
	// the chat stream: renderEv's cases plus the frames its onmessage handles before render()
	const render = fnBody(readFileSync(path.join(APP, 'public/js/transcript.js'), 'utf8'), 'renderEv'); // the renderer lives in js/transcript.js (wave 2)
	const cases = firsts(render.slice(0, render.indexOf('\n}\n') > 0 ? render.indexOf('\n}\n') : undefined), /^\t\tcase '([\w-]+)'/gm);
	const sess = readFileSync(path.join(APP, 'public/js/session.js'), 'utf8'); // connect() lives in js/session.js (wave 3)
	const s0 = sess.indexOf('new EventSource(`/api/sessions/${id}/events'), s1 = sess.indexOf('es.onerror', s0);
	assert.ok(s0 > 0 && s1 > s0, 'chat stream handler not found');
	const chatPage = set([...cases, ...firsts(sess.slice(s0, s1), evT)]);
	const f0 = app.indexOf('function feed()'), f1 = app.indexOf('es.onerror', f0);
	assert.ok(f0 > 0 && f1 > f0, 'feed handler not found');
	const feedPage = set(firsts(app.slice(f0, f1), evT) /* the feed handler only: modules handle their own panes' data, not frames */);
	assert.ok(chatPage.length > 20 && feedPage.length >= 6, 'the page scan found too little');

	const diff = (a, b) => a.filter((x) => !b.includes(x));
	const chatServer = Object.keys(EVENT_TYPES), feedServer = Object.keys(FEED_TYPES);
	assert.deepEqual(diff(chatServer, chatPage).sort(), SERVER_ONLY.chat, 'chat events the page never handles');
	assert.deepEqual(diff(chatPage, chatServer).sort(), PAGE_ONLY.chat, 'chat events the page handles that the server does not send');
	assert.deepEqual(diff(feedServer, feedPage).sort(), SERVER_ONLY.feed, 'feed frames the page never handles');
	assert.deepEqual(diff(feedPage, feedServer).sort(), PAGE_ONLY.feed, 'feed frames the page handles that the server does not send');
});
