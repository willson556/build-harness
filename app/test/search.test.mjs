// node --test app/test/search.test.mjs: the sidebar search's index (lib/search.mjs) over throwaway transcripts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
import { Index, tokens, lineText, editDistance, fuzzyDistance, fuzzyHas } from '../lib/search.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'build-search-'));
const U = (t) => JSON.stringify({ type: 'user', message: { role: 'user', content: t } });
const A = (...blocks) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: blocks } });
const T = (text) => ({ type: 'text', text });
const file = (name, lines) => { const p = path.join(dir, name + '.jsonl'); writeFileSync(p, lines.join('\n') + '\n'); return p; };
const rows = [
	{ id: 'a', title: 'Garden watering schedule', project: 'homelab', account: 'personal', firstPrompt: 'when should I water tomatoes', last: 5,
		file: file('a', [U('when should I water tomatoes'), A(T('Water them in the morning.\nThe irrigation controller can do it on a timer.')), U('<system-reminder>secretword</system-reminder>'),
			JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'toolresultword' }] } }), JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [T('sidechainword')] } })]) },
	{ id: 'b', title: 'Fix the deploy script', project: 'build-harness', account: 'work', firstPrompt: 'deploy fails', last: 9,
		file: file('b', [U('deploy fails with rsync error'), A(T('Looking at it.'), { type: 'tool_use', name: 'Read', input: { file_path: '/srv/app/deploy/rollout.sh' } }), A(T('The Kubernetes manifest had a wrong image tag.'))]) },
	{ id: 'c', title: 'Trip planning', project: 'Home', account: 'personal', firstPrompt: 'flights to Lisbon', last: 7,
		file: file('c', [U('flights to Lisbon in May'), A(T('TAP has a direct flight. The irrigation of the deploy topic never came up here, but kubernetes did once.'))]) },
	{ id: 'd', title: 'No transcript yet', project: 'Home', account: 'personal', firstPrompt: '', last: 1, file: null }
];
const ix = new Index(path.join(dir, 'cache'));
ix.sync(rows); await ix.idle();
const ids = (q) => ix.search(rows, q).hits.map((h) => h.id).join('');

