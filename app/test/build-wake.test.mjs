// tools/build-wake against a fake control socket: an unquoted message keeps every word. `node --test app/test/build-wake.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
const CLI = path.join(import.meta.dirname, '../../tools/build-wake');
const CHAT = '11111111-1111-1111-1111-111111111111';

async function withSocket(fn) {
	const dir = mkdtempSync(path.join(tmpdir(), 'bw-')), sock = path.join(dir, 'ctl.sock'), got = [];
	const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { got.push({ url: req.url, method: req.method, body: b ? JSON.parse(b) : null }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id: 'abcdef01', label: 'in 1 min', ok: true })); }); });
	await new Promise((r) => srv.listen(sock, r));
	try { return await fn(sock, got); } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
}
const run = (sock, args) => new Promise((resolve) => execFile(CLI, args, { env: { PATH: process.env.PATH, BUILD_CTL_SOCKET: sock }, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));

test('an unquoted multi-word message keeps all its words, quoted or not, before or after the options', async () => {
	await withSocket(async (sock, got) => {
		let r = await run(sock, ['--chat', CHAT, '--in', '60', 'check', 'the', 'deploy', 'now']);
		assert.equal(r.code, 0, r.stderr); assert.equal(got.at(-1).body.message, 'check the deploy now');
		r = await run(sock, ['--chat', CHAT, 'check', 'the', '--in', '60', 'deploy']);
		assert.equal(got.at(-1).body.message, 'check the deploy');
		r = await run(sock, ['--chat', CHAT, '--in', '60', 'one quoted message']);
		assert.equal(got.at(-1).body.message, 'one quoted message');
		r = await run(sock, ['--chat', CHAT, '--in', '60', '--', 'after', 'the', 'dashes']);
		assert.equal(got.at(-1).body.message, 'after the dashes');
		r = await run(sock, ['--chat', CHAT, '--fire', 'abcdef01', 'it', 'is', 'time']);
		assert.equal(got.at(-1).body.note, 'it is time');
	});
});
