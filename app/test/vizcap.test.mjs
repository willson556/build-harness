import test from 'node:test';
import assert from 'node:assert/strict';
import { Captions, brief, parseAnswer, sigOf } from '../lib/vizcap.mjs';

const T0 = 1_800_000_000_000;
const agent = (id, over = {}) => ({ id, title: 'Fix echo guard', cwd: '/w/build', state: 'running', working: true, lastAt: T0, thinking: { text: 'The test fails because the echo match is too strict' }, said: { text: 'Loosening the match.' },
	calls: [{ id: 'c1', kind: 'edit', tool: 'Edit', label: 'app/lib/voice.mjs', at: T0 - 1000 }, { id: 'c2', kind: 'command', tool: 'Bash', label: 'node --test', cmd: 'node', at: T0 - 500, open: true }],
	touches: [{ path: '/w/build/app/lib/voice.mjs', op: 'edit', at: T0 - 1000, lines: 12 }, { path: '/w/build/app/lib/chat.mjs', op: 'read', at: T0 - 3000 }, { path: '/etc/hosts', op: 'read', at: T0 - 9000 }], subagents: [], ...over });

test('brief: activity as text, with keys relative to the chat folder mapped back to real paths', () => {
	const b = brief(agent('a'), T0);
	assert.match(b.text, /"Fix echo guard" \(folder \/w\/build; working now\)/);
	assert.match(b.text, /Thinking: The test fails/); assert.match(b.text, /command \(running\): node --test/);
	assert.match(b.text, /- app\/lib : edit voice\.mjs, read chat\.mjs/); assert.match(b.text, /- app\/lib\/voice\.mjs : edit, 12 lines changed/);
	assert.equal(b.keys.folders.get('app/lib'), '/w/build/app/lib'); assert.equal(b.keys.folders.get('/etc'), '/etc'); assert.equal(b.keys.files.get('app/lib/voice.mjs'), '/w/build/app/lib/voice.mjs');
	assert.equal([...b.keys.files.keys()][0], 'app/lib/voice.mjs', 'a changed file comes before one only read');
	assert.equal(brief(agent('b', { calls: [], thinking: null, said: null }), T0).thin, true);
	assert.match(brief(agent('c', { working: false, state: 'idle', lastAt: T0 - 600_000 }), T0).text, /idle, last active 10 min ago/);
});

test('parseAnswer: plain JSON, fenced JSON, chatter around it; junk is null', () => {
	assert.deepEqual(parseAnswer('{"c1":{"now":"x"}}'), { c1: { now: 'x' } });
	assert.deepEqual(parseAnswer('```json\n{"c1":{"now":"x"}}\n```'), { c1: { now: 'x' } });
	assert.deepEqual(parseAnswer('Here you go: {"c1":{"now":"x"}} done'), { c1: { now: 'x' } });
	assert.equal(parseAnswer('no'), null); assert.equal(parseAnswer('[1]'), null); assert.equal(parseAnswer('{broken'), null);
});