test('tokens and lines', () => {
	assert.deepEqual(tokens('app/lib/Voice.mjs:12 — déjà'), ['app', 'lib', 'voice', 'mjs', '12', 'déjà']);
	assert.equal(lineText(U('<system-reminder>x</system-reminder>')), '');
	assert.equal(lineText('{"type":"user","message":{"content":[{"type":"tool_result","content":"x"}]}}'), '');
	assert.equal(lineText('not json "message"'), '');
});
test('edit distance', () => {
	assert.equal(editDistance('deploy', 'deploy'), 0); assert.equal(editDistance('deplyo', 'deploy', 1), 1); // a swap is one
	assert.equal(editDistance('kitten', 'sitting', 2), 3);
	assert.equal(fuzzyDistance('kubernets', 'kubernetes'), 1); assert.equal(fuzzyDistance('irigat', 'irrigation'), 1.5); assert.equal(fuzzyDistance('garden', 'burden'), 99);
});
test('finds words said in a conversation, not only its title', () => {
	assert.equal(ids('tomatoes morning'), 'a'); assert.equal(ids('image tag'), 'b'); assert.equal(ids('rollout'), 'b'); // a tool call's file
	assert.equal(ids('lisbon'), 'c'); assert.equal(ids('irrigat'), 'ca'); // part of a word; same score, newest first
});
test('reminders, tool results and subagents are not indexed', () => { assert.equal(ids('secretword'), ''); assert.equal(ids('toolresultword'), ''); assert.equal(ids('sidechainword'), ''); });
test('title beats project beats transcript; every word must be found', () => {
	assert.equal(ids('deploy'), 'bc'); assert.equal(ids('deploy lisbon'), 'c'); assert.equal(ids('deploy zebra'), '');
	assert.equal(ids('personal'), 'cad'); assert.equal(ids('work deploy'), 'b'); assert.equal(ids(''), '');
});
test('typos', () => {
	assert.equal(ids('kubernets'), 'bc'); assert.equal(ids('wattering'), 'a'); assert.equal(ids('lisbno'), 'c'); assert.equal(ids('gardn sched'), 'a');
	assert.ok(ix.search(rows, 'kubernets').hits.every((h) => h.fuzzy)); assert.ok(!ix.search(rows, 'kubernetes').hits.some((h) => h.fuzzy));
	assert.equal(ids('xqzvwk'), '');
});
test('snippet shows the place, the word marked', () => {
	const h = ix.search(rows, 'image tag').hits[0]; assert.equal(h.snip.text.slice(h.snip.at, h.snip.at + h.snip.len).toLowerCase(), 'image'); assert.match(h.snip.text, /Kubernetes manifest had a wrong image tag/);
	assert.equal(ix.search(rows, 'garden').hits[0].snip, null); // found in the title: the usual preview stays
	const t = ix.search(rows, 'kubernets').hits[0]; assert.equal(t.snip.text.slice(t.snip.at, t.snip.at + t.snip.len), 'Kubernetes');
});
test('a grown transcript is read from where it stopped; the cache survives a restart', async () => {
	const off = ix.docs.get('c').off;
	appendFileSync(rows[2].file, A(T('Booked the pastelaria tour.')) + '\n' + '{"type":"assistant","message":{"content":[{"type":"text","text":"half written'); // no newline yet
	assert.equal(await ix.update('c', rows[2].file), true); assert.equal(ids('pastelaria'), 'c'); assert.equal(ids('half written'), '');
	assert.ok(ix.docs.get('c').off > off);
	appendFileSync(rows[2].file, ' line"}]}}\n'); await ix.update('c', rows[2].file); assert.equal(ids('half written'), 'c'); assert.equal(ids('lisbon'), 'c');
	assert.equal(await ix.update('c', rows[2].file), false);
	const again = new Index(path.join(dir, 'cache')); again.sync(rows); await again.idle();
	assert.equal(again.search(rows, 'pastelaria').hits[0]?.id, 'c'); assert.equal(again.docs.get('c').off, ix.docs.get('c').off);
});
test('a huge line (a pasted picture) is skipped, what follows is still read', async () => {
	const p = file('e', [U('before the picture'), JSON.stringify({ type: 'user', message: { content: [{ type: 'image', source: { data: 'A'.repeat(9_000_000) } }] } }), A(T('after the zeppelin picture'))]);
	const r = [{ id: 'e', title: 'x', project: 'p', account: 'a', firstPrompt: '', last: 1, file: p }];
	ix.sync(r); await ix.idle(); assert.equal(ix.search(r, 'zeppelin').total, 1); assert.equal(ix.search(r, 'before picture').total, 1);
});
test('files Claude touched (⌃G): newest first, one row per path, edits kept, name over path, survives the cache and a grown file', async () => {
	const tu = (name, input, ts) => JSON.stringify({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', name, input }] } });
	const fr = [
		{ id: 'f1', title: 'one', project: 'x', account: 'personal', firstPrompt: '', last: 3, file: file('f1', [tu('Read', { file_path: '/p/plan.md' }, '2026-12-01T10:00:00Z'), tu('Edit', { file_path: '/p/app.js' }, '2026-12-01T10:05:00Z'), tu('Read', { file_path: '/p/plan.md' }, '2026-12-01T10:09:00Z')]) },
		{ id: 'f2', title: 'two', project: 'x', account: 'personal', firstPrompt: '', last: 4, file: file('f2', [tu('Read', { file_path: '/p/app.js' }, '2026-12-01T11:00:00Z'), tu('Write', { file_path: '/planning/zz.txt' }, '2026-12-01T09:00:00Z'), tu('NotebookEdit', { notebook_path: '/n/a.ipynb' }, '2026-12-01T08:00:00Z'), tu('Bash', { command: 'cat /etc/x' }, '2026-12-01T12:00:00Z')]) },
	];
	const fx = new Index(path.join(dir, 'cache-f')); fx.sync(fr); await fx.idle();
	let r = fx.files(fr, '');
	assert.deepEqual(r.files.map((f) => f.path), ['/p/app.js', '/p/plan.md', '/planning/zz.txt', '/n/a.ipynb']);
	const app = r.files[0]; assert.equal(app.id, 'f2', 'its newest chat'); assert.equal(app.edit, true, 'edited in another chat counts'); assert.equal(app.name, 'app.js');
	assert.equal(r.files.find((f) => f.path === '/p/plan.md').edit, false);
	assert.equal(r.files.find((f) => f.path === '/n/a.ipynb').edit, true);
	assert.deepEqual(fx.files(fr, 'PLAN').files.map((f) => f.path), ['/p/plan.md', '/planning/zz.txt'], 'name hit first');
	assert.deepEqual(fx.files(fr, 'plan md').files.map((f) => f.path), ['/p/plan.md']);
	assert.deepEqual(fx.files([fr[0]], '').files.map((f) => f.path), ['/p/plan.md', '/p/app.js'], 'only the rows given');
	assert.equal(fx.files(fr, '', { limit: 1 }).total, 4);
	// from the cache in a fresh index, then a grown transcript adds to it
	const fy = new Index(path.join(dir, 'cache-f')); fy.sync(fr); await fy.idle();
	assert.equal(fy.files(fr, '').files.length, 4);
	appendFileSync(fr[0].file, tu('Read', { file_path: '/p/new.md' }, '2026-12-01T13:00:00Z') + '\n');
	fy.sync(fr); await fy.idle();
	assert.deepEqual(fy.files(fr, '').files.slice(0, 2).map((f) => f.path), ['/p/new.md', '/p/app.js']);
	assert.equal(fy.files(fr, 'plan.md').files[0].edit, false, 'kept across the grown read');
});
test('file names a typo away are found when little else is; plain hits stay above them', async () => {
	const tu = (input, ts) => JSON.stringify({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input }] } });
	const fr = [{ id: 'g1', title: 'g', project: 'x', account: 'personal', firstPrompt: '', last: 3, file: file('g1', [tu({ file_path: '/p/readme.md' }, '2026-12-01T10:00:00Z'), tu({ file_path: '/p/notes.txt' }, '2026-12-01T11:00:00Z')]) }];
	const gx = new Index(path.join(dir, 'cache-g')); gx.sync(fr); await gx.idle();
	const r = gx.files(fr, 'reedme');
	assert.deepEqual(r.files.map((f) => f.path), ['/p/readme.md']); assert.equal(r.files[0].fuzzy, true);
	assert.equal(gx.files(fr, 'readme').files[0].fuzzy, undefined, 'a plain hit is not marked');
	assert.deepEqual(gx.files(fr, 'zzzzzz').files, []);
	assert.equal(fuzzyHas('reedme', 'readme.md'), true); assert.equal(fuzzyHas('abc', 'abd'), false, 'short words stay exact');
});
test('rarer words and recent chats rank higher, inside the field tiers', () => {
	const now = Date.now();
	const mk = (id, title, last) => ({ id, title, project: 'p', account: 'personal', firstPrompt: '', last, file: null });
	const rr = [mk('old', 'shared topic', now - 400 * 86400_000), mk('new', 'shared topic', now), mk('x1', 'shared other', now), mk('x2', 'shared more', now), mk('rare', 'shared quasar', now - 400 * 86400_000)];
	const rx = new Index(null);
	const order = (q) => rx.search(rr, q).hits.map((h) => h.id);
	assert.deepEqual(order('topic').slice(0, 2), ['new', 'old'], 'newer first at equal score');
	assert.equal(order('shared quasar')[0], 'rare', 'the word few have decides');
});
test('cleanup', () => rmSync(dir, { recursive: true, force: true }));
