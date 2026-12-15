// Spotting duplicates in the known voices (Ben, 2026-11-19: "consolidating voices" -> "spot duplicates"; lib/voices.mjs dups/merge/
// different): one voice under two names is offered as maybe the same person; people named in one meeting never are; "different
// people" sticks; merging keeps one name and the other becomes its alias. `node app/test/meeting-voice-dups.test.mjs`.
import http from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting } from '../lib/meeting.mjs';
import { Voices, VOICE } from '../lib/voices.mjs';
// utterances from one source start at least ~1 s apart (lib/meeting.mjs drops a second upload within DUP_MS as a duplicate)
let tick = Date.now() - 500_000; const clock = () => (tick += 1000);

let failed = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`); };

let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const BASE = { A: [1, 0, 0, 0, 0, 0, 0, 0], B: [0, 1, 0, 0, 0, 0, 0, 0], C: [0, 0, 1, 0, 0, 0, 0, 0], D: [0, 0, 0, 1, 0, 0, 0, 0],
	// two people who both sound much like A (a narrow channel, or just alike), and one between A and E
	X: [1, 0, 0, 0, 0.35, 0, 0, 0], Y: [1, 0, 0, 0, 0, 0.35, 0, 0], E: [0, 0, 0, 0, 0, 0, 0, 1], F: [1, 0, 0, 0, 0, 0, 0, 0.45] };
const fp = (who) => unit(BASE[who].map((x) => x + rnd() * 0.15));
const UB = Object.fromEntries(Object.entries(BASE).map(([k, v]) => [k, unit(v)]));
const truth = (e) => Object.keys(UB).reduce((b, k) => (e.reduce((s, x, i) => s + x * UB[k][i], 0) > e.reduce((s, x, i) => s + x * UB[b][i], 0) ? k : b), 'A');
const svc = http.createServer(async (req, res) => {
	let body = ''; for await (const c of req) body += c;
	res.setHeader('content-type', 'application/json');
	if (req.url.startsWith('/utt')) { const { who, dur, text } = JSON.parse(body); return res.end(JSON.stringify({ text, emb: fp(who), dur, ms: 1 })); }
	if (req.url === '/cluster') { const { embs } = JSON.parse(body); return res.end(JSON.stringify({ labels: embs.map((e) => Object.keys(BASE).indexOf(truth(e))) })); }
	res.writeHead(404); res.end('{}');
});
await new Promise((r) => svc.listen(0, '127.0.0.1', r));
const dir = mkdtempSync(path.join(tmpdir(), 'meeting-voice-dups-'));
const vfile = path.join(dir, 'voices.json');
let voices = new Voices(vfile);
let m = new Meeting({ dir, svc: `http://127.0.0.1:${svc.address().port}`, voices });
const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `00000000-0000-4000-8000-0000000000d${n}`);
const say = (id, who, dur = 3) => m.hear(id, Buffer.from(JSON.stringify({ who, dur, text: `${who} talks` })), { src: 'mic', at: clock() });
const spkOf = (id, who) => m.get(id).lines.findLast((l) => l.text === `${who} talks`)?.spk;
const whoOf = (id, who) => m.get(id).lines.findLast((l) => l.text === `${who} talks`)?.who;

console.log('-- the same voice under two names is spotted');
for (const w of ['A', 'A', 'A']) await say(ids[0], w);
await m.rename(ids[0], spkOf(ids[0], 'A'), 'Ana');
for (const w of ['A', 'A', 'A']) await say(ids[1], w);
check('matched in the next meeting', whoOf(ids[1], 'A'), 'Ana');
await m.rename(ids[1], spkOf(ids[1], 'A'), 'Ana Lee'); // he calls her by her full name there
check('two known people now', voices.list().map((v) => v.name), ['Ana', 'Ana Lee']);
const d = voices.dups();
check('offered as maybe the same person', d.map((x) => [x.a.name, x.b.name].sort()), [['Ana', 'Ana Lee']]);
check('with a score', d[0].score >= VOICE.DUP, true);

console.log('-- two people named in one meeting are never offered');
for (const w of ['X', 'Y', 'X', 'Y', 'X', 'Y']) await say(ids[2], w);
await m.regroup(ids[2], { final: true }); // look-alike voices split at End (a live regroup holds back a new speaker this close to one there, 2026-12-07)
await m.rename(ids[2], spkOf(ids[2], 'X'), 'Xia'); await m.rename(ids[2], spkOf(ids[2], 'Y'), 'Yan');
check('Xia and Yan both known', ['Xia', 'Yan'].every((n) => voices.list().some((v) => v.name === n)), true);
check('Xia/Yan not a pair (same meeting)', voices.dups().some((x) => [x.a.name, x.b.name].sort().join() === 'Xia,Yan'), false);

