// lib/host-claude-swap.mjs: the updater putting the new image's claude on a Linux host (temp file + rename, old one kept, put back on rollback),
// with real files and a fake claude script, no Docker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { swapHostClaude, restoreHostClaude, HOST_BIN } from '../lib/host-claude-swap.mjs';

const run = promisify(execFile);
const fake = (v) => `#!/bin/sh\necho "${v} (Claude Code)"\n`;
const versionOf = async (f) => (await run(f, ['--version'])).stdout.trim();
async function setup({ installed = true } = {}) {
	const d = await fs.mkdtemp(path.join(os.tmpdir(), 'hcs-')), mount = path.join(d, 'install'), backup = path.join(d, 'backup');
	await fs.mkdir(path.join(mount, 'runner/bin'), { recursive: true });
	if (installed) { await fs.writeFile(path.join(mount, HOST_BIN), fake('2.1.325')); await fs.chmod(path.join(mount, HOST_BIN), 0o755); }
	return { d, mount, backup, bin: path.join(mount, HOST_BIN) };
}

test('swap: the new claude replaces the old by rename, the old one is kept, a rollback puts it back', async () => {
	const t = await setup(); const owned = [];
	const r = await swapHostClaude({ mount: t.mount, backup: t.backup, expect: '2.1.347 (Claude Code)', versionOf, own: async (p) => owned.push(p), copyOut: (dst) => fs.writeFile(dst, fake('2.1.347')) });
	assert.deepEqual(r, { replaced: true, from: '2.1.325 (Claude Code)', to: '2.1.347 (Claude Code)' });
	assert.equal(await versionOf(t.bin), '2.1.347 (Claude Code)');
	assert.equal(((await fs.stat(t.bin)).mode & 0o777), 0o755);
	assert.ok(owned.length >= 1, 'chowned to the install user');
	assert.equal(await fs.access(`${t.bin}.new`).then(() => 1, () => 0), 0, 'no temp file left');
	assert.equal(await restoreHostClaude({ mount: t.mount, backup: t.backup }), true);
	assert.equal(await versionOf(t.bin), '2.1.325 (Claude Code)', 'rollback: the old claude is back');
	await fs.rm(t.d, { recursive: true, force: true });
});

test('swap: a running claude keeps its file (rename, not overwrite)', async () => {
	const t = await setup(); const before = (await fs.stat(t.bin)).ino;
	await swapHostClaude({ mount: t.mount, backup: t.backup, versionOf, copyOut: (dst) => fs.writeFile(dst, fake('2.1.347')) });
	assert.notEqual((await fs.stat(t.bin)).ino, before);
	await fs.rm(t.d, { recursive: true, force: true });
});

test('swap: a copy that fails, does not run or is the wrong version throws and leaves the old claude in place', async () => {
	for (const [what, copyOut, expect] of [
		['docker cp fails', async () => { throw new Error('docker cp failed'); }, null],
		['does not run', (dst) => fs.writeFile(dst, 'not a program'), null],
		['wrong version', (dst) => fs.writeFile(dst, fake('2.1.300')), '2.1.347 (Claude Code)'],
	]) {
		const t = await setup();
		await assert.rejects(swapHostClaude({ mount: t.mount, backup: t.backup, versionOf, copyOut, expect }), /could not put the new claude on the host/, what);
		assert.equal(await versionOf(t.bin), '2.1.325 (Claude Code)', `${what}: old claude untouched`);
		assert.equal(await fs.access(`${t.bin}.new`).then(() => 1, () => 0), 0, `${what}: temp file removed`);
		await fs.rm(t.d, { recursive: true, force: true });
	}
});

test('swap: an install whose runner claude is not in the install folder is skipped, and there is nothing to restore', async () => {
	const t = await setup({ installed: false }); let copied = false;
	const r = await swapHostClaude({ mount: t.mount, backup: t.backup, versionOf, copyOut: async () => { copied = true; } });
	assert.match(r.skipped, /install\.sh/); assert.equal(copied, false);
	assert.equal(await restoreHostClaude({ mount: t.mount, backup: t.backup }), false);
	await fs.rm(t.d, { recursive: true, force: true });
});
