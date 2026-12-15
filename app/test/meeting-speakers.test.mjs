// Meeting mode speakers (lib/meeting.mjs): live grouping by voice fingerprint, offline regroup with stable numbers, rename,
// merge (kept through later regroups), fallback without meeting-svc. A fake meeting-svc stands in: /utt answers the
// fingerprint named in the body, /cluster groups by nearest of the true voices. Plain node: `node app/test/meeting-speakers.test.mjs`.
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting } from '../lib/meeting.mjs';
// utterances from one source start at least ~1 s apart (lib/meeting.mjs drops a second upload within DUP_MS as a duplicate)
let tick = Date.now() - 500_000; const clock = () => (tick += 1000);

let failed = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`); };

// three voices, 8-d fingerprints: a base direction per voice plus a little noise
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const BASE = { A: [1, 0, 0, 0, 0.2, 0, 0, 0], B: [0, 1, 0, 0, 0, 0.2, 0, 0], C: [0, 0, 1, 0, 0, 0, 0.2, 0] };
const fp = (who) => unit(BASE[who].map((x) => x + rnd() * 0.3));
const truth = (e) => Object.keys(BASE).reduce((b, k) => (e.reduce((s, x, i) => s + x * BASE[k][i], 0) > e.reduce((s, x, i) => s + x * BASE[b][i], 0) ? k : b), 'A');

let svcUp = true;
const svc = http.createServer(async (req, res) => {
	let body = ''; for await (const c of req) body += c;
	if (!svcUp) { res.writeHead(503); return res.end('{}'); }
	res.setHeader('content-type', 'application/json');
	if (req.url.startsWith('/utt')) { const { who, dur, text } = JSON.parse(body); return res.end(JSON.stringify({ text, emb: fp(who), dur, ms: 1 })); }
	if (req.url === '/cluster') { const { embs } = JSON.parse(body); return res.end(JSON.stringify({ labels: embs.map((e) => 'ACBD'.indexOf(truth(e))) })); }
	res.writeHead(404); res.end('{}');
});
await new Promise((r) => svc.listen(0, '127.0.0.1', r));
const dir = mkdtempSync(path.join(tmpdir(), 'meeting-test-'));
const m = new Meeting({ dir, svc: `http://127.0.0.1:${svc.address().port}`, stt: async () => 'from voice-svc' });
const id = '00000000-0000-4000-8000-000000000001';
const events = []; m.listen(id, (ev) => events.push(ev));
const say = (who, dur = 3, text = `${who} talks`) => m.hear(id, Buffer.from(JSON.stringify({ who, dur, text })), { src: 'mic', at: clock() });

console.log('-- live grouping');
const order = ['A', 'A', 'B', 'A', 'C', 'B', 'C', 'A', 'B', 'C', 'C', 'A'];
const lines = [];
for (const w of order) lines.push(await say(w));
const byVoice = (ls) => { const g = {}; ls.forEach((l, i) => { (g[order[i]] ||= new Set()).add(l.spk); }); return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, [...v]])); };
check('each voice one speaker, numbered by first appearance', byVoice(lines), { A: [1], B: [2], C: [3] });
check('label', lines[2].who, 'Speaker 2');

console.log('-- short utterance never starts a speaker');
const short = await say('C', 0.8, 'ok');
check('short joins an existing speaker', [1, 2, 3].includes(short.spk), true);

console.log('-- regroup keeps numbers');
await m.regroup(id);
const s = m.get(id);
check('numbers unchanged after a regroup', byVoice(s.lines.slice(0, order.length)), { A: [1], B: [2], C: [3] });

console.log('-- rename');
await m.rename(id, 2, 'Bo');
check('renamed lines', s.lines.filter((l) => l.spk === 2).every((l) => l.who === 'Bo'), true);
check('file has the name', readFileSync(path.join(dir, `${id}.txt`), 'utf8').includes('] Bo: B talks'), true);
check('relabel event sent', events.some((e) => e.t === 'relabel' && e.changes.every((c) => c.who === 'Bo')), true);

console.log('-- merge by name survives a regroup');
await m.rename(id, 3, 'bo');
check('C lines now Bo (2)', s.lines.filter((l, i) => order[i] === 'C').every((l) => l.spk === 2 && l.who === 'Bo'), true);
await m.regroup(id);
check('still merged after regroup', s.lines.filter((l, i) => order[i] === 'C').every((l) => l.spk === 2), true);
check('A untouched', s.lines.filter((l, i) => order[i] === 'A').every((l) => l.spk === 1 && l.who === 'Speaker 1'), true);
check('speaker list', m.speakers(s).map((x) => x.name), ['Speaker 1', 'Bo']);

console.log('-- brief notes revised labels');
const first = m.brief(id, true);
check('intro carries the lines', first.includes('Bo: B talks'), true);
await say('A');
await m.rename(id, 1, 'Ann');
const next = m.brief(id, true);
check('revised note', next.includes('Speaker labels on some earlier lines were revised'), true);
check('new line under its new name', next.includes('Ann: A talks'), true);