check('but each look-alike pairs with Ana', voices.dups().some((x) => [x.a.name, x.b.name].includes('Xia')), true);
m.forgetVoice('Xia'); m.forgetVoice('Yan'); // look-alikes of A also stop A being named Ana (the GAP rule): out of the way

console.log('-- "different people" sticks');
check('only the Ana pair left', voices.dups().map((x) => [x.a.name, x.b.name].sort().join()), ['Ana,Ana Lee']);
voices.different('Ana', 'Ana Lee');
check('no pairs left', voices.dups().length, 0);
voices.d.distinct = voices.d.distinct.filter((p) => p.join() !== 'ana,ana lee'); // take it back for the merge test

console.log('-- merge: keep Ana');
check('merged', m.mergeVoices('Ana', 'ana lee'), true);
check('one Ana with both meetings', voices.list().filter((v) => v.name.startsWith('Ana')).map((v) => [v.name, v.meetings]), [['Ana', 2]]);
check('alias kept', voices.canon('ana lee'), 'ana');
await say(ids[1], 'A'); await m.regroup(ids[1]); // meeting 2 still says "Ana Lee": teaches Ana, does not bring "Ana Lee" back
check('no Ana Lee again, name stays Ana', voices.list().filter((v) => v.name.startsWith('Ana')).map((v) => [v.name, v.meetings]), [['Ana', 2]]);
for (const w of ['A', 'A', 'A']) await say(ids[3], w);
check('a new meeting names A Ana', whoOf(ids[3], 'A'), 'Ana');
for (const w of ['A', 'A', 'A']) await say(ids[4], w);
await m.rename(ids[4], spkOf(ids[4], 'A'), ''); // "not Ana"
await m.rename(ids[1], spkOf(ids[1], 'A'), 'Ana Lee'); // a re-save in meeting 2 (alias) is fine
check('rejection by either name holds', whoOf(ids[4], 'A').startsWith('Ana'), false);
check('merge of unknown names refused', [m.mergeVoices('Ana', 'Nobody'), m.mergeVoices('Ana', 'Ana Lee')], [false, false]);

console.log('-- forget the kept name: a fresh start for both');
m.forgetVoice('Ana');
check('alias dropped', voices.canon('ana lee'), 'ana lee');
check('Ana gone', voices.list().some((v) => v.name.startsWith('Ana')), false);

console.log('-- review fixes: forgetting a merged person blocks both names; distinct pairs survive a merge; no dangling alias');
{
	const v = new Voices(path.join(dir, 'v2.json'));
	const e = (x) => unit(BASE[x]);
	v.sync('m1', { ana: { name: 'Ana', v: e('A'), secs: 9, namedAt: 1 } });
	v.sync('m2', { 'ana lee': { name: 'Ana Lee', v: e('A'), secs: 9, namedAt: 1 } });
	v.sync('m3', { bo: { name: 'Bo', v: e('B'), secs: 9, namedAt: 1 } });
	v.different('Ana Lee', 'Bo');
	v.merge('Ana', 'Ana Lee');
	check('different-from carried to the kept name', v.d.distinct, [['ana', 'bo']]);
	v.forget('Ana');
	v.sync('m2', { 'ana lee': { name: 'Ana Lee', v: e('A'), secs: 9, namedAt: 1 } }); // that old meeting re-saves
	check('the old second name does not bring the voice back', v.list().map((x) => x.name), ['Bo']);
	v.sync('m4', { 'ana lee': { name: 'Ana Lee', v: e('A'), secs: 9, namedAt: Date.now() + 1 } });
	check('named afresh later: learned on its own', v.list().map((x) => x.name), ['Ana Lee', 'Bo']);
	v.sync('m5', { cy: { name: 'Cy', v: e('C'), secs: 9, namedAt: Date.now() + 1 } });
	v.sync('m6', { 'cy b': { name: 'Cy B', v: e('C'), secs: 9, namedAt: Date.now() + 1 } });
	v.merge('Cy', 'Cy B');
	v.sync('m5', {}); v.sync('m6', {}); // both meetings take the name away: Cy is gone
	check('no alias left pointing at nobody', v.d.alias, {});
}

console.log('-- reload');
for (const [i, w, n] of [[5, 'C', 'Cy'], [6, 'D', 'Di']]) { for (let k = 0; k < 3; k++) await say(ids[i], w); await m.rename(ids[i], spkOf(ids[i], w), n); }
check('different works for any two known people', voices.different('Cy', 'Di'), true);
voices = new Voices(vfile);
check('distinct pairs kept', voices.d.distinct, [['cy', 'di']]);

svc.close(); rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
