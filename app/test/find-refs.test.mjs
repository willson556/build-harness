// node --test app/test/find-refs.test.mjs: links, paths and pictures written in chats (lib/search.mjs lineParts/refs) and the Quick
// thought search's merge of files, links and media (lib/find-refs.mjs). Throwaway files only; the stat is injected where time matters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
import { Index, lineParts } from '../lib/search.mjs';
import { makeFindRefs } from '../lib/find-refs.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'build-refs-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const TS = '2026-12-10T10:00:00.000Z', AT = Date.parse(TS);
const A = (t) => JSON.stringify({ type: 'assistant', timestamp: TS, message: { role: 'assistant', content: [{ type: 'text', text: t }] } });
const U = (t) => JSON.stringify({ type: 'user', timestamp: TS, message: { role: 'user', content: t } });

test('lineParts: refs from a reply and from his message; not from build\'s own messages', () => {
	const r = lineParts(A('See [the report](/home/x/report.pdf), `~/notes/plan.md`, https://example.com/docs/a and ![shot](/uploads/abc/shot.png)')).refs;
	const by = (k) => r.filter((x) => x.k === k).map((x) => x.r);
	assert.ok(by('f').includes('/home/x/report.pdf') && by('f').includes('~/notes/plan.md'), JSON.stringify(r));
	assert.deepEqual(by('p'), ['/uploads/abc/shot.png']);
	assert.ok(r.every((x) => x.at === AT));
	const u = lineParts(U('look at https://grafana.example.com/d/abc please')).refs;
	assert.deepEqual(u.map((x) => [x.k, x.r]), [['l', 'https://grafana.example.com/d/abc']]);
	const inj = lineParts(U('[Status update from build, not from Ben. Chats you handed work to just changed:]\n- "Check" (Home): done. See https://example.com/injected-only\n[Tell Ben briefly. Do not start any work because of this note.]'));
	assert.ok(!(inj.refs || []).some((x) => x.r.includes('injected-only')), 'build\'s own message points at nothing');
	assert.equal(lineParts(A('plain words only')).refs, null);
});

test('Index.refs: words in name, link text or path; one row per ref, newest chat', async () => {
	const f = (n, lines) => { const p = path.join(dir, n + '.jsonl'); writeFileSync(p, lines.join('\n') + '\n'); return p; };
	const rows = [{ id: 'a', file: f('a', [A('[Grafana board](https://grafana.example.com/d/abc) and `/tmp/notes/plan.md`')]), title: 't', project: 'p', account: 'x', last: 1 },
		{ id: 'b', file: f('b', [A('again `/tmp/notes/plan.md`')]), title: 'u', project: 'p', account: 'x', last: 2 }];
	const ix = new Index(path.join(dir, 'c')); ix.sync(rows); await ix.idle();
	let r = ix.refs(rows, 'grafana');
	assert.deepEqual(r.refs.map((x) => [x.k, x.t]), [['l', 'Grafana board']]);
	r = ix.refs(rows, 'plan notes');
	assert.equal(r.refs.length, 1); assert.equal(r.refs[0].r, '/tmp/notes/plan.md');
	assert.equal(ix.refs(rows, 'zzz').total, 0);
	const ix2 = new Index(path.join(dir, 'c')); ix2.sync(rows); await ix2.idle(); // from the cache file
	assert.equal(ix2.refs(rows, 'grafana').refs.length, 1);
});

// ---- find-refs ----
const base = path.join(dir, 'w'); mkdirSync(path.join(base, 'sub'), { recursive: true });
writeFileSync(path.join(base, 'alpha-report.md'), 'x'); writeFileSync(path.join(base, 'secret.env'), 'x'); writeFileSync(path.join(base, 'pic-alpha.png'), 'x');
const rowsF = [{ id: 'c1', cwd: base, title: 'One', project: 'p', account: 'personal', last: 1 }, { id: 'c2', cwd: base, title: 'Two', project: 'p', account: 'work', last: 2 }];
function mk({ refs = [], files = [], opened = [], pins = {}, hides = {}, ...o } = {}) {
	const chat = { searchRows: async () => rowsF, store: { session: (id) => ({ pins: pins[id], hides: hides[id] }) } };
	return makeFindRefs({ chat, searchRow: (r) => r, search: { files: async () => ({ files, total: files.length }), refs: async () => ({ refs, total: refs.length }) },
		recentFiles: { list: async () => ({ items: opened }) }, shown: (p) => !p.endsWith('.env'), HOME: os.homedir(), DATA: dir, FILE_ROOTS: [dir], ...o });
}
const NOW = Date.now();

