// lib/folders.mjs: where Move may take a chat (any folder; a missing one made only with `create`, only where a project belongs,
// judged on the real path, and only when the caller runs make()).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { moveFolder, completeFolder, pathLike } from '../lib/folders.mjs';

const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-folders-');
const home = `${D}/home`, projects = `${D}/ws`, scratch = `${D}/home/.local/scratch`, tmp = `${D}/tmp`;
for (const d of [home, `${projects}/alpha`, scratch, tmp, `${D}/elsewhere/old`, `${home}/.ssh`]) mkdirSync(d, { recursive: true });
writeFileSync(`${projects}/afile`, 'x');
symlinkSync(`${D}/elsewhere`, `${projects}/link`);
let refreshed = 0;
const opts = { home, projects, scratch, tmp, refresh: async () => { refreshed++; } };
const made = async (want, o = {}) => { const r = await moveFolder(want, { ...opts, create: true, ...o }); assert.equal(typeof r.make, 'function'); assert.ok(!existsSync(r.cwd), 'nothing made before make()'); await r.make(); assert.ok(existsSync(r.cwd)); return r.cwd; };
test.after(() => rmSync(D, { recursive: true, force: true }));

test('a bare name is a workspace folder; an existing one is used as it is', async () => {
	assert.deepEqual(await moveFolder('alpha', opts), { cwd: `${projects}/alpha`, created: false, make: null });
	assert.deepEqual(await moveFolder(' alpha ', { ...opts, create: true }), { cwd: `${projects}/alpha`, created: false, make: null });
	await assert.rejects(moveFolder('beta', opts), (e) => e.status === 400 && /no folder/.test(e.message), 'missing without create');
	assert.ok(!existsSync(`${projects}/beta`));
});

test('create plans a new project folder (and a nested one); make() makes it and refreshes the picker', async () => {
	refreshed = 0;
	assert.equal(await made('beta'), `${projects}/beta`);
	assert.equal(await made('gamma/sub'), `${projects}/gamma/sub`);
	assert.equal(refreshed, 2);
	assert.equal((await moveFolder('delta', { ...opts, create: true })).created, true);
	assert.ok(!existsSync(`${projects}/delta`), 'a plan whose make() never runs leaves nothing behind');
});

test('a full path or ~ path: any existing folder; new ones only where projects belong', async () => {
	assert.equal((await moveFolder(`${D}/elsewhere/old`, opts)).cwd, `${D}/elsewhere/old`);
	assert.equal((await moveFolder('~', opts)).cwd, home);
	refreshed = 0;
	assert.equal(await made('~/code/new'), `${home}/code/new`);
	assert.equal(await made(`${tmp}/t1`), `${tmp}/t1`);
	assert.equal(await made(`${scratch}/s1`), `${scratch}/s1`, 'Scratch may sit under a hidden folder');
	assert.equal(refreshed, 0, 'only a workspace folder refreshes the picker');
	await assert.rejects(moveFolder('~/clutter', { ...opts, create: true }), /straight in/);
	await assert.rejects(moveFolder(`${home}/clutter2`, { ...opts, create: true }), /straight in/);
	await assert.rejects(moveFolder('~/.ssh/x', { ...opts, create: true }), /not in one/, 'never under a hidden home folder');
	await assert.rejects(moveFolder('~/.config/new/x', { ...opts, create: true }), /not in one/);
	await assert.rejects(moveFolder(`${D}/elsewhere/new`, { ...opts, create: true }), /not in one/);
	const blocked = await moveFolder('blk', { ...opts, create: true }); symlinkSync(`${D}/nowhere/x`, `${projects}/blk`); // a dangling link appears before make(): EEXIST
	await assert.rejects(blocked.make(), (e) => e.status === 400 && /could not make/.test(e.message), 'a failed mkdir is a 400, not a 500');
});

test('symlinks: judged on the real path', async () => {
	await assert.rejects(moveFolder('link/new', { ...opts, create: true }), /not in one/, 'a workspace link pointing outside does not count as the workspace');
	assert.ok(!existsSync(`${D}/elsewhere/new`));
	assert.equal((await moveFolder('link/old', opts)).cwd, `${projects}/link/old`, 'an existing folder through a link is fine');
});

