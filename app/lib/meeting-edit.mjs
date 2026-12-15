/* Editing speakers after the meeting (Ben, 2026-12-01: "allow for editing speaker names in transcript after the meeting ends. this
   should continually improve speaker identification."). The Meetings page's speaker sheet, speaker list and line menu call
   POST /api/meetings/<mid>/speakers (routes/meetings.mjs), which lands here. Everything goes through the same Meeting methods the
   live panel uses (rename, relabel, learn, identify), so a name given afterwards teaches the voice library exactly like one given
   live, and a live panel showing that chat gets the usual `relabel` / `speakers` events.

   - loadState(): the chat's state read asynchronously when nobody has it open (Meeting.get() reads with sync IO).
   - editSpeakers(): rename / confirm / reject (per speaker, chat-wide) and line (one line moved to another speaker or a new name).
     A moved line is PINNED (`pin: true` on the line, in <id>.jsonl): regroup() leaves it out of the clustering and keeps it on its
     speaker, so later regroups never undo it. Its fingerprint counts for the new speaker only: the voice library is recomputed from
     the fingerprints now assigned to each named speaker (Meeting.learn), so it neither drifts nor needs a subtract. An "Unclear" line
     (lib/meeting.mjs UNCLEAR) moved this way gets the speaker he picked.
   - Faster fixing (2026-12-07): after a line move the answer carries `similar` (the meeting's other lines that sound more like the
     new speaker than like their own, best first) and `lines` moves several at once (pinned, one undo); `splitSpeaker()` cuts a
     speaker that is really two people in two by voice (meeting-svc /cluster n=2): the smaller group becomes a new speaker, pinned.
   - Every edit keeps a snapshot (speaker names, merges, matches, rejections, each line's speaker and pin) under a token in memory;
     undoEdit() puts it back (lost on restart; the page says so). */
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { keyOf } from './voices.mjs';
import { TUNE, voiceModels, UNCLEAR } from './meeting.mjs';

export const NAME_MAX = 40, UNDO_KEEP = 12;
export const EVICT = { MS: 5 * 60_000 }; // a chat loaded only for an edit leaves memory this long after the last edit (not while live)
const fail = (status, message) => Object.assign(new Error(message), { status });

// a speaker name as typed: control characters out, spaces folded, a trailing "?" (a likely match's mark) dropped
export function cleanName(name) {
	if (typeof name !== 'string') throw fail(400, 'name must be text');
	if (/[\u0000-\u001f\u007f]/.test(name)) throw fail(400, 'name has control characters');
	const v = name.replace(/\s+/g, ' ').replace(/\?+$/, '').trim();
	if (v.length > NAME_MAX) throw fail(400, `name is longer than ${NAME_MAX} characters`);
	return v;
}

export async function loadState(meeting, id) {
	let s = meeting.m.get(id);
	if (!s) {
		const pre = {};
		for (const ext of ['jsonl', 'emb.jsonl', 'json']) pre[ext] = await fs.readFile(meeting.path(id, ext), 'utf8').catch(() => '');
		s = meeting.get(id, pre); // get() returns the cached state when another request loaded it meanwhile
		if (!s.fromEdit && !s.on && !s.subs.size && meeting.m.get(id) === s) { s.fromEdit = true; s.editLen = s.lines.length; }
	}
	if (s.fromEdit) { s.touched = Date.now(); evictLater(meeting, id, s); }
	return s;
}
// A chat only an edit loaded is dropped again once idle: no listener, no new line (it never went live), no regroup running. Later reads
// come from the files, which every change has already written; undo tokens go with it.
function evictLater(meeting, id, s) {
	if (s.evictTimer) return;
	s.evictTimer = setTimeout(() => {
		s.evictTimer = null;
		if (meeting.m.get(id) !== s || !s.fromEdit) return;
		if (s.subs.size || s.on || s.lines.length !== s.editLen) { s.fromEdit = false; return; } // went live: stays
		const wait = EVICT.MS - (Date.now() - s.touched);
		if (s.grouping || wait > 0) { s.evictTimer = null; return evictLater(meeting, id, s); }
		meeting.m.delete(id);
	}, EVICT.MS);
	s.evictTimer.unref?.();
}

