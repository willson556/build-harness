// Diarization fixes (2026-12-07, docs/features/meeting.md "Diarization fixes"): one line per voice when meeting-svc finds several
// in a clip, overlap marks, Unclear lines (best guess kept), the headcount reaching /cluster, hysteresis on live regroups, moving
// an Unclear line, "also move these" (similar + lines), split speaker, undo of all that, re-transcribing a split clip.
// A fake meeting-svc stands in: /utt answers what the body names (text, emb or voice, parts), /cluster groups by nearest true voice.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting, UNCLEAR, TUNE } from '../lib/meeting.mjs';
import { mergeAlike } from '../lib/meeting-merge.mjs';
import { editSpeakers, undoEdit, splitSpeaker, similarLines } from '../lib/meeting-edit.mjs';
import { AudioStore, Retranscriber } from '../lib/meeting-audio.mjs';
import { MeetingRecords } from '../lib/meeting-records.mjs';

const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
const BASE = { A: [1, 0, 0, 0, 0, 0], B: [0, 1, 0, 0, 0, 0], C: [0, 0, 1, 0, 0, 0] };
const fp = (w) => unit(BASE[w].map((x) => x + rnd() * 0.12));
const mix = (a, b, wa) => unit(BASE[a].map((x, i) => wa * x + (1 - wa) * BASE[b][i]));
const truth = (e) => Object.keys(BASE).reduce((b, k) => (e.reduce((s, x, i) => s + x * BASE[k][i], 0) > e.reduce((s, x, i) => s + x * BASE[b][i], 0) ? k : b), 'A');

async function fakeSvc() {
	const seen = [];
	const srv = http.createServer(async (req, res) => {
		let body = ''; for await (const c of req) body += c;
		res.setHeader('content-type', 'application/json');
		if (req.url.startsWith('/utt')) {
			let j; try { j = JSON.parse(body); } catch { j = { text: 'again', who: 'A', dur: 4 }; } // a kept clip (re-transcribe): see `next`
			if (srv.next) j = srv.next;
			const parts = j.parts?.map((p) => ({ ...p, emb: p.who ? fp(p.who) : null }));
			return res.end(JSON.stringify({ text: j.text, emb: j.emb || fp(j.who || 'A'), dur: j.dur ?? 4, ms: 1, ...(parts ? { parts } : {}) }));
		}
		if (req.url === '/cluster') { const j = JSON.parse(body); seen.push(j); let a = 0; return res.end(JSON.stringify({ labels: j.embs.map((e) => { const k = 'ABC'.indexOf(truth(e)); return srv.splitA && k === 0 && a++ % 2 ? 3 : k; }) })); } // splitA: the clustering cuts A in two
		res.writeHead(404); res.end('{}');
	});
	await new Promise((r) => srv.listen(0, '127.0.0.1', r));
	return { srv, url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() };
}
let tick = Date.now() - 400_000; const clock = () => (tick += 1500);
const SID = '00000000-0000-4000-8000-0000000000d1';