test('find-refs: merged per path, how order, relative resolved, hidden/remote/missing/folder dropped', async () => {
	const fr = mk({
		refs: [{ k: 'f', r: 'alpha-report.md', t: '', at: NOW - 5, by: 'c', id: 'c1' }, { k: 'f', r: path.join(base, 'secret.env'), at: NOW, id: 'c1' }, { k: 'f', r: 'host:/srv/alpha.md', at: NOW, id: 'c1' },
			{ k: 'f', r: path.join(base, 'alpha-gone.md'), at: NOW, id: 'c1' }, { k: 'f', r: path.join(base, 'sub'), at: NOW, id: 'c1' }],
		files: [{ path: path.join(base, 'alpha-report.md'), at: NOW - 100, edit: true, id: 'c2' }],
		opened: [{ path: path.join(base, 'alpha-report.md'), name: 'alpha-report.md', at: NOW - 50, session: 'c1' }],
		pins: { c1: [{ kind: 'file', ref: path.join(base, 'sub'), at: NOW - 9 }] },
	});
	const r = await fr('alpha', {});
	const f = r.items.filter((x) => x.kind === 'file');
	const rep = f.find((x) => x.name === 'alpha-report.md');
	assert.deepEqual(rep.how, ['opened', 'edited', 'linked']);
	assert.equal(rep.chat.id, 'c1');
	assert.equal(f.filter((x) => x.name === 'alpha-report.md').length, 1);
	assert.ok(!f.some((x) => /secret|gone|alpha\.md/.test(x.path)), 'hidden, missing and remote left out');
	assert.ok(!f.some((x) => x.path === path.join(base, 'sub') && !x.how.includes('pinned')));
});

test('find-refs: a folder shows when pinned; media kind; account filter; links redacted', async () => {
	const key = 'sk-ant-api03-' + 'a1B2c3D4'.repeat(6);
	const fr = mk({
		refs: [{ k: 'l', r: `https://example.com/alpha?token=${key}`, t: '', at: NOW, id: 'c2' }, { k: 'l', r: 'https://example.com/alpha.png', t: 'alpha pic', at: NOW, id: 'c1' }, { k: 'f', r: 'pic-alpha.png', at: NOW, id: 'c1' }],
		pins: { c1: [{ kind: 'file', ref: path.join(base, 'sub'), at: NOW, label: 'alpha folder' }] },
	});
	const all = await fr('alpha', {});
	assert.ok(all.items.find((x) => x.kind === 'file' && x.path === path.join(base, 'sub') && x.dir));
	const m = all.items.find((x) => x.kind === 'media'); assert.equal(m.media, 'image');
	const l = all.items.filter((x) => x.kind === 'link');
	assert.equal(l.length, 2); assert.ok(l.every((x) => x.href.startsWith('https://')));
	const tok = l.find((x) => x.href.includes('token='));
	assert.ok(tok.href.includes(key) && !tok.show.includes(key) && tok.show.includes('[redacted]'), tok.show);
	const per = await fr('alpha', { account: 'personal' });
	assert.ok(!per.items.some((x) => x.href?.includes('token=')), 'only a work chat has it');
	assert.ok(per.items.some((x) => x.kind === 'media'));
	assert.equal((await fr('', {})).items.length, 0);
});

test('find-refs: stat cache (30 s) and a stalled stat counts as missing', async () => {
	let calls = 0, stall = false, t = NOW;
	const fs = { stat: (p) => { calls++; return stall ? new Promise(() => {}) : Promise.resolve({ isDirectory: () => false }); }, realpath: async (p) => p };
	const fr = mk({ files: [{ path: path.join(base, 'alpha-report.md'), at: NOW, edit: false, id: 'c1' }], fs, now: () => t, timeoutMs: 20 });
	assert.equal((await fr('alpha', {})).items.length, 1);
	await fr('alpha', {}); assert.equal(calls, 1, 'cached');
	t += 31_000; stall = true;
	const r = await fr('alpha', {});
	assert.equal(r.items.length, 0, 'slow = missing'); assert.equal(calls, 2);
});

test('find-refs: counts are verified only, `more` says there are further ones; zero verified is zero', async () => {
	const names = Array.from({ length: 6 }, (_, i) => `beta-${i}.md`); for (const n of names.slice(0, 4)) writeFileSync(path.join(base, n), 'x');
	const fr = mk({ files: names.map((n, i) => ({ path: path.join(base, n), at: NOW - i, edit: true, id: 'c1' })).concat([{ path: path.join(base, 'gamma-no.md'), at: NOW, edit: true, id: 'c1' }]) });
	let r = await fr('beta', { limit: 2 });
	assert.equal(r.items.length, 2); assert.deepEqual([r.counts.file, r.more.file], [r.counts.file, true]); assert.ok(r.counts.file >= 2);
	r = await fr('gamma', {}); assert.equal(r.counts.file, 0); assert.equal(r.more.file, false);
	r = await fr('beta', { limit: 20 }); assert.equal(r.counts.file, 4); assert.equal(r.more.file, false, 'all 6 checked, 2 missing');
});