console.log('-- reload from disk');
const m2 = new Meeting({ dir, svc: 'http://127.0.0.1:1' });
const s2 = m2.get(id);
check('names and merges kept', [s2.names, s2.alias], [{ 1: 'Ann', 2: 'Bo' }, { 3: 2 }]);
check('fingerprints kept', s2.embs.size, s.embs.size);

console.log('-- the same utterance uploaded twice (two capture pipelines) is taken once');
const t0 = Date.now(), before = s.lines.length;
const one = await m.hear(id, Buffer.from(JSON.stringify({ who: 'B', dur: 3, text: 'twice' })), { src: 'mic', at: t0 });
const two = await m.hear(id, Buffer.from(JSON.stringify({ who: 'B', dur: 3, text: 'twice' })), { src: 'mic', at: t0 + 12 });
check('second copy dropped', [Boolean(one), two], [true, null]);
check('one line added', s.lines.length - before, 1);
const tab = await m.hear(id, Buffer.from(JSON.stringify({ who: 'B', dur: 3, text: 'call side' })), { src: 'tab', at: t0 + 12 });
check('the other source at the same moment is kept', Boolean(tab), true);
const later = await m.hear(id, Buffer.from(JSON.stringify({ who: 'B', dur: 3, text: 'next' })), { src: 'mic', at: t0 + 1500 });
check('the next utterance is kept', Boolean(later), true);
const noAt1 = await m.hear(id, Buffer.from(JSON.stringify({ who: 'B', dur: 3, text: 'no time 1' })), { src: 'mic', at: null });
const noAt2 = await m.hear(id, Buffer.from(JSON.stringify({ who: 'B', dur: 3, text: 'no time 2' })), { src: 'mic', at: '' });
check('uploads without a time are never dropped', [Boolean(noAt1), Boolean(noAt2)], [true, true]);

console.log('-- without meeting-svc');
svcUp = false;
const fb = await say('A');
check('fallback line', [fb.who, fb.text, fb.spk ?? null], ['Me', 'from voice-svc', null]);

console.log('-- a failed clip is forgotten, so the panel\'s retry of it is taken; failures are logged');
const logs = [];
const mf = new Meeting({ dir, svc: `http://127.0.0.1:${svc.address().port}`, stt: async () => { throw Object.assign(new Error('voice-svc down'), { status: 503 }); } });
mf.log = (x) => logs.push(x);
const idf = '00000000-0000-4000-8000-000000000003', tf = Date.now() - 1000;
const clip = () => mf.hear(idf, Buffer.from(JSON.stringify({ who: 'A', dur: 3, text: 'retried' })), { src: 'mic', at: tf });
let thrown = null; try { await clip(); } catch (e) { thrown = e.status; }
check('both services down: the upload fails', thrown, 503);
check('logged with both reasons', logs.some((x) => /meeting-svc failed \(HTTP 503\) and voice-svc too/.test(x)), true);
svcUp = true;
const retried = await clip();
check('the retry with the same time is transcribed', retried?.text, 'retried');
check('a second copy after that is still a duplicate', await clip(), null);
svcUp = false; logs.length = 0;
m.log = (x) => logs.push(x);
await say('A');
check('a fallback is logged', logs.some((x) => /meeting-svc failed \(HTTP 503\), voice-svc text used/.test(x)), true);
svcUp = true;

console.log('-- clips under NEW_S never start a speaker or form a group of their own');
const id4 = '00000000-0000-4000-8000-000000000004';
BASE.D = [0, 0, 0, 1, 0, 0, 0, 0.2];
const say4 = (who, dur) => m.hear(id4, Buffer.from(JSON.stringify({ who, dur, text: `${who} ${dur}` })), { src: 'mic', at: clock() });
for (let i = 0; i < 4; i++) await say4('A', 4);
const d2 = await say4('D', 2.5);
check('a 2.5 s clip of a new voice: nearest speaker as its guess, shown as Unclear (2026-12-07)', [d2.spk ?? null, d2.guess, d2.who], [null, 1, 'Unclear']);
const d4 = await say4('D', 4);
check('a 4 s clip of that voice starts one', d4.spk, 2);
await say4('D', 4);
await m.regroup(id4);
const s4 = m.get(id4);
check('after a regroup the short clip follows its voice', s4.lines.find((l) => l.n === d2.n).spk, 2);
check('two speakers in all', [...new Set(s4.lines.map((l) => l.spk))].sort(), [1, 2]);
delete BASE.D;

console.log('-- end');
svcUp = true;
const info = await m.end(id);
check('end info', [info.lines, info.speakers], [s.lines.length, ['Ann', 'Bo']]);
check('Claude not briefed after the end', m.brief(id, false), null);

svc.close(); rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
