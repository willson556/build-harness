// lib/cwd-scan.mjs, and the two places that depend on it: the sidebar's SessionIndex and host-history's resolve/link. A transcript whose
// first 64 KB has no "cwd" (one long line, or many lines) still gets its folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanCwd, transcriptCwd, forgetCwd, HEAD } from '../lib/cwd-scan.mjs';
import { SessionIndex } from '../lib/session-index.mjs';
import { parseMap, headCwd, resumeCwd, HostHistory } from '../lib/host-history.mjs';

const ID = '11111111-2222-4333-8444-555555555555';
const line = (o) => JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' }, uuid: 'u1', parentUuid: null, sessionId: ID, ...o }) + '\n';
const big = (n) => line({ message: { role: 'user', content: 'x'.repeat(n) } }); // no cwd, n bytes of paste
const many = (bytes) => { let s = ''; while (s.length < bytes) s += line({ message: { role: 'user', content: 'y'.repeat(500) } }); return s; };
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'cwdscan-'));

test('one long line, then the cwd: found; many lines, then the cwd: found', async () => {
	const d = tmp(); try {
		const a = path.join(d, 'a.jsonl'), b = path.join(d, 'b.jsonl');
		await fsp.writeFile(a, big(3 * HEAD) + line({ cwd: '/work/a' }));
		await fsp.writeFile(b, many(2 * HEAD) + line({ cwd: '/work/b' }));
		assert.equal((await scanCwd(a)).cwd, '/work/a');
		assert.equal((await scanCwd(b)).cwd, '/work/b');
		assert.equal(await headCwd(a), '/work/a'); assert.equal(await headCwd(b), '/work/b');
	} finally { await fsp.rm(d, { recursive: true }); }
});
test('a cwd inside one giant line, a multi-byte character across a chunk edge, and no trailing newline', async () => {
	const d = tmp(); try {
		const a = path.join(d, 'a.jsonl'), b = path.join(d, 'b.jsonl');
		await fsp.writeFile(a, big(2 * HEAD).trimEnd().slice(0, -1) + ',"cwd":"/in/the/line"}');
		assert.equal((await scanCwd(a, { cap: 1 << 20 })).cwd, '/in/the/line');
		await fsp.writeFile(b, line({ x: 'é'.repeat(1000) }) + line({ cwd: '/work/é' }).trimEnd());
		assert.equal((await scanCwd(b, { chunk: 7 })).cwd, '/work/é');
	} finally { await fsp.rm(d, { recursive: true }); }
});
test('past the cap it gives up cleanly; a file with no cwd at all is null', async () => {
	const d = tmp(); try {
		const a = path.join(d, 'a.jsonl'); await fsp.writeFile(a, many(300_000) + line({ cwd: '/late' }));
		const r = await scanCwd(a, { cap: 200_000, chunk: 50_000 });
		assert.deepEqual([r.cwd, r.capped, r.bytes], [null, true, 200_000]);
		assert.equal((await scanCwd(a)).cwd, '/late');
		const n = path.join(d, 'n.jsonl'); await fsp.writeFile(n, many(100_000));
		const r2 = await scanCwd(n); assert.equal(r2.cwd, null); assert.equal(r2.capped, false);
		assert.equal((await scanCwd(path.join(d, 'missing'))).cwd, null);
	} finally { await fsp.rm(d, { recursive: true }); }
});
test('transcriptCwd caches by size and mtime: an unchanged file is not read again, a changed one is', async () => {
	const d = tmp(); try {
		forgetCwd();
		const a = path.join(d, 'a.jsonl'), at = (sec) => fsp.utimes(a, sec, sec); // whole seconds: the same mtime exactly
		await fsp.writeFile(a, many(HEAD) + line({ cwd: '/one' })); await at(1_700_000_000);
		assert.equal(await transcriptCwd(a), '/one');
		await fsp.writeFile(a, (await fsp.readFile(a, 'utf8')).replace('/one', '/two')); await at(1_700_000_100); // same size, other mtime: read again
		assert.equal(await transcriptCwd(a), '/two');
		await fsp.writeFile(a, (await fsp.readFile(a, 'utf8')).replace('/two', '/xxx')); await at(1_700_000_100); // same size and mtime: the cached answer
		assert.equal(await transcriptCwd(a), '/two');
	} finally { await fsp.rm(d, { recursive: true }); }
});

