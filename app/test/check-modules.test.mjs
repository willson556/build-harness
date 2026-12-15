// scripts/check-modules.mjs links the page's ES modules without running them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', '..', 'scripts', 'check-modules.mjs');
const realPublic = path.join(here, '..', 'public');
const run = (dir) => spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', script, dir], { encoding: 'utf8' });
function tree(files) {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'check-modules-'));
	for (const [n, src] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, n)), { recursive: true }); fs.writeFileSync(path.join(d, n), src); }
	return d;
}

test('a good pair of modules links', () => {
	const d = tree({ 'app.js': "import { a } from '/js/x.js';\nimport { b } from './js/x.js';\nexport const c = a + b;\n", 'js/x.js': 'export const a = 1; export const b = 2;\n' });
	const r = run(d);
	assert.equal(r.status, 0, r.stderr);
});
test('an import of a name the other module does not export fails and names it', () => {
	const d = tree({ 'app.js': "import { a, nope } from '/js/x.js';\n", 'js/x.js': 'export const a = 1;\n' });
	const r = run(d);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /nope/); assert.match(r.stderr, /app\.js/);
});
test('a missing file fails and names it', () => {
	const d = tree({ 'app.js': "import { a } from '/js/gone.js';\n", 'js/x.js': 'export const a = 1;\n' });
	const r = run(d);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /gone\.js/);
});
test('a bare specifier and a duplicate top-level name fail', () => {
	assert.notEqual(run(tree({ 'app.js': "import x from 'left-pad';\n" })).status, 0);
	const r = run(tree({ 'app.js': 'const q = 1; let q = 2;\n' }));
	assert.notEqual(r.status, 0); assert.match(r.stderr, /'q'/);
});
test('the real app/public links', () => {
	const r = run(realPublic);
	assert.equal(r.status, 0, r.stderr);
});
