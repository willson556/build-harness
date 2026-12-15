// Voice proposal stage 0 (2026-12-08): a sentence cut off mid-way, and Claude's own voice heard back as Ben.
// Real transcripts from docs/research/2026-12-07-voice-intents-proposal.md section 6.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { echoOf, stripEcho, wordsOf, endsOnFunctionWord, isContinuation, FUNCTION_WORDS, NEVER_LAST, CONT_MARK, CONT_MS } from '../lib/voice-echo.mjs';
import { Voice } from '../lib/voice.mjs';

const said = (text, at = Date.now()) => ({ at, words: wordsOf(text) });

test('function-word endings (12-04, 11-18, 11-19 cut-offs)', () => {
	for (const t of ['Where do we stand with the', 'Where do we stand with the.', 'Can we move the', 'put the transcript not at the', 'Also be able to search by the and', 'I want to talk about', 'Where do we stand with thee?', 'Can we move the?'])
		assert.equal(endsOnFunctionWord(t), true, t);
	for (const t of ['or a mainstream product.', 'What are you waiting for?', 'Who was that with?',  'Talk back.', 'networks. thermostat.', '', 'Check the work calendar'])
		assert.equal(endsOnFunctionWord(t), false, t);
});

test('the page keeps the same function words as the server', async () => {
	const src = await readFile(new URL('../public/voice/voice.js', import.meta.url), 'utf8');
	const m = /FN_TAIL = \/\\b\(\?:([a-z|]+)\)/.exec(src), n = /NEVER_LAST = \/\\b\(\?:([a-z|]+)\)/.exec(src); assert.ok(m && n, 'FN_TAIL and NEVER_LAST found in voice.js');
	assert.deepEqual(m[1].split('|').sort(), [...FUNCTION_WORDS, 'thee'].sort());
	assert.deepEqual(n[1].split('|').sort(), [...NEVER_LAST].sort());
});

test('a continuation is short, soon, and follows a function-word ending', () => {
	const at = 1_000_000, prev = { at, tail: true };
	assert.equal(isContinuation(prev, 'or a mainstream product.', at + 3000), true);
	assert.equal(isContinuation(prev, 'or a mainstream product.', at + CONT_MS + 1), false, 'too late');
	assert.equal(isContinuation({ at, tail: false }, 'or a mainstream product.', at + 1000), false, 'the last one was finished');
	assert.equal(isContinuation(prev, 'Something else entirely now, I would like you to look into the logs and the deploy.', at + 1000), false, 'too long to be a fragment');
	assert.equal(isContinuation(null, 'thermostat.', at), false);
});

test('echo: the 12-08 case keeps Ben\'s words after the echoed opening', () => {
	const now = Date.now(), log = [said("I'm checking tomorrow's work calendar now.", now - 3000)];
	const text = "Checking tomorrow's our calendar now. We only check us.";
	assert.equal(echoOf(text, log, now), false, 'not all of it is echo');
	assert.deepEqual(stripEcho(text, log, now), { echo: "Checking tomorrow's our calendar now.", rest: 'We only check us.' });
});

test('echo: whole echoes still drop; short and unrelated lines are never touched', () => {
	const now = Date.now();
	const log = [said('Okay Ben, ping me whenever you need something.', now - 2000), said("I don't have a way to measure that.", now - 1000)];
	assert.equal(echoOf('Okay Ben, ping me whenever you need some.', log, now), true, '11-18 07:08');
	assert.equal(echoOf("I don't have a way to measure that.", log, now), true, '11-18 07:17');
	assert.equal(stripEcho('Yes, do it.', log, now), null, 'short');
	assert.equal(stripEcho('Can you check the garage door opener logs please', log, now), null, 'his own request');
	assert.equal(stripEcho('I started a read-only check', log, now), null, 'too few words to keep anything');
	assert.equal(stripEcho('Okay Ben, ping me whenever', log, now), null, 'all of it is the opening: nothing of his left');
	const ask = [said('Should I check the work calendar or the personal one?', now - 1000)];
	assert.equal(stripEcho('Check the work calendar please', ask, now), null, 'an answer that quotes the question keeps its words');
});

