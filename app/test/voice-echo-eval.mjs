// The echo filter measured (task board, 2026-12-12: "measure the false-accept rate of echo (own voice treated as user) and the
// false-reject rate (real user speech dropped, especially barge-in and short utterances like 'yes', 'stop', 'no')").
// Before = master's rules until 2026-12-12 (echoOf; an utterance that was only `near` always reached Claude, at most marked);
// after = judgeEcho() with the drop rule of lib/voice.mjs hear() (dropped when timed, held, or strict; an untimed match is marked).
//   1. the recorded set (test/voice-echo-set.json): Ben's 89 real near-playback utterances, 8 of them Claude's own voice. Its sentence
//      timing is ESTIMATED, so it is scored twice: as build saw it then (no timing) and with the estimated timing.
//   2. a generated set with exact timing: Claude's sentences echoed whole, cut short, starting mid-sentence, with speech-to-text slips,
//      and his own words: barge-in with other words, short commands over playback, answers right after a question, answers quoting Claude.
//   3. optional (--audio, needs voice-svc on :8110): the loopback in test/voice-echo-loop.mjs writes its transcripts; scored here too.
// Usage: node app/test/voice-echo-eval.mjs [--level=normal] [--json] [--loop=/tmp/voice-echo-loop.json]
import { readFileSync, existsSync } from 'node:fs';
import { echoOf, judgeEcho, wordsOf } from '../lib/voice-echo.mjs';
import { STOP } from '../lib/voice-commands.mjs';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const LEVEL = arg('level', 'normal'), LOOP = arg('loop', '/tmp/voice-echo-loop.json');
const set = JSON.parse(readFileSync(new URL('./voice-echo-set.json', import.meta.url), 'utf8'));

// one case: { text, label: 'echo'|'ben', said: [{ at, text, play? }], start?, held?, near? } (ms relative to arrival at 0)
function outcome(c, { timing = true, level = LEVEL } = {}) {
	const NOW = 1_000_000, log = c.said.map((s, i) => ({ at: NOW + s.at, words: wordsOf(s.text), text: s.text, n: i + 1, play: s.play && { start: NOW + s.play.start, dur: s.play.dur } }));
	const held = Boolean(c.held), near = c.near !== false, text = c.text;
	const before = !STOP.test(text) && (held || near) && echoOf(text, log, NOW) ? (held ? 'dropped' : 'marked') : 'sent';
	let after = 'sent', j = null;
	// his words survived only if speech-to-text kept them (the loopback knows what he said): a clip where they are gone is lost before any filter
	if (c.his) { // a word of his counts as kept only if Claude was not saying it too ("no" in "with no change", "the")
		const claude = new Set(c.said.flatMap((s) => wordsOf(s.text)));
		if (!wordsOf(c.his).some((w) => !claude.has(w) && wordsOf(text).includes(w))) return { before: 'lost', after: 'lost', j: null };
	}
	if ((held || near) && !STOP.test(text)) {
		j = judgeEcho(text, { log, plays: (e) => (timing ? e.play || null : null), now: NOW, start: timing && c.start != null ? NOW + c.start : null, level });
		if (j.echo) after = j.timed || held || level === 'strict' ? 'dropped' : 'marked';
		else if (j.rest) after = 'his words kept';
	}
	return { before, after, j };
}
function score(cases, opts) {
	const r = { echo: 0, ben: 0, lost: 0, before: { fa: 0, fr: 0, marked: 0 }, after: { fa: 0, fr: 0, marked: 0 }, misses: [], wrongs: [] };
	for (const c of cases) {
		const o = outcome(c, opts); if (o.after === 'lost') { r.lost++; continue; } r[c.label]++;
		for (const k of ['before', 'after']) {
			if (c.label === 'echo' && o[k] !== 'dropped') { r[k].fa++; if (o[k] === 'marked') r[k].marked++; }
			if (c.label === 'ben' && o[k] === 'dropped') r[k].fr++;
		}
		if (c.label === 'echo' && o.after !== 'dropped') r.misses.push(`${o.after}: "${c.text}" (${o.j?.why || '-'})`);
		if (c.label === 'ben' && o.after === 'dropped') r.wrongs.push(`"${c.text}" (${o.j?.why})`);
	}
	return r;
}
const pct = (a, b) => (b ? `${a}/${b} (${Math.round((100 * a) / b)}%)` : '-');
function report(name, r) {
	console.log(`\n${name}: ${r.echo} echo, ${r.ben} his${r.lost ? ` (+${r.lost} where speech-to-text kept none of his words: lost before any filter)` : ''}`);
	console.log(`  echo reaching Claude (false accept): before ${pct(r.before.fa, r.echo)} [${r.before.marked} marked], after ${pct(r.after.fa, r.echo)} [${r.after.marked} marked]`);
	console.log(`  his words dropped (false reject):    before ${pct(r.before.fr, r.ben)}, after ${pct(r.after.fr, r.ben)}`);
	for (const m of r.misses) console.log('    missed echo  ' + m);
	for (const w of r.wrongs) console.log('    DROPPED HIS  ' + w);
	return r;
}

