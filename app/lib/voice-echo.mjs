/* Speech-side checks on what the user said, before it reaches Claude (lib/voice.mjs hear()).

   ---------- Claude hearing itself (Ben, 2026-11-16; widened 2026-12-08, voice proposal stage 0, friction #5) ----------
   When the phone's speaker plays Claude's voice, the microphone hears it, and the page's echo guard (voice.js) is a heuristic. This is the
   last line: an utterance whose transcript is, nearly word for word, something Claude said in the last ECHO_WINDOW_MS is Claude's own voice
   and is dropped (only when the page held it back; one that merely began near playback may be the user's answer quoting Claude, so it
   goes to Claude marked instead), unless it is a STOP word. At least 4 words, so a short "yes" or "stop" is never taken for an echo. Either
   most of the words line up one for one with a stretch of what was said (speech-to-text slips are substitutions), or a run of
   consecutive words matches (a slip in the middle, a missed word at the start). A request that merely shares words with a reply does not.
   Since 12-08 it runs on every utterance that began while Claude was audible or within NEAR_MS after (the page sends `near`), not only
   the ones the page held back, and an utterance that only OPENS with an echo keeps the user's own words after it (stripEcho): on 12-08
   "Checking tomorrow's our calendar now. We only check us." came right after Claude said "I'm checking tomorrow's work calendar now",
   and the whole line went to Claude as an instruction. */
export const ECHO_WINDOW_MS = 90_000, NEAR_MS = 2000;
const ECHO_MAX = 80, ECHO_SAID = 600; // bounds the LCS work (about 5 M steps at most) on the request path
export const NUMBERISH = new Set('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million percent point first second third'.split(' '));
export const wordsOf = (t) => String(t).toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9]+/).filter(Boolean);
const plain = (w) => !NUMBERISH.has(w) && !/^\d+$/.test(w); // digits and number words differ between the voice and the transcript
const saidWords = (log, now) => { const s = []; for (const e of log || []) if (now - e.at <= ECHO_WINDOW_MS) s.push(...e.words.filter(plain)); return s; }; // one stretch of everything said

export function echoOf(text, log, now = Date.now()) {
	const u = wordsOf(text).filter(plain); if (u.length < 4 || u.length > ECHO_MAX) return false; // a long monologue is not a replayed sentence
	const s = saidWords(log, now).slice(-ECHO_SAID); if (s.length < 4) return false;
	// the utterance must lie, in order, inside a stretch of what was said about as long as itself: LCS within each window
	const need = u.length <= 5 ? u.length : Math.ceil(0.75 * u.length), span = Math.ceil(u.length * 1.25) + 1;
	for (let a = 0; a + 1 <= s.length; a++) {
		const w = s.slice(a, a + span); if (w.length < need) break;
		let prev = new Array(w.length + 1).fill(0);
		for (let i = 1; i <= u.length; i++) { const cur = [0]; for (let j = 1; j <= w.length; j++) cur[j] = u[i - 1] === w[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]); prev = cur; }
		if (prev[w.length] >= need) return true;
	}
	return false;
}

// The words of `text` with where each ends in it, numbers marked, so a cut after word k keeps the original spelling of the rest.
function tokens(text) {
	const out = []; const re = /[A-Za-z0-9’']+/g; let m;
	while ((m = re.exec(text))) for (const p of m[0].toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9]+/).filter(Boolean)) out.push({ w: p, end: m.index + m[0].length });
	return out;
}
const STRIP_MAX = 24, STRIP_SAID = 240;
/* An opening run of the utterance that is Claude's own words: the longest first k plain words (5 <= k < all of them) that line up, in
   order, with a stretch of what was said about as long (at least 4 and 3 in 4 of them matching, the k-th one among them, so the cut lands
   on a matched word). Returns { echo, rest } (the echoed opening and the user's words after it, as written) or null. Call it only when
   echoOf() said no for the whole utterance. */