test('Captions: one background call for a batch, captions attached on the next look, real paths as keys', async () => {
	let now = T0, asked = [];
	const caps = new Captions({ on: true, now: () => now, ask: async (prompt) => { asked.push(prompt); return JSON.stringify({ c1: { now: 'Fixing the echo guard after a failing test.', folders: { 'app/lib': 'Tuning the echo check', nope: 'x' }, files: { 'app/lib/voice.mjs': '"Loosened the match"', '../../etc/passwd': 'x' } } }); } });
	const a = agent('a'), p = caps.apply([a]);
	assert.equal(a.caption, undefined, 'the feed never waits'); assert.ok(p);
	assert.equal(caps.apply([agent('a')]), null, 'one call at a time');
	await p;
	assert.equal(asked.length, 1); assert.match(asked[0], /^## c1\n"Fix echo guard"/);
	const a2 = agent('a'); caps.apply([a2]);
	assert.equal(a2.caption.now, 'Fixing the echo guard after a failing test'); assert.equal(a2.caption.stale, false);
	assert.deepEqual(a2.caption.folders, { '/w/build/app/lib': 'Tuning the echo check' }, 'keys the model made up are dropped');
	assert.deepEqual(a2.caption.files, { '/w/build/app/lib/voice.mjs': 'Loosened the match' });
	assert.equal(asked.length, 1, 'nothing changed: nothing asked');
});

test('Captions: a working chat is asked again only when it changed and 45 s have passed; idle ones once', async () => {
	let now = T0, n = 0;
	const caps = new Captions({ on: true, now: () => now, ask: async () => { n++; return JSON.stringify({ c1: { now: 'Doing thing ' + n } }); } });
	await caps.apply([agent('a')]);
	const moved = () => agent('a', { lastAt: now, calls: [...agent('a').calls, { id: 'c' + now, kind: 'read', tool: 'Read', label: 'x', at: now }] });
	now += 10_000; const b = moved(); assert.equal(caps.apply([b]), null); assert.equal(b.caption.stale, true); assert.equal(n, 1);
	now += 40_000; await caps.apply([moved()]); assert.equal(n, 2);
	const stopped = now, idle = () => agent('a', { working: false, state: 'idle', lastAt: stopped });
	now += 7_000; assert.equal(caps.apply([idle()]), null); now += 40_000; await caps.apply([idle()]); assert.equal(n, 3, 'it stopped: say what it last did');
	now += 600_000; assert.equal(caps.apply([idle()]), null); assert.equal(n, 3);
});

test('Captions: batches of five, working chats first; off, a failure and a bad answer ask nothing more for a while', async () => {
	let now = T0; const seen = [];
	const caps = new Captions({ on: true, now: () => now, ask: async (prompt) => { seen.push(prompt.match(/^## c\d+$/gm).length + ':' + /"W"/.test(prompt.split('## c2')[0])); return '{}'; } });
	const many = [...Array(7)].map((_, i) => agent('i' + i, { title: 'I', working: false, state: 'idle', lastAt: T0 - i * 1000 })).concat(agent('w', { title: 'W' }));
	await caps.apply(many); assert.deepEqual(seen, ['5:true']);
	now += 7_000; await caps.apply(many); assert.equal(seen.length, 2); assert.match(seen[1], /^3:/);
	now += 7_000; assert.equal(caps.apply(many), null, 'an empty answer is not asked for again until the chat changes');
	const off = new Captions({ on: false, ask: async () => { throw new Error('asked'); } }); assert.equal(off.apply([agent('a')]), null);
	let fails = 0; const bad = new Captions({ on: true, now: () => now, ask: async () => { fails++; throw new Error('boom'); } });
	await bad.apply([agent('a')]); now += 10_000; assert.equal(bad.apply([agent('a')]), null); now += 60_000; await bad.apply([agent('a')]); assert.equal(fails, 2);
	assert.equal(new Captions({}).on, process.env.VIZ_CAPTIONS ? process.env.VIZ_CAPTIONS !== '0' : !process.env.RESTRICT_CWD);
});

test('sigOf changes with new activity only', () => { const a = agent('a'); assert.equal(sigOf(a), sigOf(agent('a'))); assert.notEqual(sigOf(a), sigOf(agent('a', { lastAt: T0 + 1 }))); });

test('Captions: an answer that is not JSON counts as a failure; a changing chat with no caption is not asked every few seconds', async () => {
	let now = T0, n = 0;
	const caps = new Captions({ on: true, now: () => now, ask: async () => { n++; return 'Sorry, here is some prose.'; } });
	const moving = () => agent('a', { lastAt: now });
	await caps.apply([moving()]); assert.equal(n, 1);
	for (let i = 0; i < 10; i++) { now += 7_000; const p = caps.apply([moving()]); if (p) await p; }
	assert.equal(n, 2, 'one retry in 70 s, not ten');
	let m = 0; const some = new Captions({ on: true, now: () => now, ask: async () => { m++; return '{"c9":{"now":"x"}}'; } });
	for (let i = 0; i < 6; i++) { now += 7_000; const p = some.apply([moving()]); if (p) await p; }
	assert.equal(m, 1, 'a label left out of the answer waits FRESH_MS too');
});

test('Captions: a call covers one account only, under that account\'s login; a throwing brief does not leave it busy', async () => {
	let now = T0; const calls = [];
	const caps = new Captions({ on: true, now: () => now, envFor: (acct) => ({ WHO: acct }), ask: async (prompt, { env }) => { calls.push(env.WHO + ':' + prompt.match(/^## c\d+$/gm).length); return '{}'; } });
	const list = [agent('p1', { account: 'personal' }), agent('w1', { account: 'work', lastAt: T0 - 5 }), agent('p2', { account: 'personal', lastAt: T0 - 9 })];
	await caps.apply(list); now += 7_000; await caps.apply(list);
	assert.deepEqual(calls, ['personal:2', 'work:1']);
	const odd = new Captions({ on: true, now: () => now, ask: async () => '{}' });
	const bad = agent('x', { touches: { length: 1, [Symbol.iterator]() { throw new Error('odd'); } } });
	await odd.apply([bad]).catch(() => {}); assert.equal(odd.busy, false);
});
