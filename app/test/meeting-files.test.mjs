// A torn line in a meeting's .jsonl must not wipe the transcript on the next rewrite (architecture review, 2026-11-25)
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os'; import path from 'node:path';
import { Meeting, putFile } from '../lib/meeting.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'mfiles-'));
const ln = (n) => JSON.stringify({ n, at: Date.now(), src: 'mic', who: 'You', text: `line ${n}`, spk: 1 });
writeFileSync(path.join(dir, 'm1.jsonl'), [ln(0), ln(1), ln(2), '{"n":3,"text":"cut sho'].join('\n'));
const m = new Meeting({ dir });
const s = m.get('m1');
assert.equal(s.lines.length, 3, 'good lines survive one bad line');
assert.ok(existsSync(path.join(dir, 'm1.jsonl.corrupt')), 'the original is kept aside');
const l = m.add('m1', { src: 'mic', who: 'You', text: 'new line' });
assert.equal(l.n, 3, 'numbering continues after the last good line');
assert.equal(readFileSync(path.join(dir, 'm1.jsonl'), 'utf8').split('\n').filter(Boolean).length, 4, 'append landed on its own line');
m.relabel('m1', s, new Map([[0, 2]]));
const back = readFileSync(path.join(dir, 'm1.jsonl'), 'utf8').split('\n').filter(Boolean);
assert.equal(back.length, 4, 'the rewrite holds every line that was loaded plus the new one');
assert.equal(JSON.parse(back[0]).spk, 2);
// a rewrite from a state smaller than what was loaded is refused
s.lines.length = 1; s.loaded = 4;
const before = readFileSync(path.join(dir, 'm1.jsonl'), 'utf8');
m.relabel('m1', s, new Map([[0, 3]]));
assert.equal(readFileSync(path.join(dir, 'm1.jsonl'), 'utf8'), before, 'shrinking rewrite refused');
// no temp files left behind
putFile(path.join(dir, 'x.json'), '{}'); assert.ok(!readdirSync(dir).some((f) => f.endsWith('.tmp')));
console.log('meeting-files ok');