// hear() with stub chat: what reaches Claude
async function mk() {
	const sent = [];
	const chat = { list: async () => [], message: async (v, x) => { sent.push(x.text); return v.busyQueue ? (v.queued.push({ id: 'q', text: x.text, at: Date.now() }), { queued: true }) : {}; } };
	const voice = new Voice({ chat, store: { session: () => ({}), upsertSession() {} }, file: join(await mkdtemp(join(tmpdir(), 'v0-')), 'voice.json'), account: 'personal', projects: () => [] });
	voice.interpret = async () => ({ cmd: null }); voice.nluLog = () => {};
	const view = () => ({ id: 'c', speakers: new Set([{ epoch: 0, cut() {}, announce() {}, read() {} }]), saidLog: [], queued: [], saveQueue() {}, pushStatus() {}, events: [], emit(ev) { this.events.push(ev); } });
	return { voice, sent, view };
}

test('hear: "or a mainstream product." after a cut-off goes in marked as a continuation, not as a new request', async () => {
	const { voice, sent, view } = await mk(); const v = view();
	await voice.hear(v, 'Where do we stand with the', { audio: true });
	const r = await voice.hear(v, 'or a mainstream product.', { audio: true });
	assert.deepEqual(sent, ['Where do we stand with the', CONT_MARK + 'or a mainstream product.']);
	assert.equal(r.continued, true);
	await voice.hear(v, 'Thanks.', { audio: true });
	assert.equal(sent[2], 'Thanks.', 'a finished sentence before it: nothing marked');
});

test('hear: a fragment joins a message still waiting to go out', async () => {
	const { voice, sent, view } = await mk(); const v = view(); v.busyQueue = true;
	await voice.hear(v, 'Can we move the', { audio: true });
	const r = await voice.hear(v, 'networks thermostat to the other chat?', { audio: true });
	assert.equal(r.joined, true); assert.equal(sent.length, 1);
	assert.equal(v.queued[0].text, 'Can we move the networks thermostat to the other chat?');
});

test('hear: a continuation is never a command; STOP still stops', async () => {
	const { voice, sent, view } = await mk(); const v = view();
	await voice.hear(v, 'Tell me about the', { audio: true });
	const r = await voice.hear(v, 'next chat', { audio: true });
	assert.equal(r.command, undefined); assert.equal(sent[1], CONT_MARK + 'next chat');
	await voice.hear(v, 'Open the', { audio: true });
	v.live = { interrupt: async () => {} };
	assert.equal((await voice.hear(v, 'stop', { audio: true })).stopped, true);
});

test('hear: echo is checked near playback (not only held), the opening cut, his words kept', async () => {
	const { voice, sent, view } = await mk(); const v = view();
	v.saidLog.push(said("I'm checking tomorrow's work calendar now."));
	const r = await voice.hear(v, "Checking tomorrow's our calendar now. We only check us.", { audio: true, near: true });
	assert.equal(r.echoCut, "Checking tomorrow's our calendar now.");
	assert.match(sent[0], /probably your own voice .* left out\) We only check us\.$/);
	const r2 = await voice.hear(v, "I'm checking tomorrow's work calendar now.", { audio: true, held: true });
	assert.equal(r2.echo, true); assert.equal(sent.length, 1, 'all echo and held back by the page: nothing sent');
	v.saidLog.push(said('Do you want me to go ahead and check that for you?'));
	const r3 = await voice.hear(v, 'Yes, go ahead and check that.', { audio: true, near: true });
	assert.equal(r3.echo, undefined, 'an answer quoting the question near playback is never dropped (review finding)');
	assert.equal(sent.at(-1), 'Yes, go ahead and check that.', 'since 2026-12-12 an opening "yes" Claude did not say makes it his answer: not even marked (lib/voice-echo.mjs judgeEcho)');
	assert.equal(v.events.filter((e) => e.t === 'echo').length, 1, 'the held echo got its "Ignored: echo" row');
	sent.pop();
	await voice.hear(v, "Checking tomorrow's our calendar now. We only check us.", { audio: true });
	assert.equal(sent[1], "Checking tomorrow's our calendar now. We only check us.", 'not near playback: left alone');
});
