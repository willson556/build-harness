// Names from known voices (lib/voices.mjs + lib/meeting.mjs identify/learn): a name given in one meeting is recognised in the
// next; sure vs likely ("Ana?"); confirming learns, correcting turns the match down; one name per speaker; names he gave win;
// forget sticks; reload keeps it all. A fake meeting-svc answers the fingerprint named in the body. `node app/test/meeting-voices.test.mjs`.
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
	// two people who both sound much like A (a narrow channel, or just alike; 0.74 to each other: two people in one of Ben's meetings scored at most 0.70, one person's halves 0.87+, 2026-12-17), and one between A and E
	X: [1, 0, 0, 0, 0.6, 0, 0, 0], Y: [1, 0, 0, 0, 0, 0.6, 0, 0], E: [0, 0, 0, 0, 0, 0, 0, 1], F: [1, 0, 0, 0, 0, 0, 0, 0.45] };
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
const dir = mkdtempSync(path.join(tmpdir(), 'meeting-voices-'));
const vfile = path.join(dir, 'voices.json');
let voices = new Voices(vfile);
let m = new Meeting({ dir, svc: `http://127.0.0.1:${svc.address().port}`, voices });
const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const say = (id, who, dur = 3) => m.hear(id, Buffer.from(JSON.stringify({ who, dur, text: `${who} talks` })), { src: 'mic', at: clock() });
const spkOf = (id, who) => m.get(id).lines.findLast((l) => l.text === `${who} talks`)?.spk;
const whoOf = (id, who) => m.get(id).lines.findLast((l) => l.text === `${who} talks`)?.who;

console.log('-- meeting 1: name A "Ana"; learned once there is enough speech');
for (const w of ['A', 'B', 'A']) await say(ids[0], w);
await m.rename(ids[0], spkOf(ids[0], 'A'), 'Ana');
check('6 s of Ana is not enough to keep', voices.list().map((v) => v.name), []);
await say(ids[0], 'A'); await m.regroup(ids[0]);
check('9 s: kept', voices.list().map((v) => [v.name, v.meetings]), [['Ana', 1]]);
check('B not kept (never named)', voices.size, 1);

console.log('-- meeting 2: A recognised, plainly (sure)');
await say(ids[1], 'B'); await say(ids[1], 'A'); await say(ids[1], 'A');
check('under MATCH_S: still Speaker N', whoOf(ids[1], 'A'), `Speaker ${spkOf(ids[1], 'A')}`);
await say(ids[1], 'A');
check('A is Ana', whoOf(ids[1], 'A'), 'Ana');
check('earlier A lines relabelled too', m.get(ids[1]).lines.filter((l) => l.text === 'A talks').map((l) => l.who), ['Ana', 'Ana', 'Ana']);
check('B stays Speaker N', whoOf(ids[1], 'B'), `Speaker ${spkOf(ids[1], 'B')}`);
const sp = m.speakers(m.get(ids[1])).find((x) => x.name === 'Ana');
check('speaker list says it is a sure guess', [sp.guess, sp.suggested], ['sure', 'Ana']);
check('a match is not learned', voices.list()[0].meetings, 1);
const brief = m.brief(ids[1], true);
check('Claude told about "?" names', brief.includes('ending in "?"'), true);

console.log('-- confirm: keeping the name learns it');
await m.rename(ids[1], spkOf(ids[1], 'A'), 'Ana');
check('confirmed -> learned from meeting 2 too', voices.list()[0].meetings, 2);
check('no longer a guess', m.speakers(m.get(ids[1])).find((x) => x.name === 'Ana').guess, undefined);

console.log('-- likely: shown with "?"');
VOICE.SURE = 0.999;
for (const w of ['A', 'A', 'A']) await say(ids[2], w);
check('likely match has a ?', whoOf(ids[2], 'A'), 'Ana?');
check('typed "Ana?" merges nothing and the name has no ?', [await m.rename(ids[2], spkOf(ids[2], 'A'), 'Ana?') >= 0, whoOf(ids[2], 'A')], [true, 'Ana']);
VOICE.SURE = 0.7;

console.log('-- correct a match: that speaker never gets Ana again; the right name is learned');
for (const w of ['A', 'A', 'A']) await say(ids[3], w);
check('matched', whoOf(ids[3], 'A'), 'Ana');
await m.rename(ids[3], spkOf(ids[3], 'A'), 'Bea');
await say(ids[3], 'A'); await m.regroup(ids[3]);
check('stays Bea', whoOf(ids[3], 'A'), 'Bea');
check('rejected kept', m.get(ids[3]).rejected[spkOf(ids[3], 'A')], ['ana']);
check('Bea learned (same voice, his word)', voices.list().map((v) => v.name), ['Ana', 'Bea']);
await m.rename(ids[3], spkOf(ids[3], 'A'), '');
check('name taken away: no match to Ana back (rejected), Bea learned from no meeting now', [whoOf(ids[3], 'A').startsWith('Speaker') || whoOf(ids[3], 'A') === 'Bea', voices.list().map((v) => v.name)], [true, ['Ana']]);

