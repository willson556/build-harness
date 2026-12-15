import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as SP from '../lib/shared-prompt.mjs';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'sp-test-'));

test('ensureImport creates a missing CLAUDE.md holding only the import', () => {
	const d = tmp(), file = path.join(d, 'shared.md'), acct = path.join(d, 'acct');
	assert.equal(SP.ensureImport(acct, file), 'added');
	const t = readFileSync(path.join(acct, 'CLAUDE.md'), 'utf8');
	assert.equal(t.split('\n')[0], `@${file}`);
	assert.ok(SP.hasImport(t, file));
});

test('ensureImport puts the import above existing notes once, and keeps them', () => {
	const d = tmp(), file = path.join(d, 'shared.md'), acct = path.join(d, 'acct');
	mkdirSync(acct); writeFileSync(path.join(acct, 'CLAUDE.md'), '# my notes\nkeep me\n');
	assert.equal(SP.ensureImport(acct, file), 'added');
	assert.equal(SP.ensureImport(acct, file), 'present');
	const t = readFileSync(path.join(acct, 'CLAUDE.md'), 'utf8');
	assert.equal(t.split(`@${file}`).length, 2, 'one import line');
	assert.ok(t.startsWith(`@${file}\n`));
	assert.ok(t.endsWith('# my notes\nkeep me\n'));
});

test('hasImport accepts the ~ form and ignores the path inside prose', () => {
	const file = path.join(os.homedir(), '.config/claude-shared/CLAUDE.md');
	assert.ok(SP.hasImport('@~/.config/claude-shared/CLAUDE.md\n', file));
	assert.ok(SP.hasImport(`  @${file}  \n`, file));
	assert.ok(!SP.hasImport(`see @${file} for more`, file));
	assert.ok(!SP.hasImport('', file));
});

test('ensureImports covers every account and reports per account', () => {
	const d = tmp(), file = path.join(d, 'shared.md');
	const accts = [{ name: 'a', dir: path.join(d, 'a') }, { name: 'b', dir: path.join(d, 'b') }];
	assert.deepEqual(SP.ensureImports(accts, file), { a: 'added', b: 'added' });
	assert.deepEqual(SP.importState(accts, file).map((x) => x.imports), [true, true]);
});

test('readShared / writeShared round trip, limits and normalising', async () => {
	const d = tmp(), file = path.join(d, 'sub', 'shared.md');
	assert.equal((await SP.readShared(file)).text, '');
	const r = await SP.writeShared('line one\r\nline two\n\n\n', file);
	assert.equal(r.text, 'line one\nline two\n');
	assert.ok(r.at > 0);
	assert.equal((await SP.writeShared('   ', file)).text, '');
	assert.ok(existsSync(file));
	await assert.rejects(SP.writeShared('x'.repeat(SP.MAX + 1), file), /Too long/);
	await assert.rejects(SP.writeShared(42, file), /string/);
});

test('claudeMd: no dir means ~/.claude', () => {
	assert.equal(SP.claudeMd(null), path.join(os.homedir(), '.claude', 'CLAUDE.md'));
});

test('a symlinked CLAUDE.md or shared file stays a link, and the file mode is kept', async () => {
	const { symlinkSync, lstatSync, statSync, chmodSync } = await import('node:fs');
	const d = tmp(), real = path.join(d, 'dotfiles'), acct = path.join(d, 'acct');
	mkdirSync(real); mkdirSync(acct);
	writeFileSync(path.join(real, 'CLAUDE.md'), 'mine\n'); chmodSync(path.join(real, 'CLAUDE.md'), 0o600);
	symlinkSync(path.join(real, 'CLAUDE.md'), path.join(acct, 'CLAUDE.md'));
	const file = path.join(d, 'shared.md');
	assert.equal(SP.ensureImport(acct, file), 'added');
	assert.ok(lstatSync(path.join(acct, 'CLAUDE.md')).isSymbolicLink());
	assert.ok(readFileSync(path.join(real, 'CLAUDE.md'), 'utf8').startsWith(`@${file}\n`));
	assert.equal(statSync(path.join(real, 'CLAUDE.md')).mode & 0o777, 0o600);
	writeFileSync(path.join(real, 's.md'), 'old\n'); symlinkSync(path.join(real, 's.md'), file);
	await SP.writeShared('new', file);
	assert.ok(lstatSync(file).isSymbolicLink());
	assert.equal(readFileSync(path.join(real, 's.md'), 'utf8'), 'new\n');
});

test('saves at once all land, the last one wins, no temp files left; long whitespace is quick', async () => {
	const { readdirSync } = await import('node:fs');
	const d = tmp(), file = path.join(d, 'shared.md');
	const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => SP.writeShared(`v${i}`, file)));
	assert.equal(rs.length, 20);
	assert.equal(readFileSync(file, 'utf8'), 'v19\n');
	assert.deepEqual(readdirSync(d), ['shared.md']);
	const t0 = Date.now(); await SP.writeShared(' '.repeat(99_999) + 'x', file);
	assert.ok(Date.now() - t0 < 500, 'no backtracking stall');
});

test('a shared file in the temp dir is never linked into a profile outside it', () => {
	const d = tmp(), file = path.join(d, 'shared.md');
	assert.match(SP.ensureImport(null, file), /^skipped/); // ~/.claude: refused before anything is read or written
	assert.match(SP.ensureImport(path.join(os.homedir(), '.claude-work'), file), /^skipped/);
});
