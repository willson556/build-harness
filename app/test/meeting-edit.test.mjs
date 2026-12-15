// Editing speakers after the meeting (lib/meeting-edit.mjs): rename / merge / confirm / reject on a chat nobody has loaded, a moved line
// that survives regroups, the voice library learning from names given afterwards (and a moved fingerprint leaving the old voice),
// a rejected name never offered again, undo. A fake meeting-svc answers the fingerprint named in the body. `node app/test/meeting-edit.test.mjs`.
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting } from '../lib/meeting.mjs';
import { Voices } from '../lib/voices.mjs';
import { loadState, editSpeakers, undoEdit, peopleOf, cleanName, EVICT } from '../lib/meeting-edit.mjs';
let tick = Date.now() - 500_000; const clock = () => (tick += 1000);
let failed = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`); };
let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const BASE = { A: [1, 0, 0, 0, 0, 0], B: [0, 1, 0, 0, 0, 0], C: [0, 0, 1, 0, 0, 0], D: [0, 0, 0, 1, 0, 0] };
const fp = (who) => unit(BASE[who].map((x) => x + rnd() * 0.15));
const truth = (e) => Object.keys(BASE).reduce((b, k) => (e.reduce((s, x, i) => s + x * BASE[k][i], 0) > e.reduce((s, x, i) => s + x * BASE[b][i], 0) ? k : b), 'A');
const svc = http.createServer(async (req, res) => {
	let body = ''; for await (const c of req) body += c;
	res.setHeader('content-type', 'application/json');
	if (req.url.startsWith('/utt')) { const { who, dur, text } = JSON.parse(body); return res.end(JSON.stringify({ text, emb: fp(who), dur, ms: 1 })); }
	if (req.url === '/cluster') { const { embs } = JSON.parse(body); return res.end(JSON.stringify({ labels: embs.map((e) => Object.keys(BASE).indexOf(truth(e))) })); }
	res.writeHead(404); res.end('{}');
});
await new Promise((r) => svc.listen(0, '127.0.0.1', r));
const dir = mkdtempSync(path.join(tmpdir(), 'meeting-edit-'));
const vfile = path.join(dir, 'voices.json');
const voices = new Voices(vfile);
const mk = () => new Meeting({ dir, svc: `http://127.0.0.1:${svc.address().port}`, voices });
let m = mk();
const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const say = (id, who, n = 1) => { const t = `${who} talks ${n}`; return m.hear(id, Buffer.from(JSON.stringify({ who, dur: 3, text: t })), { src: 'mic', at: clock() }); };
const L = (id, who) => m.get(id).lines.filter((l) => l.text.startsWith(`${who} talks`));
const spkOf = (id, who) => L(id, who)[0].spk;

console.log('-- meeting 1, then a fresh Meeting (nothing loaded): rename afterwards teaches the voice library');
for (let i = 0; i < 4; i++) { await say(ids[0], 'A', i); await say(ids[0], 'B', i); }
await m.regroup(ids[0]);
const a1 = spkOf(ids[0], 'A'), b1 = spkOf(ids[0], 'B');
check('two speakers', m.speakers(m.get(ids[0])).length, 2);
m = mk();
check('not loaded', m.m.has(ids[0]), false);
await loadState(m, ids[0]);
check('loaded with its lines', m.get(ids[0]).lines.length, 8);
const r1 = editSpeakers(m, ids[0], { action: 'rename', spk: a1, name: 'Ana' }, { from: 0, to: 8 });
check('rename changed 4 lines', r1.changed, 4);
check('Ana learned from post-hoc naming', voices.list().map((v) => [v.name, v.meetings]), [['Ana', 1]]);
check('lines say Ana', L(ids[0], 'A').every((l) => l.who === 'Ana'), true);
check('written to disk', JSON.parse(JSON.stringify((await (async () => { const m2 = mk(); await loadState(m2, ids[0]); return m2.get(ids[0]).names; })()))), { [a1]: 'Ana' });
check('a speaker outside the stretch is a 404', (() => { try { editSpeakers(m, ids[0], { action: 'rename', spk: 99, name: 'x' }, { from: 0, to: 8 }); } catch (e) { return e.status; } })(), 404);
check('long names refused', (() => { try { cleanName('x'.repeat(41)); } catch (e) { return e.status; } })(), 400);
check('control characters refused', (() => { try { cleanName('a\u0007b'); } catch (e) { return e.status; } })(), 400);

