// SessionIndex: asks the SDK only for new or changed transcripts, drops vanished ones, hides a continued-in session.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionIndex, continuedIn } from '../lib/session-index.mjs';

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'si-test-'));
test.after(() => fs.rmSync(D, { recursive: true, force: true }));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const put = (proj, n, body, at) => { const f = path.join(D, 'projects', proj, id(n) + '.jsonl'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); if (at) fs.utimesSync(f, at / 1000, at / 1000); return f; };
const calls = [];
const mk = () => new SessionIndex({ configDir: () => D, infoFor: async (_a, i) => { calls.push(i); const f = fs.readdirSync(path.join(D, 'projects')).map((p) => path.join(D, 'projects', p, i + '.jsonl')).find((x) => fs.existsSync(x)); return f.endsWith('x') ? undefined : { sessionId: i, summary: fs.readFileSync(f, 'utf8').slice(0, 5), lastModified: Math.trunc(fs.statSync(f).mtimeMs) }; } });
const MSG = '{"parentUuid":null,"type":"user","message":{"content":"hi"}}\n';

test('first refresh asks for every file, the next for none, a change for one, a vanished file drops out', async () => {
	put('-a', 1, 'one' + MSG, 3_000_000); put('-b', 2, 'two' + MSG, 2_000_000); put('-b', 3, 'thr' + MSG, 1_000_000);
	const idx = mk();
	let rows = await idx.rows('p'); assert.deepEqual(rows.map((r) => r.sessionId), [id(1), id(2), id(3)]); assert.equal(calls.length, 3);
	calls.length = 0; rows = await idx.rows('p'); assert.equal(calls.length, 0); assert.equal(rows.length, 3);
	fs.appendFileSync(path.join(D, 'projects', '-b', id(3) + '.jsonl'), MSG); // newer, and a bigger file
	rows = await idx.rows('p'); assert.deepEqual(calls, [id(3)]); assert.equal(rows[0].sessionId, id(3));
	fs.rmSync(path.join(D, 'projects', '-a', id(1) + '.jsonl')); calls.length = 0;
	rows = await idx.rows('p'); assert.equal(calls.length, 0); assert.deepEqual(rows.map((r) => r.sessionId).sort(), [id(2), id(3)]);
});
test('a missing projects folder is no rows; equal times sort by id, newest id first (as listSessions)', async () => {
	assert.deepEqual(await new SessionIndex({ configDir: () => path.join(D, 'none'), infoFor: async () => ({}) }).rows('p'), []);
	const E = (n) => ({ sessionId: id(n), lastModified: 5 });
	fs.rmSync(path.join(D, 'projects'), { recursive: true }); put('-a', 7, 'x'); put('-a', 8, 'y');
	const idx = new SessionIndex({ configDir: () => D, infoFor: async (_a, i) => E(Number(i.slice(-12))) });
	assert.deepEqual((await idx.rows('p')).map((r) => r.sessionId), [id(8), id(7)]);
});
test('continuedIn reads the last line of the tail; a later message cancels it', () => {
	const c = `{"type":"continued-in","continuedInSessionId":"${id(9)}"}\n`;
	assert.equal(continuedIn('{"x":1}\n' + c), id(9));
	assert.equal(continuedIn(c + '{"type":"user","message":{"content":"back"}}\n'), undefined);
	assert.equal(continuedIn('{"x":1}\n'), undefined);
	assert.equal(continuedIn('{"type":"continued-in","continuedInSessionId":"nope"}\n'), undefined);
});
test('a continued-in session is hidden once its successor holds a message, shown while it has none', async () => {
	fs.rmSync(path.join(D, 'projects'), { recursive: true });
	put('-c', 1, MSG + `{"type":"continued-in","continuedInSessionId":"${id(2)}"}\n`); put('-c', 3, 'else' + MSG);
	const idx = mk();
	assert.deepEqual((await idx.rows('p')).map((r) => r.sessionId).sort(), [id(1), id(3)]); // successor file absent
	const f2 = put('-c', 2, 'empty\n');
	assert.deepEqual((await idx.rows('p')).map((r) => r.sessionId).sort(), [id(1), id(2), id(3)]); // present, no message yet
	fs.writeFileSync(f2, 'next' + MSG);
	assert.deepEqual((await idx.rows('p')).map((r) => r.sessionId).sort(), [id(2), id(3)]); // now hidden, though file 1 did not change
});

// job runs (2026-11-29): `claude -p` transcripts without a human origin are marked `auto`, and jobOf names them
import { autoRun } from '../lib/session-index.mjs';
import { jobOf } from '../lib/transcripts.mjs';
test('autoRun: sdk-cli without a human origin is a job run; Remote Control, build and terminal chats are not', () => {
	const u = (ep, extra = '') => `{"type":"queue-operation"}\n{"parentUuid":null,"type":"user","entrypoint":"${ep}"${extra},"message":{"content":"x"}}\n`;
	assert.equal(autoRun(u('sdk-cli')), 'cli');
	assert.equal(autoRun(u('sdk-cli', ',"origin":{"kind":"human"}')), false);
	assert.equal(autoRun(u('sdk-ts')), 'sdk');
	assert.equal(autoRun(u('sdk-ts', ',"origin":{"kind":"human"}')), false);
	assert.equal(autoRun(u('cli')), false);
	assert.equal(autoRun('{"type":"summary"}\n'), false);
});
test('the index marks a job run on its row', async () => {
	const J = fs.mkdtempSync(path.join(os.tmpdir(), 'si-job-'));
	try {
		const f = (n, body) => { const p = path.join(J, 'projects', '-x', id(n) + '.jsonl'); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
		f(1, '{"parentUuid":null,"type":"user","entrypoint":"sdk-cli","message":{"content":"run"}}\n');
		f(2, '{"parentUuid":null,"type":"user","entrypoint":"sdk-cli","origin":{"kind":"human"},"message":{"content":"hi"}}\n');
		const idx = new SessionIndex({ configDir: () => J, infoFor: async (_a, i) => ({ sessionId: i, lastModified: 1 }) });
		const rows = await idx.rows('p'), by = Object.fromEntries(rows.map((r) => [r.sessionId, r.auto]));
		assert.equal(by[id(1)], 'cli'); assert.equal(by[id(2)], false);
	} finally { fs.rmSync(J, { recursive: true, force: true }); }
});
test('jobOf: named by -n "job:<name>", else by folder; never for build chats or one he wrote to', () => {
	const home = os.homedir();
	assert.equal(jobOf({ auto: 'cli' }, null, path.join(home, '.local/state/memory-dream')), 'memory-dream');
	assert.equal(jobOf({ auto: 'sdk' }, undefined, path.join(home, '.local/state/memory-dream')), 'memory-dream'); // an SDK script's run: build has no record
	assert.equal(jobOf({ auto: 'sdk' }, { createdAt: 1 }, '/tmp/y'), null); // build's own chat
	assert.equal(jobOf({ auto: 'sdk' }, undefined, '/tmp/y', false), null); // build has no records at all: not guessed
	assert.equal(jobOf({ auto: true }, null, home), 'claude -p');
	assert.equal(jobOf({ customTitle: 'job: nightly-x' }, null, '/tmp/y'), 'nightly-x');
	assert.equal(jobOf({ auto: false }, null, '/tmp/y'), null);
	assert.equal(jobOf({ auto: true }, { origin: 'build' }, '/tmp/y'), null);
	assert.equal(jobOf({ auto: true }, { lastUserAt: 5 }, '/tmp/y'), null);
	assert.equal(jobOf(undefined, null, '/tmp/y'), null);
});
