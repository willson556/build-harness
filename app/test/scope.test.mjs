// test/scope.mjs: which perf groups and smoke checks a change needs, from the files it touches; and smoke-run's SMOKE_ONLY filter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scopeOf } from './scope.mjs';
import { CHECK_NAMES } from './smoke-run.mjs';

const S = (...files) => scopeOf(files, CHECK_NAMES);

test('a page module runs the boot checks and its own, and the page perf group', () => {
	const s = S('app/public/js/sidebar.js');
	assert.deepEqual(s.perf, ['page']);
	for (const n of ['smoke-stub', 'boot-stub', 'sidebar-stub', 'status-chip-stub']) assert.ok(s.smoke.includes(n), n);
	assert.ok(!s.smoke.includes('e2e-glide') && !s.smoke.includes('composer-stub'));
});

test('files the whole page shares, the harness, or an unknown page file mean the full smoke', () => {
	for (const f of ['app/public/app.js', 'app/public/app.css', 'app/public/index.html', 'app/public/js/core.js', 'app/test/page-stub.mjs', 'app/test/lib/browser.mjs', 'app/public/js/brand-new.js'])
		assert.equal(S(f).smoke, 'all', f);
});

test('server, docs, scripts and unit tests need no smoke; server code needs the api perf group', () => {
	const s = S('app/lib/chat.mjs', 'app/routes/sessions.mjs', 'docs/features/x.md', 'scripts/check.sh', 'app/test/feed.test.mjs');
	assert.deepEqual(s.perf, ['api']); assert.deepEqual(s.smoke, []);
	assert.deepEqual(S('CLAUDE.md').perf, []);
});

test('a changed smoke check runs itself; a * entry matches every check with that prefix; side pages run nothing', () => {
	assert.deepEqual(S('app/test/cards-stub.mjs').smoke, ['cards-stub']);
	const sess = S('app/public/js/session.js').smoke;
	assert.ok(CHECK_NAMES.filter((n) => n.startsWith('session-')).every((n) => sess.includes(n)) && sess.some((n) => n.startsWith('session-')));
	const v = S('app/public/voice/index.html'); assert.deepEqual(v.smoke, []); assert.deepEqual(v.perf, []);
	assert.equal(S('app/public/js/transcript.js').smoke.includes('e2e-glide'), true);
});

test('every check the map names exists in the runner (a renamed check must be renamed in the map too)', async () => {
	const src = (await import('node:fs')).readFileSync(path.join(import.meta.dirname, 'scope.mjs'), 'utf8');
	const names = new Set([...src.matchAll(/'([a-z][a-z0-9-]*(?:-stub|-\*)|e2e-[a-z0-9-]+)'/g)].map((m) => m[1]));
	for (const n of names) assert.ok(n.endsWith('*') ? CHECK_NAMES.some((c) => c.startsWith(n.slice(0, -1))) : CHECK_NAMES.includes(n), `${n} is not a smoke check`);
});

test('SMOKE_ONLY runs only the named checks, and refuses an unknown name', () => {
	const T = mkdtempSync(path.join(os.tmpdir(), 'scope-test-'));
	try {
		const list = path.join(T, 'l.json'), mk = (n) => ({ name: n, secs: 0, argv: ['node', '-e', `console.log('${n} ran')`] });
		writeFileSync(list, JSON.stringify([mk('a'), mk('b'), mk('c')]));
		const run = (only) => spawnSync('node', [path.join(import.meta.dirname, 'smoke-run.mjs')], { env: { ...process.env, SMOKE_CHECKS: list, SMOKE_ONLY: only, SMOKE_TMP: '' }, encoding: 'utf8', timeout: 20000 });
		const r = run('a,c');
		assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /a ran/); assert.match(r.stdout, /c ran/); assert.doesNotMatch(r.stdout, /b ran/);
		const bad = run('zz'); assert.equal(bad.status, 1); assert.match(bad.stdout, /no such check: zz/);
	} finally { rmSync(T, { recursive: true, force: true }); }
});

test('a golden or a split body runs the checks that own it; the server file that writes the page means the full smoke', () => {
	assert.deepEqual(S('app/test/sidebar-stub.golden.json').smoke, ['sidebar-stub']);
	const g = S('app/test/session-stub.golden.json').smoke, b = S('app/test/lib/shell-stub-body.mjs').smoke;
	assert.ok(g.length >= 2 && g.every((n) => n.startsWith('session-')), g.join(' '));
	assert.ok(b.length >= 2 && b.every((n) => n.startsWith('shell-')), b.join(' '));
	assert.equal(S('app/lib/page-html.mjs').smoke, 'all');
});