console.log('-- meeting 2: a similar voice gets the name from identify()');
for (let i = 0; i < 4; i++) { await say(ids[1], 'A', i); await say(ids[1], 'C', i); }
check('A is Ana in a later meeting', L(ids[1], 'A').at(-1).who, 'Ana');
const a2 = spkOf(ids[1], 'A');

console.log('-- reject: "not Ana" is remembered');
const rj = editSpeakers(m, ids[1], { action: 'reject', spk: a2 }, { from: 0, to: 8 });
check('now Speaker N', L(ids[1], 'A').at(-1).who, `Speaker ${a2}`);
await say(ids[1], 'A', 9); await m.regroup(ids[1]);
check('still not Ana after more speech and a regroup', L(ids[1], 'A').at(-1).who, `Speaker ${a2}`);
check('rejected list', m.get(ids[1]).rejected[a2] ?? m.get(ids[1]).rejected[spkOf(ids[1], 'A')], ['ana']);
check('undo brings the match back', undoEdit(m, ids[1], rj.undo, null) && L(ids[1], 'A').at(-1).who, 'Ana');
const cC = spkOf(ids[1], 'C'), rC = editSpeakers(m, ids[1], { action: 'rename', spk: cC, name: 'Cee' }, { from: 0, to: 9, mid: 'm1' });
check('a token is bound to its meeting', undoEdit(m, ids[1], rC.undo, 'other'), false);
editSpeakers(m, ids[1], { action: 'rename', spk: cC, name: 'Dee' }, { from: 0, to: 9 }); // another change since
check('a later change makes the token stale (it would wipe that too)', undoEdit(m, ids[1], rC.undo, 'm1'), false);
check('and the later change is still there', L(ids[1], 'C')[0].who, 'Dee');
editSpeakers(m, ids[1], { action: 'rename', spk: cC, name: '' }, { from: 0, to: 9 });
check('unknown token', undoEdit(m, ids[1], 'nope', null), false);

console.log('-- confirm learns');
const cf = editSpeakers(m, ids[1], { action: 'confirm', spk: spkOf(ids[1], 'A') }, { from: 0, to: 9 });
check('Ana now has two meetings', voices.list().find((v) => v.name === 'Ana').meetings, 2);
check('confirm of a plain speaker is refused', (() => { try { editSpeakers(m, ids[1], { action: 'confirm', spk: spkOf(ids[1], 'C') }, { from: 0, to: 9 }); } catch (e) { return e.status; } })(), 400);
undoEdit(m, ids[1], cf.undo);
check('undo of the confirm: back to one meeting', voices.list().find((v) => v.name === 'Ana').meetings, 1);

console.log('-- merge');
const c2 = spkOf(ids[1], 'C');
const mg = editSpeakers(m, ids[1], { action: 'rename', spk: c2, name: 'Speaker ' + a2 }, { from: 0, to: 9 });
check('rename to another speaker merges', [mg.merged, m.speakers(m.get(ids[1])).length], ['Ana', 1]);
undoEdit(m, ids[1], mg.undo);
check('undo splits them again', m.speakers(m.get(ids[1])).length, 2);

console.log('-- one line moved: pinned across regroups, fingerprint moves between voices');
for (let i = 0; i < 4; i++) { await say(ids[2], 'A', i); await say(ids[2], 'B', i); }
const a3 = spkOf(ids[2], 'A'), b3 = spkOf(ids[2], 'B');
editSpeakers(m, ids[2], { action: 'rename', spk: a3, name: 'Ann' }, { from: 0, to: 8 });
editSpeakers(m, ids[2], { action: 'rename', spk: b3, name: 'Bob' }, { from: 0, to: 8 });
const secs = (key) => voices.d.people[key].profiles.find((p) => p.meeting === ids[2])?.secs;
check('both 12 s', [secs('ann'), secs('bob')], [12, 12]);
const mover = L(ids[2], 'B')[1];
const mv = editSpeakers(m, ids[2], { action: 'line', n: mover.n, spk: a3 }, { from: 0, to: 8 });
check('line is on Ann and pinned', [mover.spk, mover.who, mover.pin], [a3, 'Ann', true]);
check('Ann 15 s, Bob 9 s', [secs('ann'), secs('bob')], [15, 9]);
await m.regroup(ids[2]); await m.regroup(ids[2]);
check('after regroups the line is still Ann', [mover.spk, mover.who], [a3, 'Ann']);
check('the other B lines are still Bob', L(ids[2], 'B').filter((l) => l !== mover).every((l) => l.who === 'Bob'), true);
for (let i = 0; i < 6; i++) await say(ids[2], 'B', 20 + i); // enough new speech to trigger the live regroup too
check('pin saved in the transcript file', (await (async () => { const m2 = mk(); await loadState(m2, ids[2]); return m2.get(ids[2]).lines.find((l) => l.n === mover.n).pin; })()), true);
undoEdit(m, ids[2], mv.undo);
check('undo: back on Bob, unpinned', [mover.who, mover.pin], ['Bob', undefined]);
check('undo: voices back to 12 / 12... plus later speech', secs('ann'), 12);