const snapshot = (s) => ({
	names: { ...s.names }, alias: { ...s.alias }, auto: JSON.parse(JSON.stringify(s.auto)), rejected: JSON.parse(JSON.stringify(s.rejected)), namedAt: { ...s.namedAt }, next: s.next,
	lines: s.lines.map((l) => [l.spk ?? null, l.pin ? 1 : 0, l.unsure && l.guess ? l.guess : null, l.unsure ? 1 : 0]),
});

// the speakers of one stretch of the chat (lines from..to), as the Meetings page lists them: [{spk, name, lines, secs?, guess?, suggested?, score?}]
export function peopleOf(meeting, s, from = 0, to = s.lines.length) {
	const by = new Map();
	for (const l of s.lines.slice(from, to)) if (l.spk) by.set(l.spk, (by.get(l.spk) || 0) + 1);
	const info = new Map(meeting.speakers(s).map((x) => [x.spk, x]));
	return [...by].sort((a, b) => a[0] - b[0]).map(([spk, lines]) => ({ ...(info.get(spk) || { spk, name: `Speaker ${spk}` }), lines }));
}

const linesOf = (s, spk) => s.lines.filter((l) => l.spk === spk);

/* act: {action: 'rename', spk, name} | {action: 'confirm', spk} | {action: 'reject', spk} | {action: 'line', n, spk?, name?}
   `from`..`to`: the meeting's stretch of the chat's lines; the speaker or line must be in it. -> {changed, undo, merged?} */
export function editSpeakers(meeting, id, act, { from = 0, to = Infinity, mid = null } = {}) {
	const s = meeting.get(id), inside = s.lines.slice(from, to);
	const spkIn = (v) => { const k = Number(v); if (!Number.isInteger(k) || !inside.some((l) => l.spk === k)) throw fail(404, 'no such speaker in this meeting'); return k; };
	const sn = snapshot(s);
	let changed = 0, merged = null, emptied = null, similar = null;
	if (act.action === 'rename') {
		const spk = spkIn(act.spk), name = cleanName(act.name);
		changed = meeting.rename(id, spk, name);
		if (meeting.root(s, spk) !== spk) merged = meeting.name(s, meeting.root(s, spk));
	} else if (act.action === 'confirm' || act.action === 'reject') {
		const spk = spkIn(act.spk), a = s.auto[spk];
		if (!a || s.names[spk]) throw fail(400, 'this speaker has no voice match to answer');
		changed = meeting.rename(id, spk, act.action === 'confirm' ? a.name : '');
	} else if (act.action === 'line') {
		const n = Number(act.n), line = inside.find((l) => l.n === n);
		if (!line) throw fail(404, 'no such line in this meeting');
		if (line.img) throw fail(400, 'a screenshot has no speaker');
		const old = line.spk ?? null;
		let spk;
		if (act.spk !== undefined && act.spk !== null && act.spk !== '') spk = meeting.root(s, spkIn(act.spk));
		else {
			const name = cleanName(act.name);
			if (!name) throw fail(400, 'give a speaker or a name');
			const here = peopleOf(meeting, s, from, to); // only this meeting's speakers can be named by their label or "Speaker N"
			const have = here.find((o) => !o.guess && o.name.toLowerCase() === name.toLowerCase()) || (/^speaker \d+$/i.test(name) ? here.find((o) => o.spk === Number(name.split(' ')[1])) : null);
			if (/^speaker \d+$/i.test(name) && !have) throw fail(400, `there is no ${name} in this meeting`);
			if (have) spk = meeting.root(s, have.spk);
			else { spk = s.next++; s.names[spk] = name; s.namedAt[spk] = Date.now(); }
		}
		line.pin = true; delete line.unsure; delete line.guess; // an Unclear line takes the speaker he picked
		const map = new Map(s.lines.filter((l) => l.spk).map((l) => [l.n, l.spk]));
		map.set(line.n, spk);
		changed = meeting.relabel(id, s, map);
		if (!changed) { meeting.rewrite(id, s); meeting.save(id); } // already on that speaker: only the pin is new
		if (old && old !== spk && !s.lines.some((l) => l.spk === old) && !Object.values(s.alias).includes(old)) { // nothing is left of that speaker
			if (s.names[old]) emptied = { name: s.names[old], profile: Boolean(meeting.voices?.d.people[keyOf(s.names[old])]?.profiles.some((p) => p.meeting === id)) };
			delete s.names[old]; delete s.auto[old]; delete s.rejected[old]; delete s.namedAt[old]; meeting.save(id);
		}
		meeting.learn(id, s); meeting.identify(id, s);
		meeting.fire('relabel', id);
		meeting.emit(s, { t: 'speakers', speakers: meeting.speakers(s) });
		similar = similarLines(meeting, s, meeting.root(s, spk), { from, to, skip: line.n });
	} else if (act.action === 'lines') { // several lines to one speaker (the "move similar" sheet)
		const spk = meeting.root(s, spkIn(act.spk));
		const ns = Array.isArray(act.ns) ? [...new Set(act.ns.map(Number))] : [];
		if (!ns.length || ns.length > 500) throw fail(400, 'give 1 to 500 lines');
		const ls = ns.map((n) => inside.find((l) => l.n === n));
		if (ls.some((l) => !l)) throw fail(404, 'no such line in this meeting');
		if (ls.some((l) => l.img)) throw fail(400, 'a screenshot has no speaker');
		const olds = new Set(ls.map((l) => l.spk).filter(Boolean));
		for (const l of ls) { l.pin = true; delete l.unsure; delete l.guess; }
		const map = new Map(s.lines.filter((l) => l.spk).map((l) => [l.n, l.spk]));
		for (const l of ls) map.set(l.n, spk);
		changed = meeting.relabel(id, s, map);
		if (!changed) { meeting.rewrite(id, s); meeting.save(id); }
		for (const old of olds) if (old !== spk && !s.lines.some((l) => l.spk === old) && !Object.values(s.alias).includes(old)) { delete s.names[old]; delete s.auto[old]; delete s.rejected[old]; delete s.namedAt[old]; meeting.save(id); }
		meeting.learn(id, s); meeting.identify(id, s);
		meeting.fire('relabel', id);
		meeting.emit(s, { t: 'speakers', speakers: meeting.speakers(s) });
	} else throw fail(400, 'unknown action');
	return { changed, undo: keepUndo(s, sn, mid), merged, emptied, ...(similar ? { similar } : {}) };
}
// valid only while nothing else changed this chat's speakers (rev counts every rename, relabel, regroup and edit)
function keepUndo(s, sn, mid) {
	s.rev = (s.rev || 0) + 1;
	const token = randomBytes(6).toString('hex');
	(s.undo ||= []).push({ token, sn, mid, rev: s.rev }); if (s.undo.length > UNDO_KEEP) s.undo.shift();
	return token;
}