test('find-refs: one deadline for the pass (partial), checks go on filling the cache; a refused nas probe is unknown, not missing', async () => {
	let release; const gate = new Promise((r) => { release = r; }); let calls = 0;
	const fs = { stat: async () => { calls++; await gate; return { isDirectory: () => false }; }, realpath: async (p) => p };
	const fr = mk({ files: [{ path: path.join(base, 'alpha-report.md'), at: NOW, edit: true, id: 'c1' }], fs, deadlineMs: 30, timeoutMs: 5000 });
	const r = await fr('alpha', {}); assert.equal(r.partial, true); assert.equal(r.items.length, 0);
	release(); await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
	const r2 = await fr('alpha', {}); assert.equal(r2.items.length, 1); assert.equal(r2.partial, undefined); assert.equal(calls, 1);
	let busy = true, n = 0;
	const nas = { on: () => true, stat: async () => { n++; return busy ? { ok: false, busy: true } : { ok: true, value: { isDirectory: () => false } }; }, realpath: async (p) => ({ ok: true, value: p }) };
	const fr2 = mk({ files: [{ path: path.join(base, 'alpha-report.md'), at: NOW, edit: true, id: 'c1' }], nas, deadlineMs: 100 });
	const b = await fr2('alpha', {}); assert.equal(b.partial, true); assert.equal(b.items.length, 0); assert.ok(n >= 2, 'a refused probe is asked again until the deadline');
	busy = false; const n0 = n; const ok = await fr2('alpha', {}); assert.equal(ok.items.length, 1, 'refusal was not cached'); assert.equal(n - n0, 1);
	// refused once, then free: the same answer finds it (the retry inside one pass)
	let left = 1; const nas2 = { on: () => true, stat: async () => (left-- > 0 ? { ok: false, busy: true } : { ok: true, value: { isDirectory: () => false } }), realpath: async (p) => ({ ok: true, value: p }) };
	const r3 = await mk({ files: [{ path: path.join(base, 'alpha-report.md'), at: NOW, edit: true, id: 'c1' }], nas: nas2 })('alpha', {});
	assert.equal(r3.items.length, 1); assert.equal(r3.partial, undefined);
});

test('find-refs: uploads, noise rules and the account pick', async () => {
	writeFileSync(path.join(dir, 'note.txt'), 'x'); mkdirSync(path.join(dir, 'uploads', 'u1'), { recursive: true });
	writeFileSync(path.join(dir, 'uploads', 'u1', 'alpha.pdf'), 'x'); writeFileSync(path.join(dir, 'uploads', 'u1', 'alpha.png'), 'x');
	mkdirSync(path.join(base, 'testdir'), { recursive: true }); writeFileSync(path.join(base, 'testdir', 'zzz.md'), 'x'); writeFileSync(path.join(base, 'test-notes.md'), 'x');
	const fr = mk({
		refs: [{ k: 'p', r: '/uploads/u1/alpha.pdf', t: '', at: NOW, id: 'c1' }, { k: 'p', r: '/uploads/u1/alpha.png', t: '', at: NOW, id: 'c1' },
			{ k: 'l', r: 'http://localhost:3009/alpha', t: 'alpha local', at: NOW, id: 'c1' }, { k: 'l', r: 'https://192.168.1.5/alpha', t: '', at: NOW, id: 'c1' },
			{ k: 'f', r: path.join(base, 'testdir', 'zzz.md'), at: NOW, id: 'c1' }, { k: 'f', r: path.join(base, 'test-notes.md'), at: NOW - 1, id: 'c2' }],
		files: [{ path: path.join(base, 'testdir', 'zzz.md'), at: NOW, edit: false, id: 'c1' }],
		pins: { c1: [{ kind: 'link', ref: 'http://localhost:3009/alpha', label: 'alpha pinned', at: NOW }] },
	});
	const r = await fr('alpha', {});
	assert.equal(r.items.find((x) => x.upload && x.name === 'alpha.pdf').kind, 'file');
	assert.equal(r.items.find((x) => x.upload && x.name === 'alpha.png').kind, 'media');
	assert.deepEqual(r.items.filter((x) => x.kind === 'link').map((x) => x.href), ['http://localhost:3009/alpha'], 'private links only when pinned');
	const t = await fr('test', {});
	assert.ok(t.items.some((x) => x.name === 'test-notes.md'));
	assert.ok(!t.items.some((x) => x.name === 'zzz.md'), 'a path-only match of a read or linked file is noise');
	const w = await fr('test', { account: 'work' });
	assert.equal(w.items.find((x) => x.name === 'test-notes.md').chat.id, 'c2');
	const p = await fr('test', { account: 'personal' });
	assert.ok(!p.items.some((x) => x.name === 'test-notes.md'), 'only a work chat has it');
});