function indexFixture(d, body, deepCalls) {
	const f = path.join(d, 'projects', '-p', ID + '.jsonl');
	return fsp.mkdir(path.dirname(f), { recursive: true }).then(() => fsp.writeFile(f, body)).then(() => {
		let found = 0;
		const idx = new SessionIndex({ configDir: () => d, infoFor: async (_a, id) => ({ sessionId: id, lastModified: 1 }), foundMs: 20, // the SDK's row: no cwd (it read only the head)
			deep: async (file) => { deepCalls.push(file); return transcriptCwd(file); }, onFound: () => { found++; } });
		return { f, idx, found: () => found };
	});
}
test('listing: a chat with no cwd in its first 64 KB gets it in the background, the feed is told, a second listing does not re-read', async () => {
	const d = tmp(); try {
		forgetCwd(); const calls = [];
		const { idx, found } = await indexFixture(d, many(2 * HEAD) + line({ cwd: '/work/late' }), calls);
		let rows = await idx.rows('p'); assert.equal(rows.length, 1);
		assert.equal(rows[0].cwd, undefined); // nothing waited for the deep read
		await idx.idle();
		assert.equal(found(), 1); assert.equal(calls.length, 1);
		rows = await idx.rows('p'); assert.equal(rows[0].cwd, '/work/late');
		await idx.rows('p'); await idx.idle(); assert.equal(calls.length, 1); assert.equal(found(), 1);
	} finally { await fsp.rm(d, { recursive: true }); }
});
test('listing: a row that has its cwd is never read further; a capped chat is tried once, then not until it changes and a minute passed', async () => {
	const d = tmp(); try {
		forgetCwd(); const calls = [];
		const f = path.join(d, 'projects', '-p', ID + '.jsonl'); await fsp.mkdir(path.dirname(f), { recursive: true }); await fsp.writeFile(f, line({ cwd: '/early' }));
		const has = new SessionIndex({ configDir: () => d, infoFor: async (_a, id) => ({ sessionId: id, cwd: '/early', lastModified: 1 }), deep: async (x) => { calls.push(x); return null; } });
		await has.rows('p'); await has.idle(); assert.equal(calls.length, 0);
		await fsp.writeFile(f, many(300_000)); // no cwd anywhere
		const none = new SessionIndex({ configDir: () => d, infoFor: async (_a, id) => ({ sessionId: id, lastModified: 1 }), deep: async (x) => { calls.push(x); return transcriptCwd(x, { cap: 100_000 }); } });
		await none.rows('p'); await none.idle(); await none.rows('p'); await none.idle(); assert.equal(calls.length, 1);
		await fsp.appendFile(f, line({ a: 1 })); await none.rows('p'); await none.idle(); assert.equal(calls.length, 1); // changed, but inside the retry window
	} finally { await fsp.rm(d, { recursive: true }); }
});

test('host history: resolve and resumeCwd find a Windows folder that comes after 64 KB', async () => {
	const root = tmp(); try {
		forgetCwd();
		const mount = path.join(root, 'host'), projects = path.join(root, 'ctr', 'projects'), dir = path.join(mount, 'C--Users-you-code-app');
		await fsp.mkdir(dir, { recursive: true });
		const file = path.join(dir, ID + '.jsonl');
		await fsp.writeFile(file, big(2 * HEAD) + many(HEAD) + line({ cwd: 'C:\\Users\\you\\code\\app' }));
		const map = parseMap('C:\\Users\\you\\code=/workspace');
		const hh = new HostHistory({ map, mount, projectsDir: projects, log: { error() {} } });
		assert.equal(await hh.resolve('C--Users-you-code-app'), '/workspace/app');
		assert.equal(await resumeCwd(file, '/workspace/app', map), 'C:\\Users\\you\\code\\app');
		await hh.scan();
		assert.equal(await fsp.readlink(path.join(projects, '-workspace-app')), dir);
	} finally { await fsp.rm(root, { recursive: true }); }
});