/* lines of this stretch that sound more like speaker `spk` than like the speaker they show now (Unclear lines: than like their
   guess), best first: [{n, at, who, text, score}] (score = how much closer, cosine). Only lines with a fingerprint, not pinned. */
const SIMILAR_MIN = 0.05; // a line only a hair closer to the new speaker is not offered (the sheet ticks every offer)
export function similarLines(meeting, s, spk, { from = 0, to = Infinity, skip = null, max = 12 } = {}) {
	const E = (l) => s.embs.get(l.n);
	const models = voiceModels(s.lines.filter((l) => l.spk && E(l)?.emb && (l.pin || E(l).dur >= TUNE.NEW_S)).map((l) => [meeting.root(s, l.spk), l.n, E(l).emb]));
	if (!models.has(spk)) return [];
	const out = [];
	for (const l of s.lines.slice(from, to)) {
		const e = E(l)?.emb, own = l.spk ? meeting.root(s, l.spk) : l.guess ? meeting.root(s, l.guess) : null;
		if (!e || l.pin || l.img || l.n === skip || own === spk) continue;
		const there = models.sim(spk, e, l.n), here = own !== null && models.has(own) ? models.sim(own, e, l.n) : -1;
		if (there >= TUNE.CONF_T && there - here >= SIMILAR_MIN) out.push({ n: l.n, at: l.at, who: l.who, text: l.text, score: Math.round((there - here) * 100) / 100 });
	}
	return out.sort((a, b) => b.score - a.score).slice(0, max);
}

/* one speaker who is really two people: its lines (this stretch) split in two by voice. The bigger group keeps the speaker; the
   other becomes a new one, its lines pinned (so later regroups keep the split). -> {changed, undo, split: {spk, name, lines, sample}} */