test('a clip with two voices becomes two lines; same speaker twice is one line; a voice with no fingerprint is Unclear; overlap is marked', async () => {
	const svc = await fakeSvc(), dir = mkdtempSync(path.join(tmpdir(), 'diar-'));
	try {
		const m = new Meeting({ dir, svc: svc.url }); m.log = () => {};
		const say = (j) => m.hear(SID, Buffer.from(JSON.stringify(j)), { src: 'mic', at: clock() });
		for (const w of ['A', 'B', 'A', 'B']) await say({ text: `${w} alone`, who: w, dur: 5 });
		const s = m.get(SID), spkA = s.lines[0].spk, spkB = s.lines[1].spk;
		assert.notEqual(spkA, spkB);
		const at = tick + 1500;
		const first = await say({ text: 'A then B', who: 'A', dur: 9, parts: [
			{ start: 0, end: 4, text: 'A says this', voice: 0, who: 'A', secs: 4, overlap: false },
			{ start: 4.2, end: 8.5, text: 'and B answers', voice: 1, who: 'B', secs: 4, overlap: true }] });
		const two = s.lines.slice(-2);
		assert.equal(first.n, two[0].n, 'the first line is returned (the kept audio goes with it)');
		assert.deepEqual(two.map((l) => [l.text, l.spk, Boolean(l.ovl), l.part.of, l.part.i]), [['A says this', spkA, false, two[0].n, 0], ['and B answers', spkB, true, two[0].n, 1]]);
		assert.equal(two[1].at - two[0].at, 4200, 'each line starts where its voice does');
		assert.match(readFileSync(path.join(dir, `${SID}.txt`), 'utf8'), /\(overlapping\): and B answers/);
		// two voices meeting-svc told apart that are one speaker here: joined back into one line, whole-clip fingerprint
		const before = s.lines.length;
		await say({ text: 'A all along', who: 'A', dur: 8, parts: [{ start: 0, end: 3, text: 'A all', voice: 0, who: 'A', secs: 3 }, { start: 3, end: 8, text: 'along', voice: 1, who: 'A', secs: 4 }] });
		assert.equal(s.lines.length - before, 1); assert.equal(s.lines.at(-1).text, 'A all along'); assert.equal(s.lines.at(-1).spk, spkA); assert.equal(s.lines.at(-1).part, undefined);
		// a voice too short for a fingerprint: Unclear, its neighbour as the guess
		await say({ text: 'B long, then yes', who: 'B', dur: 6, parts: [{ start: 0, end: 5, text: 'B long', voice: 0, who: 'B', secs: 5 }, { start: 5.1, end: 5.6, text: 'yes', voice: 1, secs: 0.4 }] });
		const yes = s.lines.at(-1);
		assert.deepEqual([yes.text, yes.who, yes.spk, yes.unsure, yes.guess], ['yes', UNCLEAR, undefined, true, spkB]);
		assert.ok(!m.speakers(s).some((x) => x.name === UNCLEAR), 'Unclear is not a speaker');
		void at;
	} finally { svc.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Unclear after a regroup for a voice between two speakers; the headcount reaches /cluster; hysteresis holds a shown line until End', async () => {
	const svc = await fakeSvc(), dir = mkdtempSync(path.join(tmpdir(), 'diar-'));
	try {
		const m = new Meeting({ dir, svc: svc.url }); m.log = () => {};
		const add = (emb, dur = 5) => m.add(SID, { src: 'mic', text: 'x', at: clock(), emb, dur });
		for (let i = 0; i < 4; i++) { add(fp('A')); add(fp('B')); }
		const s = m.get(SID), [a, b] = [s.lines[0].spk, s.lines[1].spk];
		const mid = add(mix('A', 'B', 0.5));
		await m.regroup(SID);
		assert.equal(mid.unsure, true); assert.equal(mid.who, UNCLEAR); assert.ok([a, b].includes(mid.guess));
		m.setHeadcount(SID, 2); await s.grouping;
		assert.equal(svc.seen.at(-1).n, 2, 'the headcount is sent as n');
		assert.equal(JSON.parse(readFileSync(path.join(dir, `${SID}.json`), 'utf8')).headcount, 2);
		m.setHeadcount(SID, 0); await s.grouping;
		assert.equal(svc.seen.at(-1).n, undefined, '0: the voices decide');
		// a line shown as B whose voice is only a little closer to A stays B in a live regroup, moves at End (a meeting of its own:
		// the in-between line above would pull it)
		const S2 = '00000000-0000-4000-8000-0000000000d2', add2 = (emb) => m.add(S2, { src: 'mic', text: 'y', at: clock(), emb, dur: 5 });
		for (let i = 0; i < 4; i++) { add2(fp('A')); add2(fp('B')); }
		const s2 = m.get(S2), [a2, b2] = [s2.lines[0].spk, s2.lines[1].spk];
		const lean = add2(mix('A', 'B', 0.52));
		const l = s2.lines.find((x) => x.n === lean.n); delete l.unsure; delete l.guess; l.spk = b2; l.who = m.name(s2, b2);
		await m.regroup(S2);
		assert.equal(l.spk ?? l.guess, b2, 'held');
		await m.regroup(S2, { final: true });
		assert.equal(l.spk ?? l.guess, a2, 'End: best speaker');
	} finally { svc.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('moving an Unclear line, "also move these", split speaker, and undo', async () => {
	const svc = await fakeSvc(), dir = mkdtempSync(path.join(tmpdir(), 'diar-'));
	try {
		const m = new Meeting({ dir, svc: svc.url }); m.log = () => {};
		const add = (emb, dur = 5) => m.add(SID, { src: 'mic', text: `t${tick}`, at: clock(), emb, dur });
		for (let i = 0; i < 4; i++) { add(fp('A')); add(fp('B')); }
		const s = m.get(SID), [a, b] = [s.lines[0].spk, s.lines[1].spk];
		// three lines of A wrongly on B (as a mislabel would leave them), one Unclear between
		const wrong = [add(fp('A')), add(fp('A')), add(fp('A'))];
		for (const w of wrong) { const l = s.lines.find((x) => x.n === w.n); l.spk = b; l.who = m.name(s, b); }
		const u = add(mix('A', 'B', 0.5)); await m.regroup(SID);
		for (const w of wrong) { const l = s.lines.find((x) => x.n === w.n); delete l.unsure; delete l.guess; l.spk = b; l.who = m.name(s, b); } // keep them wrong for the test
		const unl = s.lines.find((x) => x.n === u.n); unl.unsure = true; unl.guess = b; delete unl.spk; unl.who = UNCLEAR;
		const r0 = editSpeakers(m, SID, { action: 'line', n: unl.n, spk: a });
		assert.deepEqual([unl.spk, unl.unsure, unl.guess, unl.pin, unl.who], [a, undefined, undefined, true, 'Speaker ' + a]);
		assert.equal(undoEdit(m, SID, r0.undo), true);
		assert.deepEqual([unl.spk, unl.unsure, unl.guess, unl.who, unl.pin], [undefined, true, b, UNCLEAR, undefined], 'undo: Unclear again, same guess');
		const r1 = editSpeakers(m, SID, { action: 'line', n: unl.n, spk: a });
		assert.deepEqual(r1.similar.map((x) => x.n).sort(), wrong.map((w) => w.n).sort(), 'the A lines on B are offered');
		assert.ok(similarLines(m, s, a).every((x) => x.score >= 0));
		const r2 = editSpeakers(m, SID, { action: 'lines', ns: r1.similar.map((x) => x.n), spk: a });
		assert.ok(wrong.every((w) => s.lines.find((x) => x.n === w.n).spk === a && s.lines.find((x) => x.n === w.n).pin));
		assert.throws(() => editSpeakers(m, SID, { action: 'lines', ns: [], spk: a }), { status: 400 });
		assert.throws(() => editSpeakers(m, SID, { action: 'lines', ns: [99999], spk: a }), { status: 404 });
		assert.equal(undoEdit(m, SID, r2.undo), true);
		assert.ok(wrong.every((w) => s.lines.find((x) => x.n === w.n).spk === b && !s.lines.find((x) => x.n === w.n).pin), 'undo: back on B, unpinned');
		// split: B now holds B's voice and three of A's: cut in two, the smaller half becomes a new speaker, pinned
		const r3 = await splitSpeaker(m, SID, b);
		assert.equal(r3.split.lines, 3); assert.ok(r3.split.spk > b);
		assert.ok(wrong.every((w) => s.lines.find((x) => x.n === w.n).spk === r3.split.spk && s.lines.find((x) => x.n === w.n).pin));
		assert.equal(svc.seen.at(-1).n, 2);
		await assert.rejects(splitSpeaker(m, SID, 999), { status: 404 });
		assert.equal(undoEdit(m, SID, r3.undo), true);
		assert.ok(wrong.every((w) => s.lines.find((x) => x.n === w.n).spk === b));
	} finally { svc.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('re-transcribing a clip that was split by voice gives each line the new words of its own stretch', async () => {
	const svc = await fakeSvc(), dir = mkdtempSync(path.join(tmpdir(), 'diar-'));
	const wav = (secs = 2) => { const n = 16000 * secs, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), 44 + i * 2); return b; };
	try {
		const audio = new AudioStore({ dir, cmd: 'false', log: { warn() {} } });
		const m = new Meeting({ dir, svc: svc.url, audio, keepDefault: () => true }); m.log = () => {};
		const records = new MeetingRecords({ dir, meeting: m, info: () => ({ title: 'Split', project: 'p' }), gapMs: 60_000, renderMs: 3_600_000, relabelMs: 3_600_000, log: { warn() {} } });
		await records.init();
		const at = Date.now() - 60_000;
		for (const [i, w] of ['A', 'B', 'A', 'B'].entries()) { svc.srv.next = { text: `${w} alone`, who: w, dur: 5 }; await m.hear(SID, wav(), { src: 'mic', at: at + i * 3000 }); }
		svc.srv.next = { text: 'A then B', who: 'A', dur: 9, parts: [{ start: 0, end: 4, text: 'A says', voice: 0, who: 'A', secs: 4 }, { start: 4.2, end: 8.5, text: 'B answers', voice: 1, who: 'B', secs: 4 }] };
		await m.hear(SID, wav(), { src: 'mic', at: at + 13000 });
		await audio.idle(); await new Promise((x) => setTimeout(x, 30)); await records.idle();
		const s = m.get(SID), [p0, p1] = s.lines.slice(-2);
		assert.equal(p1.part.of, p0.n);
		await records.close(SID); await records.idle();
		const [r] = await records.list();
		svc.srv.next = { text: 'whole new', who: 'A', dur: 9, parts: [{ start: 0.1, end: 3.9, text: 'A said', voice: 0, who: 'A', secs: 4 }, { start: 4.3, end: 8.4, text: 'B replied', voice: 1, who: 'B', secs: 4 }] };
		const rt = new Retranscriber({ meeting: m, records, audio, svc: svc.url });
		await rt.start(r.mid); while (rt.running(r.mid)) await new Promise((x) => setTimeout(x, 10));
		assert.deepEqual([p0.text, p1.text], ['A said', 'B replied']);
		svc.srv.next = { text: 'one piece now', who: 'A', dur: 9 }; // one voice this time: which line each word belongs to is unknown, so the words stay
		await rt.start(r.mid); while (rt.running(r.mid)) await new Promise((x) => setTimeout(x, 10));
		assert.deepEqual([p0.text, p1.text], ['A said', 'B replied']);
		await records.idle();
	} finally { svc.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('review fixes: End still regroups after a failed regroup; undo keeps an Unclear line with no guess; a headcount opens new speakers at once', async () => {
	const svc = await fakeSvc(), dir = mkdtempSync(path.join(tmpdir(), 'diar-'));
	try {
		const m = new Meeting({ dir, svc: svc.url }); m.log = () => {};
		const add = (emb, dur = 5) => m.add(SID, { src: 'mic', text: `t${tick}`, at: clock(), emb, dur });
		for (let i = 0; i < 4; i++) { add(fp('A')); add(fp('B')); }
		const s = m.get(SID);
		// a running regroup that fails must not swallow the final one
		if (s.grouping) await s.grouping; // the one the adds started
		let release; s.grouping = new Promise((_, rej) => { release = () => rej(new Error('svc down')); }).finally(() => { s.grouping = null; });
		s.grouping.catch(() => {});
		const before = svc.seen.length, fin = m.regroup(SID, { final: true });
		release(); await fin;
		assert.equal(svc.seen.length, before + 1, 'the final regroup ran after the failed one');
		// a voice with no fingerprint and no neighbour to guess: Unclear with no guess; moved by hand, then undone
		const lone = m.add(SID, { src: 'mic', text: 'hm', at: clock(), unsure: true });
		assert.deepEqual([lone.who, lone.guess, lone.unsure], [UNCLEAR, undefined, true]);
		const r = editSpeakers(m, SID, { action: 'line', n: lone.n, spk: s.lines[0].spk });
		const l = s.lines.find((x) => x.n === lone.n); assert.equal(l.spk, s.lines[0].spk);
		assert.equal(undoEdit(m, SID, r.undo), true);
		assert.deepEqual([l.spk, l.unsure, l.who, l.pin], [undefined, true, UNCLEAR, undefined]);
		// a third voice with only two lines: a live regroup holds it back; giving a headcount of 3 lets it in now
		add(fp('C')); add(fp('C'));
		const cLines = s.lines.slice(-2);
		for (const c of cLines) { c.spk = s.lines[0].spk; c.who = m.name(s, c.spk); delete c.unsure; delete c.guess; } // as if live had put them on A
		await m.regroup(SID);
		assert.ok(cLines.every((c) => (c.spk ?? c.guess) === s.lines[0].spk), 'held back live');
		m.setHeadcount(SID, 3); await s.grouping;
		const spkC = cLines[0].spk ?? cLines[0].guess;
		assert.ok(spkC !== s.lines[0].spk && spkC !== s.lines[1].spk, 'a speaker of its own after the headcount');
	} finally { svc.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('one person cut in two by the clustering is joined back (MERGE_T); two different voices are not; a headcount keeps the clustering as is', async () => {
	// the pure step: groups 0 and 1 are one voice, group 2 another
	const a = [1, 0, 0], a2 = unit([0.95, 0.2, 0]), b = [0, 1, 0];
	assert.deepEqual(mergeAlike([0, 1, 2], [a, a2, b], TUNE.MERGE_T), [0, 0, 2]);
	assert.deepEqual(mergeAlike([0, 1], [a, b], TUNE.MERGE_T), [0, 1], 'different voices stay apart');
	assert.deepEqual(mergeAlike([], [], TUNE.MERGE_T), []);
	assert.deepEqual(mergeAlike([0, 1, 2], [a, a2, b], TUNE.MERGE_T, ['Ana', 'Bob', null]), [0, 1, 2], 'two speakers he named differently stay apart');
	assert.deepEqual(mergeAlike([0, 1, 2], [a, a2, b], TUNE.MERGE_T, ['Ana', null, null]), [0, 0, 2], 'a named one takes in an unnamed look-alike');
	const svc = await fakeSvc(), dir = mkdtempSync(path.join(tmpdir(), 'diar-'));
	svc.srv.splitA = true;
	try {
		const m = new Meeting({ dir, svc: svc.url }); m.log = () => {};
		const add = (w) => m.add(SID, { src: 'mic', text: `t${tick}`, at: clock(), emb: fp(w), dur: 5 });
		for (let i = 0; i < 5; i++) { add('A'); add('B'); }
		const s = m.get(SID);
		if (s.grouping) await s.grouping;
		await m.regroup(SID, { final: true });
		const spkOf = (w) => new Set(s.lines.filter((l) => truth(l.emb || s.embs.get(l.n).emb) === w).map((l) => l.spk ?? l.guess));
		assert.equal(spkOf('A').size, 1, 'A is one speaker again');
		assert.equal(spkOf('B').size, 1);
		assert.notDeepEqual([...spkOf('A')], [...spkOf('B')]);
		assert.equal(m.speakers(s).length, 2);
		// with a headcount the clustering's own groups stand (he said how many people there are)
		m.setHeadcount(SID, 3); await s.grouping; await m.regroup(SID, { final: true });
		assert.equal(spkOf('A').size, 2, 'the headcount decides, no merge');
	} finally { svc.close(); rmSync(dir, { recursive: true, force: true }); }
});