test('a chat that grows keeps its folder and stays listed, with no new read', async () => {
	const d = tmp(); try {
		forgetCwd(); const calls = [];
		const { f, idx } = await indexFixture(d, many(2 * HEAD) + line({ cwd: '/work/late' }), calls);
		await idx.rows('p'); await idx.idle(); assert.equal(calls.length, 1);
		for (let i = 0; i < 3; i++) {
			await fsp.appendFile(f, line({ a: i })); // newer and bigger: the SDK's row comes back with no cwd
			const rows = await idx.rows('p'); assert.equal(rows[0].cwd, '/work/late'); // listed at once, not after a re-read
			await idx.idle();
		}
		assert.equal(calls.length, 1);
	} finally { await fsp.rm(d, { recursive: true }); }
});
test('a failed read is not an answer: not cached, asked again after the retry window', async () => {
	const d = tmp(); try {
		forgetCwd(); let n = 0, found = 0;
		const f = path.join(d, 'projects', '-p', ID + '.jsonl'); await fsp.mkdir(path.dirname(f), { recursive: true }); await fsp.writeFile(f, many(HEAD) + line({ cwd: '/ok' }));
		const idx = new SessionIndex({ configDir: () => d, infoFor: async (_a, id) => ({ sessionId: id, lastModified: 1 }), foundMs: 5, onFound: () => { found++; },
			deep: async (x) => { if (n++ === 0) throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' }); return transcriptCwd(x); } });
		await idx.rows('p'); await idx.idle(); assert.equal(n, 1); assert.equal(found, 0);
		await idx.rows('p'); await idx.idle(); assert.equal(n, 1); // inside the window
		idx.deepAt.set(f, Date.now() - 1); // the minute has passed
		await idx.rows('p'); await idx.idle(); assert.equal(n, 2); assert.equal((await idx.rows('p'))[0].cwd, '/ok');
		// and cwd-scan itself: an unreadable file is an error, not a cached null
		const dir = path.join(d, 'dir.jsonl'); await fsp.mkdir(dir); assert.equal((await scanCwd(dir)).error, true);
		await assert.rejects(transcriptCwd(dir));
		assert.equal(await transcriptCwd(path.join(d, 'gone.jsonl')), null);
	} finally { await fsp.rm(d, { recursive: true }); }
});
test('many chats found together make one onFound; idle() waits for every read', async () => {
	const d = tmp(); try {
		forgetCwd(); let found = 0;
		for (let i = 1; i <= 6; i++) { const f = path.join(d, 'projects', '-p', ID.slice(0, -1) + i + '.jsonl'); await fsp.mkdir(path.dirname(f), { recursive: true }); await fsp.writeFile(f, many(HEAD) + line({ cwd: '/w' + i })); }
		const idx = new SessionIndex({ configDir: () => d, infoFor: async (_a, id) => ({ sessionId: id, lastModified: 1 }), foundMs: 50, onFound: () => { found++; } });
		await idx.rows('p'); await idx.idle();
		assert.equal(found, 1); assert.deepEqual((await idx.rows('p')).map((r) => r.cwd).sort(), ['/w1', '/w2', '/w3', '/w4', '/w5', '/w6']);
	} finally { await fsp.rm(d, { recursive: true }); }
});
test('a nested cwd on a line that parses is not the chat folder; a long line with none is not re-split', async () => {
	const d = tmp(); try {
		const a = path.join(d, 'a.jsonl'); await fsp.writeFile(a, big(1000) + line({ tool: { cwd: '/nested' } }).trimEnd());
		assert.equal((await scanCwd(a)).cwd, null);
		const b = path.join(d, 'b.jsonl'); await fsp.writeFile(b, big(2 << 20) + line({ cwd: '/after' }));
		assert.equal((await scanCwd(b, { chunk: 4096 })).cwd, '/after');
	} finally { await fsp.rm(d, { recursive: true }); }
});
