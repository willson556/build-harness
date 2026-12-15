// The echo filter (task board, 2026-12-12: "tighten the echo handling"): lib/voice-echo.mjs judgeEcho, the drop in lib/voice.mjs hear(),
// the "Ignored: echo" event, the reply carrying on after a false cut (lib/voice-heard.mjs heardResume), and the measured rates
// (test/voice-echo-eval.mjs: the recorded set of Ben's real near-playback utterances and a generated set with exact timing).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeEcho, wordSim, wordsOf, wavMs } from '../lib/voice-echo.mjs';
import { heardSaid, heardReport, heardResume, heardPlays } from '../lib/voice-heard.mjs';
import { Voice } from '../lib/voice.mjs';

const NOW = 1_000_000;
// sentences played back to back from `t0` (ms before now), ~330 ms a word: the log entries and their plays
function scene(texts, t0 = -6000) {
	let t = NOW + t0; const log = [], plays = new Map();
	texts.forEach((text, i) => { const e = { at: t - 500, words: wordsOf(text), text, n: i + 1 }, dur = text.split(/\s+/).length * 330 + 150; log.push(e); plays.set(e, { start: t, dur }); t += dur + 100; });
	return { log, plays: (e) => plays.get(e) || null, at: (i, frac = 0) => { const p = plays.get(log[i]); return p.start + p.dur * frac; } };
}
const judge = (text, s, start, extra) => judgeEcho(text, { log: s.log, plays: s.plays, now: NOW, start, ...extra });

test('sound-alike and same-stem words count, short or unrelated ones do not', () => {
	assert.equal(wordSim('heard', 'heard'), 1);
	assert.ok(wordSim('hurt', 'heard') >= 0.7, 'hurt / heard (Ben, 12-12)');
	assert.ok(wordSim('audios', 'audio') >= 0.7, 'audios / audio');
	assert.equal(wordSim('those', 'most'), 0);
	assert.equal(wordSim('to', 'do'), 0, 'too short to say');
	assert.equal(wordSim('thought', 'caught'), 0);
});

test("Ben's 12-12 test: all three echoes are dropped when they line up with the playback", () => {
	let s = scene(['I heard you.', 'Test received, and the audio is working.']);
	let j = judge('I heard you. Test received and audios were', s, s.at(0) - 300);
	assert.equal(j.echo, true); assert.equal(j.timed, true);
	s = scene(['Test heard.', 'You got most of my last reply, up to the Rippling polling finishing with no change.', 'So yes, it is working.']);
	j = judge('Test hurt. You got those?', s, s.at(0) - 300);
	assert.equal(j.echo, true, 'fuzzy: hurt/heard'); assert.equal(j.timed, true);
	s = scene(['So yes, it is working.', 'Yes, I got it.', 'You said test heard, and I am hearing you fine.']);
	j = judge('Yes.', s, s.at(1) - 300);
	assert.equal(j.echo, true, 'a short echo, timed to the sentence playing'); assert.equal(j.timed, true);
});

test('short words: never without timing (normal), never right after a question, never out of step', () => {
	const s = scene(['So yes, it is working.', 'Yes, I got it.']);
	assert.equal(judge('Yes.', s, null).echo, false, 'no timing: not dropped');
	assert.equal(judge('Yes.', s, s.at(1) + 3000).echo, false, 'said after that word played');
	const q = scene(['Should I deploy it now?', 'Yes, I can do that.']);
	const j = judge('Yes.', q, q.at(1) - 300);
	assert.equal(j.echo, false, 'right after a question a "yes" is his answer'); assert.equal(j.answer, true);
});

test('his answer: an opening answer word Claude did not say, or words said after Claude said them', () => {
	const s = scene(['If it keeps happening, I can ask a build chat to look at tightening the echo handling.']);
	const j = judge('Yeah, can we get the build chat to look at tightening the echo handling?', s, NOW - 1000);
	assert.equal(j.echo, false); assert.equal(j.answer, true);
	const q = scene(['Do you want me to go ahead and check that for you?']);
	const end = q.at(0, 1);
	assert.equal(judge('Go ahead and check that.', q, end + 600).timed, undefined, 'out of step with the playback: never a timed (dropped) echo');
	assert.equal(judge('go ahead and check that', q, q.at(0, 5 / 12) - 300).timed, true, 'the same words while they play: echo');
});

test('his word inside an echo goes on without the echo', () => {
	const s = scene(['Test heard.', 'You got most of my last reply.']);
	const j = judge('Test herd. Wait. You got most of the', s, s.at(0) - 300);
	assert.equal(j.echo, false); assert.equal(j.rest, 'wait the');
	const late = judge('What about the garage door?', scene(['The garage door is closed and locked.'], -20000), NOW - 2000);
	assert.equal(late.rest, undefined, 'a topic Claude named long before is not an echo with his words around it (e2e 12-12)'); assert.equal(late.echo, false);
});

test('different words near playback are left alone; levels', () => {
	const s = scene(['The pool is at seventy two percent and all three drives are healthy.'], -3000);
	assert.equal(judge('What about the garage door?', s, s.at(0, 0.3)).echo, false);
	assert.equal(judge('Can you check the logs from last night please', s, s.at(0, 0.3)).echo, false);
	const u = judge('the pool is at seventy', s, null);
	assert.equal(u.echo, true); assert.equal(u.timed, undefined, 'no timing: an echo, but not a timed one (hear() marks it in normal)');
	assert.equal(judge('pool is', s, null, { level: 'strict' }).echo, true, 'strict takes a short untimed echo of the sentence just said');
});

