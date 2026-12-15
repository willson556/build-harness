/* What Ben actually heard of a spoken reply (task board, 2026-12-03: "when voice interrupts, the agent should know where in the
   transcript the dictation was, so it doesn't assume Ben got the whole message").
   In conversation mode Claude's words are spoken sentence by sentence (lib/voice.mjs listen(): say()). Each sentence gets a number
   per chat (`n`, on its audio event). A page that opened its stream with `heard=1` (the web voice bar) reports what its player did:
   when each sentence starts and how long it lasts (`plays`), when playback was cut (he talked over it, Stop, the mode ended) and
   when the audio route was suspended (`paused`, iOS "tap to resume"). From that the server knows, at any moment, how far each
   listener's ear got. The next message Claude gets (spoken or typed, ChatManager.deliver()) carries a short hidden note when part
   of the reply was not heard: the last words heard and the first words missed, and why. Nothing is added when he heard it all.
   Light on purpose: one small POST per sentence (not awaited) and per cut; the note is worked out from a short in-memory log.
   A listener that does not report (the iPhone app, until it does) is never judged: no note rather than a wrong one.
   State lives on the chat's view object (`v.heard`), never on disk: after a build restart there is simply no note. */
import { USER_NAME } from './site.mjs';

const KEEP = 120;              // sentences remembered per chat (a reply is rarely more than a few dozen)
const STALE_MS = 15 * 60_000;  // a reply last spoken this long ago is not worth a note any more
const TAIL_WORDS = 12, HEAD_WORDS = 12;

const state = (v) => (v.heard ||= { seq: 0, log: [], cutAt: 0, cutKind: '', cutBy: '', pausedAt: 0 });

// a sentence was handed to speech for listener `sp`; returns its number for the audio event. Build's own words (command
// confirmations, "read that again") are not part of Claude's reply and are not logged (force).
export function heardSaid(v, sp, text, force) {
	const h = state(v), n = ++h.seq;
	if (force || !sp?.heard) return n;
	h.log.push({ n, sp, text: String(text), at: Date.now(), play: null });
	if (h.log.length > KEEP) h.log.splice(0, h.log.length - KEEP);
	return n;
}

// the page's report: { plays: [{ n, in, dur, part? }], cut: 'barge'|'stop'|'end', paused: true|false }. `in` = ms from now until the
// sentence starts (negative: it started that long ago), `dur` = its length in ms. Times are taken against the server's clock
// at arrival (a few ms of network do not matter at sentence scale).
export function heardReport(v, rep, now = Date.now()) {
	const h = state(v);
	const plays = Array.isArray(rep?.plays) ? rep.plays.slice(0, 50) : [];
	for (const p of plays) {
		const n = Number(p?.n), inMs = Number(p?.in), dur = Number(p?.dur);
		if (!Number.isInteger(n) || !Number.isFinite(inMs) || !(dur > 0 && dur < 120_000) || Math.abs(inMs) > 600_000) continue;
		const e = h.log.find((x) => x.n === n); if (!e) continue;
		if (Number(p.part) > 0 && e.play) { e.play.dur = Math.max(e.play.dur, now + inMs + dur - e.play.start); continue; } // a streamed sentence's later piece (lib/voice-tts.mjs): the play grows
		e.play = { start: now + inMs, dur };
		// played after a cut (a later reply, e.g. a background job reporting in after he said stop): the cut one is history
		if (h.cutAt && e.play.start >= h.cutAt) { h.log = h.log.filter((x) => x.n >= n); h.cutAt = 0; h.cutKind = ''; h.cutBy = ''; }
		if (h.pausedAt && e.play.start + 50 >= now) h.pausedAt = 0; // played again after the route came back
	}
	if (rep?.paused === true && !h.pausedAt) h.pausedAt = now;
	else if (rep?.paused === false) h.pausedAt = 0;
	if (rep?.cut === 'end') h.log = []; // conversation mode switched off: he reads the rest on screen, nothing to note
	else if (['barge', 'stop'].includes(rep?.cut)) heardCut(v, rep.cut, now, 'page');
}

