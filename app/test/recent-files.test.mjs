import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RecentFiles } from '../lib/recent-files.mjs';

test('recent files: newest first, one per path, count kept, cap, search, remove, survives a reload', async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'rf-')); const file = path.join(dir, 'recent-files.json');
	try {
		let t = 1000; const now = () => ++t;
		const r = new RecentFiles({ file, now, max: 3 });
		await r.add({ path: '/mnt/x/notes/plan.md', kind: 'markdown', session: '0b6f1c2e-1111-4a4a-9b9b-123456789abc' });
		await r.add({ path: '/home/b/report.pdf', name: 'Report.pdf', kind: 'pdf' });
		await r.add({ path: '/mnt/x/notes/plan.md', kind: 'bogus', session: 'nope' });
		let l = await r.list();
		assert.deepEqual(l.items.map((x) => x.path), ['/mnt/x/notes/plan.md', '/home/b/report.pdf']);
		assert.equal(l.items[0].n, 2); assert.equal(l.items[0].name, 'plan.md');
		assert.equal(l.items[0].kind, 'markdown', 'a bad kind keeps the old one');
		assert.equal(l.items[0].session, '0b6f1c2e-1111-4a4a-9b9b-123456789abc', 'a bad session keeps the old one');
		await r.add({ path: '/a/one.txt' }); await r.add({ path: 'mac:/Users/b/two.txt' });
		l = await r.list(); assert.equal(l.items.length, 3, 'capped'); assert.ok(!l.items.some((x) => x.path === '/home/b/report.pdf'), 'oldest dropped');
		r.max = 10; // search: every word, name hits first, case-insensitive
		await r.add({ path: '/x/planning/zz.txt' });
		assert.deepEqual((await r.list({ q: 'PLAN' })).items.map((x) => x.name), ['plan.md', 'zz.txt']);
		assert.deepEqual((await r.list({ q: 'plan md' })).items.map((x) => x.name), ['plan.md']);
		assert.equal((await r.list({ q: 'nothing-like-this' })).total, 0);
		assert.equal(await r.remove('/x/planning/zz.txt'), true); assert.equal(await r.remove('/x/nope'), false);
		for (const bad of [{}, { path: '' }, { path: 'a\nb' }, { path: 'x'.repeat(5000) }, { path: 5 }]) await assert.rejects(r.add(bad), /path/);
		await r.saving;
		const j = JSON.parse(await readFile(file, 'utf8')); assert.equal(j.items.length, 3);
		const r2 = new RecentFiles({ file }); assert.deepEqual((await r2.list()).items.map((x) => x.path), (await r.list()).items.map((x) => x.path));
	} finally { await rm(dir, { recursive: true, force: true }); }
});

test('recent files: a missing or broken file starts empty', async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'rf-'));
	try { assert.deepEqual((await new RecentFiles({ file: path.join(dir, 'none.json') }).list()).items, []); } finally { await rm(dir, { recursive: true, force: true }); }
});
