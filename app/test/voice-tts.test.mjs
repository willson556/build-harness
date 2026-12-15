// Streamed speech (2026-12-05, lib/voice-tts.mjs): ttsPieces cuts voice-svc's /tts/stream PCM into pieces (first FIRST_MS, then
// PART_MS, the rest at the end), stops when told to, and fails before any piece so the caller can fall back; speakOne streams only
// the first sentence while nothing else is pending, keeps the order, and falls back to the whole mp3 when the stream cannot start.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ttsPieces, speakOne } from '../lib/voice-tts.mjs';

const RATE = 1000; // 1000 samples/s: 1 ms = 2 bytes
let mode = 'ok', aborted = 0;
const svc = createServer((req, res) => {
	let body = ''; req.on('data', (c) => (body += c));
	req.on('end', async () => {
		if (req.url === '/tts') { res.writeHead(200, { 'content-type': 'audio/mpeg' }); return res.end(Buffer.from('MP3:' + JSON.parse(body).text)); }
		if (mode === '404') { res.writeHead(404); return res.end(); }
		if (mode === 'empty') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-sample-rate': String(RATE) }); return res.end(); }
		res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-sample-rate': String(RATE) });
		res.on('close', () => { if (!res.writableFinished) aborted++; });
		for (let i = 0; i < 10; i++) { if (res.destroyed) return; res.write(Buffer.alloc(150, i)); await new Promise((r) => setTimeout(r, 5)); } // 10 x 75 ms
		res.end();
	});
});
await new Promise((r) => svc.listen(0, '127.0.0.1', r));
const SVC = `http://127.0.0.1:${svc.address().port}`;
after(() => svc.close());

test('pieces: 200 ms first, then 300 ms, then the rest; bytes and order kept', async () => {
	mode = 'ok'; const got = [];
	const n = await ttsPieces(SVC, { text: 'hi', speed: 1 }, (b, rate, i) => { got.push([i, b.length, rate, b[0]]); });
	assert.equal(n, 3);
	assert.deepEqual(got.map((g) => g[1]), [400, 600, 500]); // 1500 bytes = 750 ms
	assert.ok(got.every((g) => g[2] === RATE));
	assert.deepEqual(got.map((g) => g[0]), [0, 1, 2]);
});
test('onPiece returning false stops the stream (voice-svc sees the client go)', async () => {
	mode = 'ok'; aborted = 0; let calls = 0;
	const n = await ttsPieces(SVC, { text: 'hi', speed: 1 }, () => { calls++; return false; });
	assert.equal(n, 1); assert.equal(calls, 1);
	await new Promise((r) => setTimeout(r, 100)); assert.equal(aborted, 1);
});
test('an empty stream (Pocket failed before its first chunk) throws, so the caller falls back', async () => {
	mode = 'empty';
	await assert.rejects(ttsPieces(SVC, { text: 'hi', speed: 1 }, () => {}), /sent no audio/);
});
test('alive() going false stops the stream at the next network chunk, before the next piece', async () => {
	mode = 'ok'; aborted = 0; let checks = 0, calls = 0;
	const n = await ttsPieces(SVC, { text: 'hi', speed: 1 }, () => { calls++; }, { alive: () => ++checks < 2 }); // cut on the 2nd network chunk (300 of the 400 bytes a first piece needs)
	assert.equal(n, 0); assert.equal(calls, 0);
	await new Promise((r) => setTimeout(r, 100)); assert.equal(aborted, 1);
});

function harness() {
	const sent = [], sp = { epoch: 1, chain: Promise.resolve(), pending: 0 };
	const gate = (fn) => fn();
	const say = (n, text, stream = true) => { sp.chain = speakOne({ sp, e: 1, n, text, send: (ev) => sent.push(ev), gate, mp3: () => fetch(`${SVC}/tts`, { method: 'POST', body: JSON.stringify({ text }) }).then((r) => r.arrayBuffer()).then(Buffer.from), pieces: stream ? (alive, on) => ttsPieces(SVC, { text, speed: 1 }, on, { alive }) : null }); };
	return { sent, sp, say };
}
test('speakOne: the first sentence streams, the ones queued behind it go whole, in order', async () => {
	mode = 'ok'; const { sent, sp, say } = harness();
	say(1, 'one'); say(2, 'two'); say(3, 'three');
	await sp.chain;
	assert.deepEqual(sent.map((e) => [e.n, e.part ?? null, Boolean(e.pcm)]), [[1, 0, true], [1, 1, true], [1, 2, true], [2, null, false], [3, null, false]]);
	assert.equal(sent[0].text, 'one'); assert.equal(sent[1].text, undefined);
	assert.equal(Buffer.from(sent[3].data, 'base64').toString(), 'MP3:two');
	assert.equal(sp.pending, 0);
	say(4, 'four'); await sp.chain; // idle again: streams again
	assert.ok(sent.at(-1).pcm && sent.at(-1).n === 4);
});
test('speakOne: a stream that cannot start falls back to the whole mp3; a cut sends nothing more', async () => {
	mode = 'empty'; const a = harness(); a.say(1, 'one'); await a.sp.chain;
	assert.deepEqual(a.sent.map((e) => [e.n, Boolean(e.pcm), Buffer.from(e.data, 'base64').toString()]), [[1, false, 'MP3:one']]);
	mode = 'ok'; const b = harness(); b.say(1, 'one'); b.sp.epoch = 2; await b.sp.chain;
	assert.equal(b.sent.length, 0);
	const c = harness(); c.say(1, 'one', false); await c.sp.chain; // a listener that did not ask: whole
	assert.equal(c.sent.length, 1); assert.ok(!c.sent[0].pcm);
});
test('a stream voice-svc cannot give (404) throws before any piece, and is not asked again for a while (last: it sets the flag)', async () => {
	mode = '404';
	await assert.rejects(ttsPieces(SVC, { text: 'hi', speed: 1 }, () => {}), /could not stream/);
	mode = 'ok';
	await assert.rejects(ttsPieces(SVC, { text: 'hi', speed: 1 }, () => {}), /cannot stream/);
});