console.log('-- one line to a new name, then the speaker list');
const nl = editSpeakers(m, ids[2], { action: 'line', n: L(ids[2], 'A')[0].n, name: 'Cy' }, { from: 0, to: 20 });
check('new speaker named Cy', L(ids[2], 'A')[0].who, 'Cy');
check('people list', peopleOf(m, m.get(ids[2]), 0, 20).map((p) => [p.name, p.lines]), [['Ann', 3], ['Bob', 10], ['Cy', 1]]);
undoEdit(m, ids[2], nl.undo);
check('undo removes the one-line speaker', peopleOf(m, m.get(ids[2]), 0, 20).map((p) => p.name), ['Ann', 'Bob']);
check('a screenshot cannot be reassigned', (() => { m.get(ids[2]).lines[0].img = 'x.png'; try { editSpeakers(m, ids[2], { action: 'line', n: m.get(ids[2]).lines[0].n, spk: b3 }, { from: 0, to: 20 }); } catch (e) { return e.status; } finally { delete m.get(ids[2]).lines[0].img; } })(), 400);
console.log('-- Speaker N only inside this meeting; the last line of a named speaker; eviction');
check('"Speaker 7" with no such speaker here is a 400', (() => { try { editSpeakers(m, ids[2], { action: 'line', n: L(ids[2], 'A')[0].n, name: 'Speaker 7' }, { from: 0, to: 20 }); } catch (e) { return e.status; } })(), 400);
check('no speaker 7 was made', m.get(ids[2]).next <= 7 || !m.speakers(m.get(ids[2])).some((x) => x.spk === 7), true);
const only = editSpeakers(m, ids[2], { action: 'line', n: L(ids[2], 'A')[0].n, name: 'Cy' }, { from: 0, to: 20 });
const lone = L(ids[2], 'A')[0];
const last = editSpeakers(m, ids[2], { action: 'line', n: lone.n, spk: b3 }, { from: 0, to: 20 });
check('Cy had one line: the answer says so', last.emptied, { name: 'Cy', profile: false });
const lone2 = [...L(ids[2], 'B'), ...L(ids[2], 'A')].find((l) => l.who === 'Ann');
const m3 = L(ids[2], 'A').filter((l) => l.who === 'Ann');
for (const l of m3.slice(0, -1)) editSpeakers(m, ids[2], { action: 'line', n: l.n, spk: b3 }, { from: 0, to: 20 });
const lastAnn = editSpeakers(m, ids[2], { action: 'line', n: m3.at(-1).n, spk: b3 }, { from: 0, to: 20 });
check('moving the last line of a named speaker says so (its profile went below LEARN_S earlier)', lastAnn.emptied, { name: 'Ann', profile: false });
check('Ann is gone from the voice library for this meeting', voices.d.people.ann?.profiles.some((p) => p.meeting === ids[2]) ?? false, false);
void only; void lone2;
const ev = mk(); EVICT.MS = 60;
await loadState(ev, ids[0]);
check('loaded for an edit', ev.m.has(ids[0]), true);
await new Promise((r) => setTimeout(r, 250));
check('evicted when idle', ev.m.has(ids[0]), false);
await loadState(ev, ids[0]); ev.listen(ids[0], () => {});
await new Promise((r) => setTimeout(r, 250));
check('kept while a page listens', ev.m.has(ids[0]), true);
svc.close();
console.log(failed ? `${failed} FAILED` : 'all passed'); process.exitCode = failed ? 1 : 0;