test('refused: escaping the workspace with a relative path, the workspace itself, a file, empty input', async () => {
	await assert.rejects(moveFolder('../elsewhere/old', { ...opts, create: true }), /stay inside the workspace/);
	await assert.rejects(moveFolder('.', opts), /stay inside the workspace/);
	await assert.rejects(moveFolder('afile', opts), /a file, not a folder/);
	await assert.rejects(moveFolder(`${projects}/afile/x`, { ...opts, create: true }), (e) => e.status === 400);
	await assert.rejects(moveFolder('', opts), /say which folder/);
	await assert.rejects(moveFolder('a\0b', opts), /not a folder path/);
	assert.equal(path.basename((await moveFolder(`${projects}/alpha/`, opts)).cwd), 'alpha');
});

/* ---------- completeFolder: path completion from the disk ---------- */
test('completion lists sub-folders of the typed folder: prefix first, then contained; folders without chats; files and dot folders left out', async () => {
	for (const d of ['Projects-x', 'proj-b', 'myproj', 'proj-a', '.projhidden']) mkdirSync(`${home}/${d}`, { recursive: true });
	writeFileSync(`${home}/proj-file`, 'x'); symlinkSync(`${home}/proj-a`, `${home}/proj-link`); symlinkSync(`${D}/nowhere`, `${home}/proj-dead`);
	const r = await completeFolder('~/proj', { home, projects });
	assert.equal(r.dir, home); assert.equal(r.exists, false);
	assert.deepEqual(r.items.map((i) => i.name), ['proj-a', 'proj-b', 'proj-link', 'Projects-x', 'myproj']);
	assert.deepEqual(r.items[0], { name: 'proj-a', path: `${home}/proj-a`, show: '~/proj-a' });
	assert.deepEqual((await completeFolder('~/.proj', { home, projects })).items.map((i) => i.name), ['.projhidden'], 'a dot asks for hidden ones');
	const all = await completeFolder('~/', { home, projects });
	assert.equal(all.exists, true); assert.ok(all.items.some((i) => i.name === 'code') && !all.items.some((i) => i.name.startsWith('.')));
	assert.equal((await completeFolder('~/proj-a', { home, projects })).exists, true, 'an exact name: that folder exists');
});

test('completion: a project/sub name is under the workspace; absolute paths anywhere; a missing folder is just empty', async () => {
	const r = await completeFolder('alpha/', { home, projects });
	assert.equal(r.dir, `${projects}/alpha`); assert.deepEqual(r.items, []);
	mkdirSync(`${projects}/alpha/src`); assert.deepEqual((await completeFolder('alpha/s', { home, projects })).items, [{ name: 'src', path: `${projects}/alpha/src`, show: 'alpha/src' }], 'typed relative: shown relative');
	assert.deepEqual((await completeFolder(`${D}/else`, { home, projects })).items.map((i) => i.path), [`${D}/elsewhere`]);
	const miss = await completeFolder(`${D}/nope/x`, { home, projects });
	assert.deepEqual([miss.exists, miss.items], [false, []]);
	assert.deepEqual((await completeFolder('alpha', { home, projects })).items, [], 'a bare word is not a path (the page fuzzy-matches projects)');
	for (const t of ['~', '~/x', '/x', 'a/b']) assert.ok(pathLike(t), t);
	for (const t of ['alpha', 'fix the a/b bug', '']) assert.ok(!pathLike(t), t);
});


test('completion: a relative path cannot list outside the workspace; a long list says how many more', async () => {
	assert.deepEqual((await completeFolder('alpha/../../', { home, projects })).items, []);
	for (let i = 0; i < 45; i++) mkdirSync(`${home}/many/d${i}`, { recursive: true });
	const r = await completeFolder('~/many/d', { home, projects });
	assert.equal(r.items.length, 40); assert.equal(r.more, 5); assert.equal(r.items[0].name, 'd0'); assert.equal(r.items[2].name, 'd2', 'numeric order');
	for (const t of ['w/o a doubt', 'css/js bug', '~5 people asked', '~foo']) assert.ok(!pathLike(t), t);
});