export async function splitSpeaker(meeting, id, spkIn, { from = 0, to = Infinity, mid = null } = {}) {
	const s = meeting.get(id), inside = s.lines.slice(from, to), spk = Number(spkIn);
	if (!Number.isInteger(spk) || !inside.some((l) => l.spk === spk)) throw fail(404, 'no such speaker in this meeting');
	const E = (l) => s.embs.get(l.n);
	const mine = inside.filter((l) => l.spk === spk && !l.pin && E(l)?.emb), long = mine.filter((l) => E(l).dur >= TUNE.SHORT_S);
	if (long.length < 4) throw fail(400, 'too little speech from this speaker to split by voice');
	const rev = s.rev || 0;
	const res = await fetch(`${meeting.svc}/cluster`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000), body: JSON.stringify({ embs: long.map((l) => E(l).emb), threshold: TUNE.CLUSTER_T, n: 2 }) }).catch(() => null);
	if (!res?.ok) throw fail(502, 'the meeting speech service is not answering');
	const { labels } = await res.json();
	if (labels?.length !== long.length || new Set(labels).size < 2) throw fail(409, 'these lines sound like one voice: nothing to split');
	if ((s.rev || 0) !== rev) throw fail(409, 'the speakers changed meanwhile: try again');
	const count = (g) => labels.filter((x) => x === g).length, big = count(0) >= count(1) ? 0 : 1;
	const models = voiceModels(long.map((l, i) => [labels[i], l.n, E(l).emb]));
	const other = new Set(long.filter((_, i) => labels[i] !== big).map((l) => l.n));
	for (const l of mine) if (!long.includes(l) && models.sim(1 - big, E(l).emb) > models.sim(big, E(l).emb)) other.add(l.n); // short lines follow the nearer half
	const sn = snapshot(s), fresh = s.next++;
	const map = new Map(s.lines.filter((l) => l.spk).map((l) => [l.n, l.spk]));
	for (const l of s.lines) if (other.has(l.n)) { map.set(l.n, fresh); l.pin = true; }
	const changed = meeting.relabel(id, s, map);
	meeting.learn(id, s); meeting.identify(id, s);
	meeting.fire('relabel', id);
	meeting.emit(s, { t: 'speakers', speakers: meeting.speakers(s) });
	const moved = s.lines.filter((l) => other.has(l.n));
	return { changed, undo: keepUndo(s, sn, mid), split: { spk: fresh, name: meeting.name(s, fresh), lines: moved.length, sample: moved.filter((l) => E(l).dur >= TUNE.NEW_S).slice(0, 3).map((l) => ({ n: l.n, text: l.text })) } };
}

// put back what an edit changed (the state as it was before it); false when that token is not known (restart, or too many edits since)
export function undoEdit(meeting, id, token, mid = null) {
	const s = meeting.get(id), i = (s.undo || []).findIndex((u) => u.token === token);
	if (i < 0 || s.undo[i].mid !== mid) return false;
	if (s.undo[i].rev !== (s.rev || 0)) { s.undo.length = i; return false; } // something changed the speakers since: undoing would wipe that too
	const { sn } = s.undo[i]; s.undo.length = i; // this edit and every later one are undone
	Object.assign(s, { names: sn.names, alias: sn.alias, auto: sn.auto, rejected: sn.rejected, namedAt: sn.namedAt, next: Math.max(sn.next, s.next) });
	const map = new Map(), unsure = new Set();
	sn.lines.forEach(([spk, pin, guess, un], k) => {
		const l = s.lines[k]; if (!l) return; if (pin) l.pin = true; else delete l.pin;
		if (spk) map.set(l.n, spk); else if (guess) { map.set(l.n, guess); unsure.add(l.n); }
		else if (un && !l.unsure) { delete l.spk; delete l.guess; l.unsure = true; l.who = UNCLEAR; } // Unclear with no guess (a voice with no fingerprint): relabel() has no speaker to give it
	});
	for (const l of s.lines.slice(sn.lines.length)) if (l.spk) map.set(l.n, l.spk); else if (l.unsure && l.guess) { map.set(l.n, l.guess); unsure.add(l.n); }
	meeting.relabel(id, s, map, unsure);
	meeting.rewrite(id, s); meeting.save(id); // pins may have changed with no line moving
	meeting.learn(id, s); meeting.identify(id, s);
	s.rev = (s.rev || 0) + 1;
	meeting.fire('relabel', id);
	meeting.emit(s, { t: 'speakers', speakers: meeting.speakers(s) });
	return true;
}
