// node --test app/test/semantic.test.mjs: ⌃G's meaning index (lib/semantic.mjs) over throwaway transcripts, with a stand-in model
// (words hashed into a small vector, a few synonyms folded together), so it needs no download and runs in milliseconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
import { SemanticIndex, chunksOf, pieces, statusLine, semRow, modelUse } from '../lib/semantic.mjs';
import { semanticConfig } from '../lib/config.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'build-semantic-'));
const U = (t) => JSON.stringify({ type: 'user', message: { role: 'user', content: t } });
const A = (t) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] } });
const file = (name, lines) => { const p = path.join(dir, name + '.jsonl'); writeFileSync(p, lines.join('\n') + '\n'); return p; };

const SAME = { login: 'auth', signin: 'auth', authentication: 'auth', password: 'auth', tomatoes: 'garden', watering: 'garden', irrigation: 'garden' };
let calls = 0;
async function embed(texts) {
	calls += texts.length;
	return texts.map((t) => {
		const v = new Float32Array(512);
		for (const w of t.toLowerCase().match(/[a-z]+/g) || []) { const k = SAME[w] || w; let h = 0; for (const c of k) h = (h * 31 + c.charCodeAt(0)) >>> 0; v[h % 512] += 1; }
		const n = Math.hypot(...v) || 1; return v.map((x) => x / n);
	});
}
const rows = [
	{ id: 'a', file: file('a', [U('the login page fails after a reset'), A('Looked at the authentication handler and the password check. The authentication handler rejects the password check right after a reset.')]) },
	{ id: 'b', file: file('b', [U('when should the tomatoes get watering'), A('Irrigation in the morning works best for a garden. Irrigation at night leaves the garden wet, so the morning is better for the tomatoes.')]) },
	{ id: 'c', file: null },
];

test('which lines give vectors: his words and Claude\'s replies, not reminders, tool results, side chains or one-word answers', () => {
	assert.deepEqual(chunksOf(U('please look at the deploy script')), [{ who: 'you', text: 'please look at the deploy script' }]);
	const long = 'The deploy script copies the whole tree to the runtime folder and then restarts the service once no other chat is busy, so nothing running is cut short.';
	assert.deepEqual(chunksOf(A(long)), [{ who: 'claude', text: long }]);
	assert.deepEqual(chunksOf(A('The deploy script copies the tree.')), [], 'a short reply is running commentary');
	assert.equal(statusLine('Checking the logs now, then I will look at the deploy queue and the wake hooks to see which one is stuck here.'), true, 'opens like a progress note');
	assert.equal(statusLine(long), false);
	assert.equal(statusLine('Now the router reads the port from config and falls back to 3009 when nothing is set, which matches the unit file on the server exactly.'), false, 'not a progress note');
	assert.deepEqual(chunksOf(U('[Message sent from another build chat abc]: please add a dark mode to the viewer')).length, 1, 'a delegated task is kept');
	assert.deepEqual(chunksOf(U('yes')), []);
	assert.deepEqual(chunksOf(U('[Wake-up 71b18035 from build: build restarted; live commit c07800b matches]')), [], 'build\'s own notes are not his words');
	assert.deepEqual(chunksOf(U('Ben answered your question card [toolu_1]: "Which plan?"="Units"')), []);
	assert.deepEqual(chunksOf(U('<system-reminder>a hidden note for the model</system-reminder>')), []);
	assert.deepEqual(chunksOf('{"type":"user","message":{"content":[{"type":"tool_result","content":"a long tool output here"}]}}'), []);
	assert.deepEqual(chunksOf(JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'a subagent said this' }] } })), []);
	assert.equal(chunksOf(U('x'.repeat(5000)))[0].text.length, 1000, 'cut to what the model reads');
});

test('finds the chat close in meaning, best message first; unrelated chats stay out', async () => {
	const ix = new SemanticIndex({ dir: path.join(dir, 'cache'), embed });
	ix.sync(rows); await ix.idle();
	const [q] = await embed(['signin broken']);
	const r = ix.match(rows, q, { min: 0.3 });
	assert.deepEqual(r.hits.map((h) => h.id), ['a']);
	assert.equal(r.hits[0].who, 'claude'); assert.match(r.hits[0].snip, /authentication handler/, 'its best message');
	const [g] = await embed(['irrigation schedule']);
	assert.equal(ix.match(rows, g, { min: 0.2 }).hits[0].id, 'b');
	assert.equal(r.pending, 0);
});