// playback stopped for good at `now` (the first cut wins until the next message resets it). `by`: 'page' (the player saw it happen) or
// 'server' (hear(): seconds after he started talking, once his words were transcribed, so a sentence playing then is not trusted as half heard)
export function heardCut(v, kind = 'barge', now = Date.now(), by = 'server') {
	const h = state(v);
	if (!h.log.length || h.cutAt) return;
	h.cutAt = now; h.cutKind = kind; h.cutBy = by;
}

// the reply text block a spoken sentence came from (lib/voice.mjs listen(), at the block's end): { uuid, block, i } per sentence
// number, so a cut can be recorded against the reply (lib/voice-spoken.mjs) and the transcript can show what was not heard
export function heardRef(v, refs) {
	const h = v.heard; if (!h) return;
	for (const e of h.log) { const r = refs.get(e.n); if (r) e.ref = r; }
	// a cut noted while that block was still being written (a barge mid-turn): recorded now that its reply is known
	const p = v.heardPending; const r = p && refs.get(p.n);
	if (r) { v.heardPending = null; try { v.spokenCut?.({ ...r, k: p.k, why: p.why }); } catch {} }
}

const words = (s) => s.split(/\s+/).filter(Boolean);
// how far one listener got, at time T: { heard: [words], missed: [words], playedAny, at: { e, k }, rest: [sentences not (fully) heard] }
// or null when it heard everything. `at`: the sentence the gap starts in and how many of its words were heard.
function position(entries, T, wholeOnly) {
	const heard = [], missed = [], rest = []; let gap = false, playedAny = false, at = null;
	for (const e of entries) {
		const w = words(e.text);
		if (gap) { missed.push(...w); rest.push(e.text); continue; }
		const f = e.play ? Math.max(0, Math.min(1, (T - e.play.start) / e.play.dur)) : 0;
		if (e.play && T > e.play.start) playedAny = true;
		if (f >= 0.97) { heard.push(...w); continue; }
		const k = wholeOnly ? 0 : Math.floor(w.length * f); heard.push(...w.slice(0, k)); missed.push(...w.slice(k)); gap = true; at = { e, k };
		rest.push(w.slice(k).join(' '));
	}
	return missed.length ? { heard, missed, playedAny, at, rest } : null;
}
// the furthest any listener got at time T (live listeners first), or null when one of them heard it all
function furthest(v, log, T, wholeOnly) {
	const sps = [...new Set(log.map((e) => e.sp))], live = sps.filter((sp) => v.speakers?.has?.(sp));
	let best = null;
	for (const sp of live.length ? live : sps) {
		const p = position(log.filter((e) => e.sp === sp), T, wholeOnly);
		if (!p) return null;
		if (!best || p.heard.length > best.heard.length) best = p;
	}
	return best;
}
// "what did I miss" (lib/voice-commands.mjs 'rest'): the sentences of the last reply not yet heard, from the word where playback stopped,
// exactly as they were sent to speech; [] when nothing was missed or nothing is known. Nothing is reset: markHeard() does that once said.
export function heardMissed(v, now = Date.now()) {
	const h = v.heard; if (!h?.log.length || now - h.log[h.log.length - 1].at > STALE_MS) return [];
	const T = Math.min(now, h.cutAt || Infinity, h.pausedAt || Infinity);
	return furthest(v, h.log, T, false)?.rest.filter(Boolean) || [];
}
// the missed part was said again: nothing left to note
export function markHeard(v) { const h = v.heard; if (h) { h.log = []; h.cutAt = 0; h.cutKind = ''; h.cutBy = ''; h.pausedAt = 0; } }
const MISSED_MAX = 600;
const clipText = (s) => (s.length > MISSED_MAX ? s.slice(0, Math.max(s.lastIndexOf(' ', MISSED_MAX), MISSED_MAX / 2)) + '…' : s).replace(/"/g, "'").replace(/</g, '‹');
const questionsIn = (s) => (s.match(/[^.!?…]*\?/g) || []).map((q) => q.trim()).filter((q) => q.length > 3).slice(0, 2);

const quote = (ws, from) => (from === 'tail' ? (ws.length > TAIL_WORDS ? '…' : '') + ws.slice(-TAIL_WORDS).join(' ') : ws.slice(0, HEAD_WORDS).join(' ') + (ws.length > HEAD_WORDS ? '…' : '')).replace(/"/g, "'").replace(/</g, '‹');

// The note for the message being delivered now (or null), and the log starts over: what follows is a new reply.
// `off`: conversation mode is off in the chat now (he reads, he does not listen): no note.
export function takeHeardNote(v, { now = Date.now(), off = false } = {}) {
	const h = v.heard; if (!h) return null;
	const log = h.log, { cutAt, cutKind, cutBy, pausedAt } = h;
	h.log = []; h.cutAt = 0; h.cutKind = ''; h.cutBy = ''; h.pausedAt = 0;
	if (off || !log.length || now - log[log.length - 1].at > STALE_MS) return null;
	const T = Math.min(now, cutAt || Infinity, pausedAt || Infinity);
	// per listener (two devices can play the same reply): the one that got furthest decides. Only listeners still connected count when
	// there are any: a stream that reconnected mid-reply leaves an old listener that "heard all" of the first sentences only.
	const best = furthest(v, log, T, cutAt && cutBy === 'server' && T === cutAt);
	if (!best) return null;
	const who = USER_NAME === 'the user' ? 'The user' : USER_NAME;
	const why = cutAt && (!pausedAt || cutAt <= pausedAt)
		? { barge: 'they started talking over it', stop: 'they stopped it' }[cutKind] || 'playback was cut'
		: pausedAt ? 'the audio was interrupted on their device' : best.playedAny ? 'it was still being read aloud when this message was sent' : 'it had not been played yet when this message was sent';
	// recorded against the reply (lib/voice-spoken.mjs): the transcript's Spoken fold shows what was not heard
	if (best.at?.e.ref) try { v.spokenCut?.({ ...best.at.e.ref, k: best.at.k, why }); } catch {}
	else if (best.at) v.heardPending = { n: best.at.e.n, k: best.at.k, why }; // its block has not ended yet: heardRef records it
	// the words not heard, exactly as they were spoken (and any question in them, which has to be asked again)
	const missedText = best.rest.join(' ').trim(), qs = questionsIn(missedText);
	const lead = '<system-reminder>Voice playback (from build, not typed by them): ';
	const ask = qs.length ? ` The part not heard asked: "${clipText(qs.join(' '))}"; ask that again first, in one short sentence.` : '';
	const tail = `${ask} Do not assume they heard the rest; if it matters, say the missed part again briefly.</system-reminder>`;
	if (!best.heard.length) return `${lead}${who} heard none of your last spoken reply (${why}). Not heard, as spoken: "${clipText(missedText)}".${tail}`;
	return `${lead}${who} heard your last spoken reply only up to "${quote(best.heard, 'tail')}" (${why}). Not heard, as spoken: "${clipText(missedText)}".${tail}`;
}

/* An utterance the server judged to be Claude's own voice had already made the player cut playback (the iPhone app cuts on its own
   barge-in detector; lib/voice.mjs hear()): what listener `sp` had not finished hearing when it was cut ({ n, text }), oldest first, taken out of the
   log (it is said again and logged afresh) and the cut forgotten, so the reply carries on where the echo stopped it. Only a page's own
   'barge' cut at or after `since`; [] otherwise. */
export function heardResume(v, sp, since) {
	const h = v.heard; if (!h?.cutAt || h.cutKind !== 'barge' || h.cutBy !== 'page' || h.cutAt < since) return [];
	const cutAt = h.cutAt, mine = h.log.filter((e) => e.sp === sp);
	const k = mine.findIndex((e) => !e.play || e.play.start + e.play.dur > cutAt + 100);
	h.cutAt = 0; h.cutKind = ''; h.cutBy = '';
	if (k < 0) return [];
	const again = new Set(mine.slice(k)); h.log = h.log.filter((e) => !again.has(e));
	return [...again].map((e) => ({ n: e.n, text: e.text }));
}
// the playback of the sentence number n (lib/voice-echo.mjs judgeEcho lines an utterance up against it): { start, dur } or null
export function heardPlays(v) {
	const m = new Map(); for (const e of v.heard?.log || []) if (e.play) m.set(e.n, e.play);
	return (said) => (said?.n != null ? m.get(said.n) || null : null);
}
