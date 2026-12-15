// End-of-turn check (2026-12-05, Smart Turn in voice-svc): endCheck (lib/voice-turn.mjs) passes the clip to voice-svc's POST /turn and returns
// its 0..1 score, or null for anything else (service down, no model = 503, a bad answer), so the page then waits out the pause.
// A stand-in voice-svc on a free port; VOICE_SVC is read when lib/voice.mjs loads, so it is set before the import.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

let answer = { status: 200, body: '{"turn":0.97,"ms":30}' }, got = null;
const svc = createServer((req, res) => {
	const chunks = []; req.on('data', (c) => chunks.push(c));
	req.on('end', () => { got = { method: req.method, url: req.url, bytes: Buffer.concat(chunks).length }; res.writeHead(answer.status, { 'content-type': 'application/json' }); res.end(answer.body); });
});
await new Promise((r) => svc.listen(0, '127.0.0.1', r));
process.env.VOICE_SVC = `http://127.0.0.1:${svc.address().port}`;
const { endCheck } = await import('../lib/voice-turn.mjs');
after(() => { if (svc.listening) svc.close(); });

test('a score from voice-svc comes back as it is, the clip posted to /turn', async () => {
	assert.equal(await endCheck(Buffer.alloc(1000)), 0.97);
	assert.deepEqual(got, { method: 'POST', url: '/turn', bytes: 1000 });
});
test('no model (503), a bad body or an out-of-range score is null', async () => {
	for (const a of [{ status: 503, body: '{"detail":"Smart Turn model not loaded"}' }, { status: 200, body: 'nope' }, { status: 200, body: '{"turn":1.5}' }, { status: 200, body: '{"turn":"0.9"}' }]) {
		answer = a; assert.equal(await endCheck(Buffer.alloc(10)), null, JSON.stringify(a));
	}
});
test('voice-svc not running is null, not an error', async () => {
	svc.closeAllConnections?.(); await new Promise((r) => svc.close(r)); // the address is fixed at import: stop the stand-in instead
	assert.equal(await endCheck(Buffer.alloc(10)), null);
});