export function stripEcho(text, log, now = Date.now()) {
	const all = tokens(String(text)), u = all.filter((t) => plain(t.w)); if (u.length < 6) return null; // 5 echoed + at least 1 of his own
	const s = saidWords(log, now).slice(-STRIP_SAID); if (s.length < 4) return null;
	for (let k = Math.min(u.length - 1, STRIP_MAX); k >= 5; k--) {
		const need = Math.max(4, Math.ceil(0.75 * k)), span = Math.ceil(k * 1.25) + 1, last = u[k - 1].w;
		for (let a = 0; a + need <= s.length; a++) {
			const w = s.slice(a, a + span); let prev = new Array(w.length + 1).fill(0), hit = false;
			for (let i = 1; i <= k; i++) {
				const cur = [0];
				for (let j = 1; j <= w.length; j++) {
					cur[j] = u[i - 1].w === w[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
					if (i === k && w[j - 1] === last && prev[j - 1] + 1 >= need) hit = true;
				}
				prev = cur;
			}
			if (hit) {
				const t = String(text), cut = u[k - 1].end + (/^[.,;:!?…]*/.exec(t.slice(u[k - 1].end))[0].length), rest = t.slice(cut).replace(/^[\s.,;:!?…—–-]+/, '').trim();
				if (!wordsOf(rest).length) return null;
				return { echo: t.slice(0, cut).trim(), rest };
			}
		}
	}
	return null;
}

/* ---------- the echo judge (task board, 2026-12-12: "tighten the echo handling") ----------
   Ben's test that evening: Claude said "I heard you. Test received, and the audio is working." and the phone's microphone gave back
   "I heard you. Test received and audios were", which went to Claude marked "may be your own voice" and started a turn of its own;
   minutes before, "Test heard. You got most…" came back as "Test hurt. You got those?" and "Yes, I got it." as "Yes.", unmarked,
   each one cutting Claude off. Of 89 real utterances that began near playback in December, 8 were Claude's own voice and all 8 reached
   Claude. judgeEcho() replaces the exact-word check for the 'normal' and 'strict' filter levels ('relaxed' keeps echoOf/stripEcho):
   - words match fuzzily: the same stem ("audios"/"audio") or the same sound ("hurt"/"heard") counts most of a word;
   - it looks only at what can be echoing: sentences whose playback (the players' reports, lib/voice-heard.mjs) overlaps the utterance,
     or ended at most RECENT_MS ago, plus sentences handed to speech with no report yet (the part not yet played);
   - when the utterance's start is known (`start`, the page's `ago` or the snapshot's timing) the words must also line up in time: echo
     starts while the matched words are being played, never after the speaker fell silent (ECHO_TAIL_MS). An answer that quotes
     Claude ("go ahead and check that") comes after the question ended, so it is not echo;
   - an utterance that opens with an answer word Claude did not say ("Yeah, can we get the build chat to look at…") is an answer;
   - a short one (1-3 words: "Yes.") is echo only when timing shows the same words playing as it began, and never a STOP word or a
     short command word right after a question (that is his answer).
   - a command or answer word of his that Claude was not saying, inside an echo, is his (`rest`: his words without the echo).
   Returns { echo, timed, answer, rest, why, score, exact, n, matched }: timed = the timing confirmed it (hear() drops only those, held ones, or
   any in strict); answer = it is his reply (quoting Claude, or said after Claude said it), so no opening is cut off it either;
   matched = the words of Claude's it lined up with. */
export const ECHO_LEVELS = ['relaxed', 'normal', 'strict'], RECENT_MS = 15_000, ECHO_TAIL_MS = 1200, UNPLAYED_MS = 60_000;
// where the first matched word may have been playing, against the utterance's start: the detector's pre-roll (0.4 s) and the room's and
// device's delay, plus the error of placing a word linearly inside its sentence and of the start itself (about half a second each)
export const EARLY_MS = 1600, LATE_MS = 1200;
const ANSWER = new Set('yes yeah yep yup ya no nope nah sure okay ok right correct exactly please actually wait hold'.split(' '));
const SHORT_CMD = new Set('yes yeah yep yup no nope nah cancel stop okay ok sure wait'.split(' '));
// his word in the middle of an echo (he talked over Claude and speech-to-text kept both): never part of Claude's sentence there
const OWN = new Set([...SHORT_CMD, ...ANSWER, 'hold', 'enough', 'quiet', 'pause', 'never', 'mind', 'what', 'huh', 'hey']);
const stem = (w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w.replace(/s$/, ''));
// a rough sound-alike key: first letter, then consonants with the voiced/unvoiced pairs merged ("hurt" and "heard" both give hrt)
const sound = (w) => w[0] + w.slice(1).replace(/ph/g, 'f').replace(/[aeiouyhw]/g, '').replace(/d/g, 't').replace(/[ckq]/g, 'k').replace(/z/g, 's').replace(/b/g, 'p').replace(/v/g, 'f').replace(/g/g, 'k').replace(/(.)\1+/g, '$1');
function lev(a, b) { // edit distance, small words only
	let p = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
	return p[b.length];
}
const KEYS = new Map(); // word -> [stem, sound]; words repeat, so the regex work is done once per word (bounded: cleared at 5000)
const keys = (w) => { let k = KEYS.get(w); if (!k) { if (KEYS.size > 5000) KEYS.clear(); k = [stem(w), w.length >= 4 ? sound(w) : '']; KEYS.set(w, k); } return k; };
export function wordSim(a, b) {
	if (a === b) return 1;
	if (a.length < 3 || b.length < 3) return 0; // "a"/"I", "to"/"do": too short to say
	const ka = keys(a), kb = keys(b);
	if (ka[0] === kb[0]) return 0.8;
	if (ka[1] && ka[1] === kb[1]) return 0.7;
	if (Math.abs(a.length - b.length) > 2) return 0;
	const m = Math.max(a.length, b.length);
	return m >= 5 && lev(a, b) <= 1 ? 0.7 : m >= 8 && lev(a, b) <= 2 ? 0.6 : 0;
}

// The sentences that could be echoing, as one stretch of words with where each came from. `plays(e)`: e's playback { start, dur } or null.
function stretch(log, plays, now, start) {
	const words = [], from = [], reports = (log || []).some((e) => plays(e));
	for (const e of log || []) {
		const p = plays(e), end = p ? p.start + p.dur : null;
		if (p) { if (end < (start ?? now - RECENT_MS) - (start != null ? ECHO_TAIL_MS : 0) || (start != null && p.start > now)) continue; }
		else if (now - e.at > UNPLAYED_MS) continue;
		else if (reports && start != null && start - e.at > 5000) continue; // the player reports what it plays: one it never reported is still queued (or was dropped)
		const w = e.words.filter(plain);
		w.forEach((x, i) => { words.push(x); from.push({ e, i, of: w.length, p }); });
	}
	return { words: words.slice(-STRETCH_MAX), from: from.slice(-STRETCH_MAX) }; // bounds the work on the request path (review, 12-12)
}
const STRETCH_MAX = 300;

// Best in-order fuzzy match of u inside a stretch of s about as long as u: { score, exact, pairs: [[ui, sj, weight]] }. Equal scores
// go to the one `off(pairs)` likes best (closest in time to the utterance's start, when that is known).
function align(u, s, off) {
	const span = Math.ceil(u.length * 1.25) + 2, memo = new Map(), sim = u.map((x) => s.map((y) => { const k = x + ' ' + y; let w = memo.get(k); if (w === undefined) memo.set(k, (w = wordSim(x, y))); return w; }));
	const D = Array.from({ length: u.length + 1 }, () => new Float64Array(span + 1)); // one table, reused for every start
	let best = null;
	for (let a = 0; a < s.length; a++) {
		const L = Math.min(span, s.length - a);
		if (!sim.some((row) => row[a] > 0)) continue; // an alignment worth having starts on a matching word
		for (let i = 1; i <= u.length; i++) for (let j = 1; j <= L; j++) D[i][j] = Math.max(D[i - 1][j], D[i][j - 1], D[i - 1][j - 1] + sim[i - 1][a + j - 1]);
		const sc = D[u.length][L];
		if (!best || sc > best.score - 1e-9) {
			if (sc <= 0) continue;
			const pairs = []; let i = u.length, j = L; // trace the matched pairs back
			while (i > 0 && j > 0) { const w = sim[i - 1][a + j - 1]; if (w > 0 && Math.abs(D[i][j] - (D[i - 1][j - 1] + w)) < 1e-9) { pairs.unshift([i - 1, a + j - 1, w]); i--; j--; } else if (D[i][j] === D[i - 1][j]) i--; else j--; }
			const c = { score: sc, exact: pairs.filter((x) => x[2] === 1).length, pairs, off: off ? off(pairs) : 0 };
			if (!best || sc > best.score + 1e-9 || c.off < best.off) best = c;
		}
		if (!off && best?.score >= u.length) break;
	}
	return best || { score: 0, exact: 0, pairs: [] };
}

// when word k of sentence e was being played (linear within the sentence), or null
const playedAt = (f) => (f.p ? f.p.start + (f.p.dur * f.i) / Math.max(1, f.of) : null);
// the sentence that ended last before t (the one he would be answering), from the reports, else the one said before the first match
function before(log, plays, t, firstFrom) {
	let last = null;
	if (t != null) for (const e of log || []) { const p = plays(e); if (p && p.start + p.dur <= t + 200 && (!last || p.start > last.p.start)) last = { e, p }; }
	if (last) return t - (last.p.start + last.p.dur) <= 10_000 ? last.e : null;
	const k = firstFrom ? (log || []).indexOf(firstFrom.e) : -1;
	return k > 0 ? log[k - 1] : null;
}

/* text: what was heard. ctx: { log (v.saidLog: { at, words, text, n }), plays(e), now, start (ms, server clock, or null), level, held } */
export function judgeEcho(text, ctx = {}) {
	const level = ECHO_LEVELS.includes(ctx.level) ? ctx.level : 'normal', now = ctx.now ?? Date.now(), start = Number.isFinite(ctx.start) ? ctx.start : null;
	const plays = ctx.plays || (() => null), raw = wordsOf(text), u = raw.filter(plain), n = u.length;
	const no = (why, extra) => ({ echo: false, why, n, ...extra });
	if (!n || n > ECHO_MAX) return no(n ? 'long' : 'empty');
	const { words: s, from } = stretch(ctx.log, plays, now, start);
	if (!s.length) return no('nothing playing');
	const off = start == null ? null : (pairs) => { const t = playedAt(from[pairs[0][1]]); return t == null ? 1e7 : Math.abs(t + 250 - start); };
	const m = align(u, s, off), cover = m.score / n, firstF = m.pairs.length ? from[m.pairs[0][1]] : null, matched = m.pairs.map((x) => s[x[1]]).join(' ');
	const out = { score: +cover.toFixed(2), exact: m.exact, matched };
	if (n <= 3) {
		if (m.pairs.length < n || m.exact < Math.max(1, n - 1)) return no('short, not the same words', out); // every word, at most one of them a sound-alike
		if (SHORT_CMD.has(raw[0]) && /\?["”')\]]*$/.test(String(before(ctx.log, plays, start, firstF)?.text || '').trim())) return no('his answer to a question', { ...out, answer: true });
		if (start == null || !firstF?.p) { // no timing: only the strict filter takes a short echo, against the sentence said last, just now
			if (level !== 'strict' || firstF?.e !== ctx.log?.at(-1) || now - firstF.e.at > 6000) return no('short, timing unknown', out);
			return { echo: true, why: 'short, the words just said', n, ...out };
		}
		const t = playedAt(firstF); if (t < start - EARLY_MS || t > start + LATE_MS) return no('short, not playing then', { ...out, answer: true });
		return { echo: true, timed: true, why: 'short, the words playing as it began', n, ...out };
	}
	if (ANSWER.has(u[0]) && (!m.pairs.length || m.pairs[0][0] !== 0)) return no('his answer, quoting Claude', { ...out, answer: true });
	// words of his inside an echo ("Test herd. Wait. You got most of the"): once the rest of it passed as echo below, the echo goes and his
	// words go on (`rest`), never dropped with it
	const hit = new Set(m.pairs.map((x) => x[0])), own = u.some((w, i) => !hit.has(i) && OWN.has(w));
	const echo = (x) => (own ? no('his words over the echo', { ...out, rest: u.filter((w, i) => !hit.has(i)).join(' '), answer: true }) : { ...x, n, ...out });
	// a long utterance needs half its words exactly (review, 12-12: two of his longer sentences sharing many of Claude's words were dropped)
	const needCover = level === 'strict' ? 0.5 : 0.6, needExact = level === 'strict' ? 2 : Math.max(2, Math.ceil((n >= 8 ? 0.5 : 0.4) * n));
	if (cover < needCover || m.exact < needExact) return no('different words', out);
	if (start != null && firstF?.p) { // echo begins while the matched words play (plus the device's and the room's delay), not after
		const t = playedAt(firstF); // the recording starts EARLY_MS before the detector fired, so no echoed word can be older than that, give or take
		// out of step with the playback: his words (an answer quoting Claude), or the reports are off; a near-certain match is still
		// treated as an untimed one (hear() marks it, as before 2026-12-12), anything weaker goes on as his
		if (t < start - EARLY_MS || t > start + LATE_MS) return cover >= 0.8 && !own ? { echo: true, why: 'matches, but out of step with the playback', n, ...out } : no(t < start - EARLY_MS ? 'said after Claude had said it' : 'heard before Claude said it', { ...out, answer: true });
		return echo({ echo: true, timed: true, why: 'matches what Claude was saying, as it was played' });
	}
	return echo({ echo: true, why: 'matches what Claude was saying' });
}

// A WAV file's length in ms (the snapshot's, for when the utterance began: routes/voice.mjs), or 0
export function wavMs(buf) {
	if (!buf || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return 0;
	const ch = buf.readUInt16LE(22) || 1, sr = buf.readUInt32LE(24) || 16000, bits = buf.readUInt16LE(34) || 16;
	return Math.round(((buf.length - 44) / (ch * sr * (bits / 8))) * 1000);
}

/* ---------- cut off mid-sentence (2026-12-08, voice proposal stage 0, friction #3) ----------
   A thinking pause after "the" could end the user's turn: on 12-04 "Where do we stand with the" went alone, and the next fragment,
   "or a mainstream product.", was taken as a new request and started a research chat nobody asked for. The page holds the turn longer
   when its transcript ends on one of these words (voice.js keeps the same list: FN_TAIL); when a fragment still arrives on its own,
   within CONT_MS of an utterance that ended on one, it is short, and it is not a command, hear() joins it to that message if it has not
   gone out yet, else sends it marked CONT_MARK. A question mark after a preposition means the sentence was finished ("what are you waiting for?"). */
export const FUNCTION_WORDS = ['the', 'a', 'an', 'to', 'with', 'and', 'of', 'about', 'or', 'for', 'in', 'on', 'my', 'our'];
// never the end of a sentence, even with a question mark after it: speech-to-text adds one from a rising pitch ("Where do we stand
// with thee?" was Parakeet's text for a cut-off "with the", e2e-voice-hold 12-08), and writes a stressed "the" as "thee"
export const NEVER_LAST = ['the', 'thee', 'a', 'an', 'my', 'our', 'and', 'or'];
const FW = new Set([...FUNCTION_WORDS, 'thee']), NL = new Set(NEVER_LAST);
export const CONT_MS = 8000, CONT_MAX_WORDS = 10, CONT_MARK = '(continuing the last message) ';
export function endsOnFunctionWord(text) {
	const t = String(text || '').trim(), w = wordsOf(t), last = w[w.length - 1];
	if (!last || !FW.has(last)) return false;
	return NL.has(last) || !/\?["”')\]]*$/.test(t); // "what are you waiting for?" is finished
}
// prev: { at, tail } from the last utterance that went to Claude
export function isContinuation(prev, text, now = Date.now()) {
	const n = wordsOf(text).length;
	return Boolean(prev?.tail && now - prev.at >= 0 && now - prev.at <= CONT_MS && n > 0 && n <= CONT_MAX_WORDS);
}