console.log('-- one name per speaker, and a name he gave wins');
for (const w of ['D', 'D', 'D']) await say(ids[4], w);
await m.rename(ids[4], spkOf(ids[4], 'D'), 'Ana'); // he says D is Ana (it is not, but his word goes)
for (const w of ['A', 'A', 'A']) await say(ids[4], w);
check('A not shown as Ana: the name is taken here', whoOf(ids[4], 'A') === 'Ana', false);
const two = new Set(m.get(ids[4]).lines.filter((l) => l.who === 'Ana').map((l) => l.spk));
check('only one speaker is Ana', two.size, 1);

console.log('-- merge by Speaker N still works; a voice-match name does not merge');
for (const w of ['B', 'B', 'C', 'C']) await say(ids[5], w);
const nb = spkOf(ids[5], 'B'), nc = spkOf(ids[5], 'C');
await m.rename(ids[5], nc, `Speaker ${nb}`);
check('C merged into B', spkOf(ids[5], 'C'), nb);

console.log('-- unsure stays Speaker N');
for (const w of ['X', 'Y', 'X', 'Y', 'X', 'Y']) await say(ids[6], w);
await m.regroup(ids[6], { final: true }); // live grouping puts look-alikes together; the End regroup splits them (a live one holds back a new speaker this close, 2026-12-07)
check('X and Y are two speakers', spkOf(ids[6], 'X') !== spkOf(ids[6], 'Y'), true);
check('two people who both sound like Ana: neither gets the name', [whoOf(ids[6], 'X'), whoOf(ids[6], 'Y')].some((w) => w.startsWith('Ana')), false);
// teach a second voice close to Ana's, then A alone is too close to both to tell
for (const w of ['F', 'F', 'F']) await say(ids[7], w);
await m.rename(ids[7], spkOf(ids[7], 'F'), 'Fay');
check('Fay learned', voices.list().map((v) => v.name).includes('Fay'), true);
for (const w of ['A', 'A', 'A']) await say(ids[8], w);
const sp8 = m.speakers(m.get(ids[8])).find((x) => x.spk === spkOf(ids[8], 'A'));
check('known voices too alike: only a likely match, or none', sp8.guess !== 'sure', true);
await m.rename(ids[7], spkOf(ids[7], 'F'), '');
check('Fay untaught', voices.list().map((v) => v.name).includes('Fay'), false);

console.log('-- review fixes: merge into a guessed speaker by Speaker N; rejections survive renumbering');
const idg = '00000000-0000-4000-8000-0000000000a1';
for (const w of ['A', 'A', 'A', 'C', 'C', 'C']) await say(idg, w);
const ga = spkOf(idg, 'A'), gc = spkOf(idg, 'C');
check('A guessed as Ana', whoOf(idg, 'A'), 'Ana');
await m.rename(idg, gc, `Speaker ${ga}`);
check('C merged into the guessed speaker by its Speaker N', spkOf(idg, 'C'), ga);
const idr = '00000000-0000-4000-8000-0000000000a2';
for (const w of ['A', 'A', 'A']) await say(idr, w);
const ra = spkOf(idr, 'A');
await m.rename(idr, ra, ''); // "not Ana"
const sr = m.get(idr);
check('rejected on its number', sr.rejected[ra], ['ana']);
// two of A's three lines under another number (as live grouping can leave them); the regroup joins them under that number
const aLines = sr.lines.filter((l) => l.spk === ra);
m.relabel(idr, sr, new Map(aLines.slice(1).map((l) => [l.n, 50])));
await m.regroup(idr);
check('renumbered by the regroup', spkOf(idr, 'A'), 50);
check('the rejection moved with the lines', sr.rejected[50], ['ana']);
check('not offered Ana again', whoOf(idr, 'A').startsWith('Ana'), false);

console.log('-- forget');
check('forget known', m.forgetVoice('ana'), true);
check('gone from the list', voices.list().map((v) => v.name), []);
check('meeting 2 still has his own name (he gave it)', whoOf(ids[1], 'A'), 'Ana');
await say(ids[1], 'A'); await m.regroup(ids[1]);
check('named before the forget: not learned back', voices.size, 0);
await m.rename(ids[1], spkOf(ids[1], 'A'), 'Ana Lee'); await m.rename(ids[1], spkOf(ids[1], 'A'), 'Ana');
check('named again after the forget: learned', voices.list().map((v) => v.name), ['Ana']);
check('forget, then retype the SAME name: learned again', [m.forgetVoice('Ana'), voices.size, (await m.rename(ids[1], spkOf(ids[1], 'A'), 'Ana')) >= 0, voices.list().map((v) => v.name)], [true, 0, true, ['Ana']]);

console.log('-- reload from disk');
voices = new Voices(vfile);
m = new Meeting({ dir, svc: `http://127.0.0.1:${svc.address().port}`, voices });
check('library kept', voices.list().map((v) => v.name), ['Ana']);
check('rejections kept', m.get(ids[3]).rejected[Object.keys(m.get(ids[3]).rejected)[0]], ['ana']);
check('file has 8-d profile vectors', JSON.parse(readFileSync(vfile, 'utf8')).people.ana.profiles[0].v.length, 8);
check('end learns too (no throw)', (await m.end(ids[1])).speakers.includes('Ana'), true);

svc.close(); rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