test('a WAV length', () => {
	const b = Buffer.alloc(44 + 32000); b.write('RIFF', 0); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt16LE(16, 34);
	assert.equal(wavMs(b), 1000); assert.equal(wavMs(Buffer.from('nope')), 0);
});

test('a false cut is resumed from the cut sentence; the plays are found by sentence number', () => {
	const v = {}, sp = { heard: true };
	const n1 = heardSaid(v, sp, 'One.'), n2 = heardSaid(v, sp, 'Two two.'), n3 = heardSaid(v, sp, 'Three.');
	heardReport(v, { plays: [{ n: n1, in: -3000, dur: 1000 }, { n: n2, in: -1500, dur: 2000 }] }, NOW);
	heardReport(v, { cut: 'barge' }, NOW - 500);
	assert.deepEqual(heardPlays(v)({ n: n2 }), { start: NOW - 1500, dur: 2000 });
	assert.equal(heardPlays(v)({ n: n3 }), null);
	assert.deepEqual(heardResume(v, sp, NOW - 2000).map((x) => x.text), ['Two two.', 'Three.']);
	assert.equal(v.heard.cutAt, 0); assert.deepEqual(heardResume(v, sp, NOW - 2000), [], 'only once');
});

test('hear(): a timed echo is dropped with its row and the reply resumes; untimed is marked; relaxed keeps the old rule', async () => {
	const sent = [], chat = { message: async (v, m) => { sent.push(m.text); return {}; }, view: async () => null };
	const voice = new Voice({ chat, store: { session: () => ({}), upsertSession() {} }, file: join(await mkdtemp(join(tmpdir(), 've-')), 'voice.json'), account: 'personal', projects: () => [] });
	voice.interpret = async () => ({ cmd: null }); voice.nluLog = () => {};
	const resumed = [], sp = { epoch: 1, heard: true, cut() {}, announce() {}, read() {}, resume: (t) => { resumed.push(...t); for (const x of t) v.saidLog.push({ at: Date.now(), words: wordsOf(x), text: x }); } }; // as listen()'s: said (and logged) again
	const v = { id: 'c', speakers: new Set([sp]), saidLog: [], queued: [], saveQueue() {}, pushStatus() {}, events: [], emit(ev) { this.events.push(ev); } };
	const now = Date.now(), texts = ['I heard you.', 'Test received, and the audio is working.'];
	let t = now - 3000; for (const text of texts) { const n = heardSaid(v, sp, text); v.saidLog.push({ at: t - 400, words: wordsOf(text), text, n }); heardReport(v, { plays: [{ n, in: t - now, dur: 1500 }] }, now); t += 1600; }
	heardReport(v, { cut: 'barge' }, now - 1000);
	const r = await voice.hear(v, 'I heard you. Test received and audios were', { audio: true, near: true, start: now - 3300 });
	assert.equal(r.echo, true); assert.equal(sent.length, 0, 'never reached Claude');
	assert.equal(v.events.at(-1).t, 'echo'); assert.match(v.events.at(-1).why, /as it was played/);
	assert.deepEqual(resumed, [], 'not before the answer is written');
	r.resume();
	assert.deepEqual(resumed, ['Test received, and the audio is working.'], 'the reply carries on from the sentence the echo cut');
	await voice.hear(v, 'I heard you. Test received and audios were', { audio: true, near: true });
	assert.match(sent.at(-1), /may be your own voice/, 'no timing: marked, as before');
	const st = await voice.hear(v, 'Stop.', { audio: true, near: true, start: now - 3300 }); v.live = null;
	assert.equal(st.echo, undefined, 'a STOP word is never taken for echo'); assert.equal(st.stopped, true);
	voice.cfg.echo = 'relaxed';
	await voice.hear(v, 'I heard you. Test received and audios were', { audio: true, near: true, start: now - 3300 });
	assert.match(sent.at(-1), /may be your own voice/, 'relaxed: the old rule, marked not dropped');
});

// the recorded set is private (left out of the public export, scripts/export-public.sh): skip there
const ECHO_SET = existsSync(new URL('./voice-echo-set.json', import.meta.url));
test('measured: echo reaching Claude and his words dropped, generated set with exact timing (voice-echo-eval.mjs)', { skip: !ECHO_SET && 'no voice-echo-set.json' }, () => {
	const r = spawnSync(process.execPath, [new URL('./voice-echo-eval.mjs', import.meta.url).pathname, '--json', '--loop=/nonexistent'], { encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	const res = JSON.parse(r.stdout.trim().split('\n').at(-1));
	const g = res.generated, rt = res.recordedTimed;
	assert.ok(g.after.fa / g.echo <= 0.03, `generated: echo reaching Claude ${g.after.fa}/${g.echo}`);
	assert.ok(g.after.fr / g.ben <= 0.02, `generated: his words dropped ${g.after.fr}/${g.ben}`);
	assert.equal(rt.after.fr, 0, "recorded: none of Ben's own words dropped");
	assert.ok(rt.after.fa <= 2, `recorded: ${rt.after.fa} of 8 real echoes still reach Claude`);
});