/* ---------- the generated set ---------- */
let seed = 12;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const REPLIES = [
	['I heard you.', 'Test received, and the audio is working.'],
	['Test heard.', 'You got most of my last reply, up to the polling finishing with no change.', 'So yes, it is working.'],
	['Yes, I got it.', 'You said test heard, and I am hearing you fine.'],
	['It is close to done.', 'The warranty chat is waiting on its last background search.', 'Nothing is sent, and I will tell you when the draft is ready.'],
	['The pool is at seventy two percent and all three drives are healthy.', 'The last backup finished at three this morning without any errors.', 'Do you want me to look at the logs from last night?'],
	['I started a chat on it.', 'It will check the router settings and report back.', 'Should I also look at the switch?'],
	['Sorry, I only caught part of that.', 'What would you like me to do?'],
	['No problem.', 'I stopped the deploy and nothing was changed.', 'Want me to start it again later?'],
	['Okay.', 'The cart chat swapped the cable to the longer one.', 'The total is now one hundred and ninety dollars before shipping.'],
	['Done.', 'The usage bars now change color with how far you are past the pace tick.', 'Anything else?'],
];
const SLIP = { heard: 'hurt', audio: 'audios', most: 'those', working: 'were', caught: 'got', chat: 'chap', cable: 'table', router: 'rooter', checks: 'jacks', seventy: '70', three: 'free', drives: 'drive', deploy: 'the ploy', color: 'colour', tick: 'take', polling: 'pulling', received: 'receive', backup: 'back up', logs: 'locks', warranty: 'warrant', shipping: 'ship in' };
const slip = (w) => (SLIP[w.toLowerCase()] && rnd() < 0.5 ? SLIP[w.toLowerCase()] : w);
const wordsDur = (t) => t.split(/\s+/).length * 330 + 150;
function scene(reply) { // plays back to back, the reply starting 0.5 s after its text
	const said = []; let t = -12000;
	for (const s of reply) { const d = wordsDur(s); said.push({ at: t - 500, text: s, play: { start: t, dur: d } }); t += d + 100; }
	return said;
}
function generated() {
	const cases = [];
	for (let r = 0; r < 400; r++) {
		const reply = pick(REPLIES), said = scene(reply), k = Math.floor(rnd() * reply.length), s = said[k], w = s.text.split(/\s+/);
		const kind = rnd();
		if (kind < 0.5) { // echo: a stretch of sentence k (and maybe the next), whole or cut short, from its start or mid-way, with slips
			let a = rnd() < 0.6 ? 0 : Math.floor(rnd() * Math.max(1, w.length - 2)), b = rnd() < 0.5 ? w.length : Math.max(a + 1, Math.ceil(a + rnd() * (w.length - a)));
			let words = w.slice(a, b).map(slip);
			if (b === w.length && said[k + 1] && rnd() < 0.4) words = words.concat(said[k + 1].text.split(/\s+/).slice(0, 3).map(slip));
			const start = s.play.start + (s.play.dur * a) / w.length + 80 + rnd() * 300; // the echo starts as the word plays, plus the room and device
			cases.push({ label: 'echo', kind: words.length <= 3 ? 'echo short' : 'echo', text: words.join(' '), said, start: Math.round(start - 400 /* pre-roll */) });
		} else if (kind < 0.7) { // he talks over Claude with other words (barge-in)
			const text = pick(['Wait, stop.', 'Stop.', 'No.', 'Cancel.', 'Hold on.', 'Actually check the switch first.', 'What about the garage?', 'Yes.', 'No, the other one.', 'Can you repeat that?', 'Never mind.', 'Wait, what did the backup say?']);
			const start = s.play.start + rnd() * s.play.dur;
			cases.push({ label: 'ben', kind: wordsOf(text).length <= 3 ? 'barge short' : 'barge', text, said, start: Math.round(start) });
		} else if (kind < 0.85) { // he answers right after a question, possibly with Claude's own words
			const qi = said.findIndex((x) => /\?$/.test(x.text)); if (qi < 0) { r--; continue; }
			const q = said[qi], end = q.play.start + q.play.dur, qs = q.text.replace(/\?$/, '').split(/\s+/);
			const text = pick(['Yes.', 'No.', 'Yes please.', 'Yeah, do that.', 'Sure.', 'No thanks.', `Yeah, ${qs.slice(-4).join(' ')}.`, `${qs.slice(-5).join(' ')}.`, 'Okay.']);
			cases.push({ label: 'ben', kind: 'answer', text, said: said.slice(0, qi + 1), start: Math.round(end + 200 + rnd() * 1500) });
		} else { // he quotes something Claude said a few seconds ago, after it finished
			const e = said.at(-1), end = e.play.start + e.play.dur;
			cases.push({ label: 'ben', kind: 'quote', text: `${pick(['', 'So ', 'Okay, '])}${s.text.split(/\s+/).slice(0, 6).join(' ')}`, said, start: Math.round(end + 400 + rnd() * 2000) });
		}
	}
	return cases;
}

