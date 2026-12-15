import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { History, touchesOf, digestFile } from '../lib/vizhist.mjs';

const line = (at, blocks, extra = {}) => JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), cwd: '/w/proj', message: { role: 'assistant', content: blocks }, ...extra });
const use = (name, input) => ({ type: 'tool_use', id: 'x' + Math.random(), name, input });
const T0 = Date.UTC(2026, 10, 1);

test('touchesOf: files a transcript line touched, with its own time; other lines cost nothing', () => {
	const r = touchesOf(line(T0, [{ type: 'text', text: 'hi' }, use('Edit', { file_path: 'app/a.mjs', old_string: 'x', new_string: 'y\nz' }), use('Read', { file_path: '/w/proj/b.md' })]), '');
	assert.deepEqual(r.out.map((t) => [t.path, t.op, t.at]), [['/w/proj/app/a.mjs', 'edit', T0], ['/w/proj/b.md', 'read', T0]]);
	assert.ok(r.out[0].lines >= 1);
	assert.equal(touchesOf('{"type":"user","message":{"content":"tool_use is a word here"}}', ''), null);
	assert.equal(touchesOf(line(T0, [use('Read', { file_path: '/w/proj/b.md' })], { isSidechain: true }), ''), null);
	assert.equal(touchesOf(line(T0, [use('Read', { file_path: '/usr/lib/x.so' }), use('Read', { file_path: '/w/proj/node_modules/p/i.js' })]), ''), null, 'system and vendored files are not his work');
	assert.equal(touchesOf('{"tool_use" broken', ''), null);
});

test('digestFile: reads from where it stopped, keeps a half-written last line for next time', async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vizhist-')), f = path.join(dir, 't.jsonl');
	try {
		await fs.writeFile(f, line(T0, [use('Read', { file_path: 'a.md' })]) + '\n' + '{"type":"user"}\n' + line(T0 + 1000, [use('Edit', { file_path: 'a.md', old_string: 'a', new_string: 'b' })]) + '\n' + line(T0 + 2000, [use('Write', { file_path: 'c.md', content: 'x' })]).slice(0, 60));
		const dg = await digestFile(f, { off: 0, cwd: '', files: {} });
		assert.deepEqual(Object.keys(dg.files), ['/w/proj/a.md']); assert.deepEqual([dg.files['/w/proj/a.md'].n, dg.files['/w/proj/a.md'].r, dg.files['/w/proj/a.md'].e, dg.files['/w/proj/a.md'].first, dg.files['/w/proj/a.md'].last], [2, 1, 1, T0, T0 + 1000]);
		const off1 = dg.off; assert.ok(off1 < (await fs.stat(f)).size);
		await fs.writeFile(f, (await fs.readFile(f, 'utf8')).slice(0, off1) + line(T0 + 2000, [use('Write', { file_path: 'c.md', content: 'x' })]) + '\n');
		await digestFile(f, dg);
		assert.deepEqual(Object.keys(dg.files).sort(), ['/w/proj/a.md', '/w/proj/c.md']); assert.equal(dg.files['/w/proj/a.md'].n, 2, 'nothing read twice'); assert.equal(dg.off, (await fs.stat(f)).size);
	} finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('History: digests every transcript once, answers by window with most work first, leaves out what is gone, survives a restart', async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vizhist-')), now = T0 + 40 * 86400_000;
	try {
		const mk = async (id, lines) => { const f = path.join(dir, id + '.jsonl'); await fs.writeFile(f, lines.join('\n') + '\n'); return f; };
		const files = { aaaaaaaa: await mk('aaaaaaaa', [line(T0, [use('Edit', { file_path: 'old.mjs', old_string: 'a', new_string: 'b' })]), line(T0 + 5000, [use('Read', { file_path: 'shared.md' })])]), bbbbbbbb: await mk('bbbbbbbb', [line(now - 3600_000, [use('Read', { file_path: 'shared.md' }), use('Read', { file_path: 'gone.md' }), use('Bash', { command: 'ls', description: 'x' })]), line(now - 1800_000, [use('Edit', { file_path: 'new.mjs', old_string: 'a', new_string: 'b' })])]) };
		const rows = [{ sessionId: 'aaaaaaaa', cwd: '/w/proj', summary: 'Old work' }, { sessionId: 'bbbbbbbb', cwd: '/w/proj', customTitle: 'New work' }, { sessionId: '../etc', cwd: '/' }];
		const opts = { dir: path.join(dir, 'cache'), list: async () => rows, pathFor: (id) => files[id] || null, now: () => now, exists: async (ps) => ps.map((p) => !p.endsWith('gone.md')) };
		const H = new History(opts); await H.refresh(true); while (H.running || H.queue.length) await new Promise((r) => setTimeout(r, 10));
		const all = await H.query({ since: 0, max: 50 });
		assert.deepEqual(all.files.map((f) => path.basename(f.path)), ['new.mjs', 'old.mjs', 'shared.md'], 'a change outranks a look; the newer of two ties first; the removed file is left out');
		const sh = all.files.find((f) => f.path.endsWith('shared.md')); assert.deepEqual([sh.n, sh.nchats, sh.first, sh.last, sh.chats.map((c) => c.title)], [2, 2, T0 + 5000, now - 3600_000, ['New work', 'Old work']]);
		assert.equal(all.chats, 2); assert.deepEqual(all.building, { left: 0, total: 3, read: 2 });
		const day = await H.query({ since: now - 86400_000, max: 50 });
		assert.deepEqual(day.files.map((f) => path.basename(f.path)), ['new.mjs', 'shared.md']); assert.equal(day.files[1].nchats, 1, 'only the chat that touched it inside the window');
		await new Promise((r) => setTimeout(r, 50));
		const H2 = new History({ ...opts, list: async () => rows.slice(0, 2) }); let parsed = 0; const realRead = files.aaaaaaaa; await H2.refresh(true); while (H2.running || H2.queue.length) await new Promise((r) => setTimeout(r, 10));
		assert.equal((await H2.query({ since: 0 })).files.length, 3, 'from the cache'); assert.ok((await fs.readdir(path.join(dir, 'cache'))).includes('aaaaaaaa.json')); void parsed; void realRead;
		await fs.appendFile(files.bbbbbbbb, line(now, [use('Write', { file_path: 'newer.md', content: 'x' })]) + '\n'); await H2.refresh(true); while (H2.running || H2.queue.length) await new Promise((r) => setTimeout(r, 10));
		assert.ok((await H2.query({ since: 0 })).files.some((f) => f.path.endsWith('newer.md')), 'a grown transcript is read on from where it stopped');
	} finally { await fs.rm(dir, { recursive: true, force: true }); }
});