test('a grown transcript only embeds its new lines; the cache survives a restart and needs no model calls', async () => {
	const ix = new SemanticIndex({ dir: path.join(dir, 'cache2'), embed, recheckMs: 0 });
	ix.sync(rows); await ix.idle();
	const before = calls;
	appendFileSync(rows[1].file, U('also the login keeps timing out on the garden app') + '\n');
	ix.sync(rows); await ix.idle();
	assert.equal(calls - before, 1, 'one new message embedded');
	assert.equal(ix.docs.get('b').items.length, 3);
	const fresh = new SemanticIndex({ dir: path.join(dir, 'cache2'), embed: async () => { throw new Error('the cache should answer'); } });
	fresh.sync(rows); await fresh.idle();
	assert.equal(fresh.docs.get('b').items.length, 3);
	const [q] = await embed(['login']);
	assert.deepEqual(fresh.match(rows, q, { min: 0.2 }).hits.map((h) => h.id).sort(), ['a', 'b']);
});

test('a chat checked lately is not stat-checked again on every query; a slow share pauses meetings and files', async () => {
	const ix = new SemanticIndex({ dir: null, embed });
	ix.sync(rows); await ix.idle();
	ix.sync(rows); assert.equal(ix.pending(), 0, 'nothing queued within recheckMs');
	ix.pausedUntil = Date.now() + 60_000;
	ix.setDocs([{ id: 'm:x', title: 'Paused meeting', paths: [path.join(dir, 'nope.md')] }]);
	assert.equal(ix.pending(), 0, 'paused: the list is kept, nothing read');
	assert.equal(ix.docRows.length, 1);
});
test('the title and summary are a vector of their own; pieces carry the title; a new title embeds the chat again, a new summary only its vector', async () => {
	const seen = [];
	const spy = async (texts) => { seen.push(...texts); return embed(texts); };
	const f = file('t', [U('please make the photo backup faster on the phone'), A('The upload runs one file at a time, so I batched it into groups of eight and kept the original order for the albums on the phone.')]);
	const ix = new SemanticIndex({ dir: null, embed: spy, recheckMs: 0 });
	const row = { id: 't', file: f, title: 'Face Sync backup', summary: 'Made the iPhone photo backup batch uploads.' };
	ix.sync([row]); await ix.idle();
	assert.deepEqual(ix.docs.get('t').items.map((x) => x.who), ['title', 'you', 'claude']);
	assert.ok(seen.includes('Face Sync backup. Made the iPhone photo backup batch uploads.'));
	assert.ok(seen.includes('Face Sync backup: please make the photo backup faster on the phone'), 'pieces are prefixed');
	assert.equal(ix.docs.get('t').items[1].t, 'please make the photo backup faster on the phone', 'the snippet is the piece itself');
	seen.length = 0; ix.sync([{ ...row, summary: 'Batched the uploads.' }]); await ix.idle();
	assert.deepEqual(seen, ['Face Sync backup. Batched the uploads.'], 'a new summary: only the head vector');
	seen.length = 0; ix.sync([{ ...row, summary: 'Batched the uploads.', title: 'Photo backup speed' }]); await ix.idle();
	assert.equal(seen.length, 3, 'a new title: the whole chat again');
	// a growing chat keeps its head vector; after a restart (no summary in memory) the last summary is kept
	seen.length = 0; appendFileSync(f, U('also keep the albums in order when the upload resumes') + '\n'); ix.sync([{ ...row, summary: 'Batched the uploads.', title: 'Photo backup speed' }]); await ix.idle();
	assert.deepEqual(seen, ['Photo backup speed: also keep the albums in order when the upload resumes'], 'only the new piece');
	seen.length = 0; ix.sync([{ ...row, summary: '', title: 'Photo backup speed' }]); await ix.idle();
	assert.deepEqual(seen, [], 'an empty summary keeps the last one');
	assert.equal(ix.docs.get('t').head, 'Photo backup speed. Batched the uploads.');
	assert.deepEqual(modelUse('Xenova/bge-base-en-v1.5').pooling, 'cls'); assert.deepEqual(modelUse('Xenova/all-MiniLM-L6-v2'), { pooling: 'mean', query: '' });
	assert.deepEqual(semRow({ id: 'x', file: '/f', title: 'T', summary: { text: 'S', upTo: 3 }, last: 5, extra: 1 }), { id: 'x', file: '/f', title: 'T', summary: 'S', last: 5 });
});
test('a model that fails leaves the chat for the next try instead of breaking the index', async () => {
	const ix = new SemanticIndex({ dir: null, embed: async () => { throw new Error('no model'); } });
	ix.sync(rows); await ix.idle();
	assert.equal(ix.docs.size, 0); assert.match(ix.lastError, /no model/);
});