const results = {};
results.recordedThen = report('Recorded set, as build saw it (no timing)', score(set.cases, { timing: false }));
results.recordedTimed = report('Recorded set, estimated timing', score(set.cases.map((c) => (c.start == null ? { ...c, said: c.said.map(({ play, ...s }) => s) } : c)), { timing: true }));
const gen = generated();
results.generated = report('Generated set (exact timing)', score(gen, { timing: true }));
for (const kind of ['echo', 'echo short', 'barge', 'barge short', 'answer', 'quote']) {
	const r = score(gen.filter((c) => c.kind === kind), { timing: true });
	console.log(`  ${kind.padEnd(12)} n=${r.echo + r.ben}: ${r.echo ? `reaching Claude before ${pct(r.before.fa, r.echo)} after ${pct(r.after.fa, r.echo)}` : `dropped before ${pct(r.before.fr, r.ben)} after ${pct(r.after.fr, r.ben)}`}`);
}
results.generatedUntimed = report('Generated set, no timing (an old client)', score(gen, { timing: false }));
if (existsSync(LOOP)) {
	const lc = JSON.parse(readFileSync(LOOP, 'utf8')).cases;
	results.loop = report(`Audio loopback (${LOOP})`, score(lc, { timing: true }));
	for (const g of [...new Set(lc.map((c) => c.kind.split(' g')[1]))]) {
		const r = score(lc.filter((c) => c.kind.endsWith(` g${g}`)), { timing: true });
		console.log(`  echo gain ${g.padEnd(5)} echo reaching Claude before ${pct(r.before.fa, r.echo)} after ${pct(r.after.fa, r.echo)}; his dropped before ${pct(r.before.fr, r.ben)} after ${pct(r.after.fr, r.ben)}; his lost in STT ${r.lost}`);
	}
}
if (process.argv.includes('--json')) console.log(JSON.stringify(results));