test('switch: off in tests and throwaway instances unless SEMANTIC=1; SEMANTIC=0 turns it off live', () => {
	assert.equal(semanticConfig({ NODE_TEST_CONTEXT: '1' }).on, false);
	assert.equal(semanticConfig({ BUILD_TEST_INSTANCE: '/tmp/x' }).on, false);
	assert.equal(semanticConfig({ BUILD_TEST_INSTANCE: '/tmp/x', SEMANTIC: '1' }).on, true);
	assert.equal(semanticConfig({}).on, true);
	assert.equal(semanticConfig({ SEMANTIC: '0' }).on, false);
	assert.equal(semanticConfig({ SEMANTIC_THREADS: '99' }).threads, 8);
});

test('meetings and files: embedded whole, again only when they change; a gone or dropped file is pruned, cache too', async () => {
	assert.deepEqual(pieces('short'), []);
	assert.equal(pieces(('a line of text here\n').repeat(200)).every((p) => p.length <= 800), true);
	const notes = path.join(dir, 'notes.md'), mins = path.join(dir, 'minutes.md');
	writeFileSync(notes, '# Garden\nThe irrigation timer runs at six in the morning for the tomatoes.\n');
	writeFileSync(mins, 'We agreed the login page needs a password reset link.\n');
	writeFileSync(path.join(dir, 'pic.bin'), Buffer.from([1, 0, 2, 0, 3]));
	const docs = [{ id: 'f:' + notes, title: 'notes.md', paths: [notes] }, { id: 'm:m1', title: 'Weekly sync', paths: [mins, path.join(dir, 'missing-transcript.md')] }, { id: 'f:' + path.join(dir, 'pic.bin'), title: 'pic.bin', paths: [path.join(dir, 'pic.bin')] }];
	const cache = path.join(dir, 'cache-docs');
	const ix = new SemanticIndex({ dir: cache, embed });
	ix.setDocs(docs); await ix.idle();
	assert.equal(ix.docs.get('f:' + path.join(dir, 'pic.bin')).items.length, 1, 'a binary file: only its name');
	const [q] = await embed(['signin problem']);
	assert.equal(ix.match(ix.docRows, q, { min: 0.2 }).hits[0].id, 'm:m1', 'a meeting found by meaning');
	const before = calls; ix.setDocs(docs); await ix.idle();
	assert.equal(calls, before, 'nothing changed: no model calls');
	rmSync(notes); ix.setDocs(docs); await ix.idle();
	assert.equal(ix.docs.has('f:' + notes), false, 'a gone file is pruned');
	const files = () => readdirSync(cache).filter((n) => n.startsWith('h-')).length;
	assert.equal(files(), 2, 'its cache too');
	ix.setDocs([docs[1]]); await ix.idle(); await new Promise((r) => setTimeout(r, 50));
	assert.equal(files(), 1, 'a file dropped from the list loses its cache');
	writeFileSync(path.join(cache, 'h-stale.json'), '{}');
	const again = new SemanticIndex({ dir: cache, embed }); again.setDocs([docs[1]]); await again.idle(); await new Promise((r) => setTimeout(r, 50));
	assert.equal(existsSync(path.join(cache, 'h-stale.json')), false, 'the first list after a start prunes leftovers');
	assert.equal(again.docs.get('m:m1').items.length, 2, 'and loads the rest from the cache');
});
test('cleanup', () => rmSync(dir, { recursive: true, force: true }));
