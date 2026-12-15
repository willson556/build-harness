// lib/host-history.mjs: a Windows host's Claude Code history in a Linux container (fake host folders in a temp dir)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseMap, toContainer, toHost, mapCwd, claudeKey, headCwd, resumeCwd, HostHistory } from '../lib/host-history.mjs';
import { mentions } from '../lib/fileguess.mjs';

const MAP = parseMap('C:\\Users\\you\\code=/workspace; D:/src/=/src, bad-pair, E:\\x=relative');
const ID = '11111111-2222-4333-8444-555555555555';
const line = (o) => JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' }, uuid: 'u1', parentUuid: null, sessionId: ID, ...o }) + '\n';

async function fixture() {
	const root = mkdtempSync(path.join(os.tmpdir(), 'hosthist-'));
	const mount = path.join(root, 'host'), projects = path.join(root, 'ctr', 'projects');
	const add = async (key, body, id = ID) => { await fsp.mkdir(path.join(mount, key), { recursive: true }); await fsp.writeFile(path.join(mount, key, `${id}.jsonl`), body); };
	await add('C--Users-you-code-app', 'not json at all\n' + line({ cwd: 'C:\\Users\\you\\code\\app' }));
	await add('c--users-you-code-lower', line({ cwd: 'c:\\users\\you\\code\\lower' }));
	await add('C--Users-you-Desktop', line({ cwd: 'C:\\Users\\you\\Desktop' })); // outside every mapped folder
	await add('D--src-tool', line({ cwd: 'D:\\src\\tool' }));
	await fsp.mkdir(path.join(mount, 'C--Users-you-code-empty', 'memory'), { recursive: true }); // memory only, no chat yet
	const hh = new HostHistory({ map: MAP, mount, projectsDir: projects, log: { error() {} } });
	return { root, mount, projects, add, hh, done: () => fsp.rm(root, { recursive: true, force: true }) };
}

test('parseMap keeps valid pairs, longest Windows folder first', () => {
	assert.deepEqual(MAP.map((m) => [m.win, m.ctr]), [['C:\\Users\\you\\code', '/workspace'], ['D:\\src', '/src']]);
	assert.deepEqual(parseMap(''), []);
});

test('Windows <-> container paths, case-insensitive prefix', () => {
	assert.equal(toContainer('C:\\Users\\you\\code\\x\\y', MAP), '/workspace/x/y');
	assert.equal(toContainer('c:\\USERS\\you\\code\\X', MAP), '/workspace/X');
	assert.equal(toContainer('C:/Users/you/code', MAP), '/workspace');
	assert.equal(toContainer('C:\\Users\\you\\codex', MAP), null); // a longer name, not a subfolder
	assert.equal(toContainer('C:\\Users\\you\\Desktop', MAP), null);
	assert.equal(toContainer('/workspace/x', MAP), null);
	assert.equal(toHost('/workspace/x/y', MAP), 'C:\\Users\\you\\code\\x\\y');
	assert.equal(toHost('/workspace', MAP), 'C:\\Users\\you\\code');
	assert.equal(toHost('/workspacex', MAP), null);
	assert.equal(mapCwd('C:\\Users\\you\\code\\x', MAP), '/workspace/x');
	assert.equal(mapCwd('/home/build', MAP), '/home/build');
	assert.equal(mapCwd('C:\\Other', MAP), 'C:\\Other');
	assert.equal(mapCwd('C:\\Users\\you\\code\\x', []), 'C:\\Users\\you\\code\\x');
	assert.equal(claudeKey('C:\\Users\\you\\code\\x'), 'C--Users-you-code-x');
	assert.equal(toContainer('C:\\Users\\you\\code\\..\\secret', MAP), null); // could climb out: not mapped
	assert.equal(toContainer('C:\\Users\\you\\code\\.\\x', MAP), '/workspace/x');
	const root = parseMap('C:\\=/c');
	assert.equal(toHost('/c', root), 'C:\\'); assert.equal(claudeKey(toHost('/c', root)), 'C--');
	assert.equal(toHost('/c/x', root), 'C:\\x'); assert.equal(toContainer('C:\\x', root), '/c/x');
});

test('headCwd skips a malformed line and reads the first cwd', async () => {
	const f = await fixture();
	try {
		assert.equal(await headCwd(path.join(f.mount, 'C--Users-you-code-app', `${ID}.jsonl`)), 'C:\\Users\\you\\code\\app');
		assert.equal(await headCwd(path.join(f.mount, 'nope.jsonl')), null);
		// a first line longer than the 64 KB head: the cwd before the cut still counts
		const big = path.join(f.root, 'big.jsonl');
		await fsp.writeFile(big, '{"cwd":"C:\\\\Users\\\\you\\\\code\\\\big","message":"' + 'x'.repeat(100_000) + '"}\n');
		assert.equal(await headCwd(big), 'C:\\Users\\you\\code\\big');
	} finally { await f.done(); }
});

test('scan links mapped folders by the container key, ignores unmapped ones, and is idempotent', async () => {
	const f = await fixture();
	try {
		assert.equal(await f.hh.scan(), 3);
		const names = (await fsp.readdir(f.projects)).sort();
		assert.deepEqual(names, ['-src-tool', '-workspace-app', '-workspace-lower']);
		assert.equal(await fsp.readlink(path.join(f.projects, '-workspace-app')), path.join(f.mount, 'C--Users-you-code-app'));
		// the transcript is reachable through the link, by the key claude in the container computes from its cwd
		const body = await fsp.readFile(path.join(f.projects, claudeKey('/workspace/app'), `${ID}.jsonl`), 'utf8');
		assert.match(body, /code\\\\app/);
		assert.equal(await f.hh.scan(), 0); // nothing changed: no head read, no new link
		// a folder that gets its first chat later is picked up when its mtime changes
		await f.add('C--Users-you-code-empty', line({ cwd: 'C:\\Users\\you\\code\\empty' }));
		assert.equal(await f.hh.scan(), 1);
		assert.ok((await fsp.lstat(path.join(f.projects, '-workspace-empty'))).isSymbolicLink());
		// a transcript whose cwd line comes after it was made (the folder's mtime does not change): found on a later scan
		const late = path.join(f.mount, 'C--Users-you-code-late'); await fsp.mkdir(late); const t = path.join(late, `${ID}.jsonl`);
		await fsp.writeFile(t, '{"type":"queue-operation"}\n');
		assert.equal(await f.hh.scan(), 0);
		await fsp.appendFile(t, line({ cwd: 'C:\\Users\\you\\code\\late' }));
		assert.equal(await f.hh.scan(), 1);
	} finally { await f.done(); }
});

test("a folder of build's own with the same key is left alone", async () => {
	const f = await fixture();
	try {
		await fsp.mkdir(path.join(f.projects, '-workspace-app'), { recursive: true });
		await f.hh.scan();
		assert.ok((await fsp.lstat(path.join(f.projects, '-workspace-app'))).isDirectory());
		assert.ok(!(await fsp.lstat(path.join(f.projects, '-workspace-app'))).isSymbolicLink());
		assert.equal(await f.hh.ensure('/workspace/app'), false); // not shared: build's own folder wins, said in the log
	} finally { await f.done(); }
});

test('ensure: a new chat in a mapped folder gets a host folder named by the WINDOWS key, and the link', async () => {
	const f = await fixture();
	try {
		assert.equal(await f.hh.ensure('/workspace/newproj'), true);
		assert.ok((await fsp.stat(path.join(f.mount, 'C--Users-you-code-newproj'))).isDirectory());
		assert.equal(await fsp.readlink(path.join(f.projects, '-workspace-newproj')), path.join(f.mount, 'C--Users-you-code-newproj'));
		// a transcript claude writes in the container lands in the host's folder
		await fsp.writeFile(path.join(f.projects, '-workspace-newproj', `${ID}.jsonl`), line({ cwd: '/workspace/newproj' }));
		assert.ok(await fsp.stat(path.join(f.mount, 'C--Users-you-code-newproj', `${ID}.jsonl`)));
		assert.equal(await f.hh.ensure('/workspace/newproj'), true); // again: nothing new
		assert.equal(await f.hh.ensure('/home/build'), false); // unmapped: nothing made
		assert.equal(await f.hh.ensure('/workspace/app'), true); // the host already has it (C--Users-you-code-app)
		// the host has the folder spelled with a small drive letter: that one is used, no second folder
		assert.equal(await f.hh.ensure('/workspace/lower'), true);
		assert.equal(await fsp.readlink(path.join(f.projects, '-workspace-lower')), path.join(f.mount, 'c--users-you-code-lower'));
		assert.ok(!(await fsp.readdir(f.mount)).includes('C--Users-you-code-lower'));
		// the folder ensure made resolves from build's own container cwd on the next scan (linked already: kept)
		await f.hh.scan();
		assert.equal(await fsp.readlink(path.join(f.projects, '-workspace-newproj')), path.join(f.mount, 'C--Users-you-code-newproj'));
	} finally { await f.done(); }
});

test('off without both settings', async () => {
	const hh = new HostHistory({ map: MAP, mount: '', projectsDir: '/nowhere' });
	assert.equal(hh.on, false); assert.equal(await hh.scan(), 0); assert.equal(await hh.ensure('/workspace/x'), false);
});

test('fileguess counts a Windows cwd only when HOST_PATH_MAP maps it (none here)', () => {
	const text = '{"cwd":"C:\\\\Users\\\\you\\\\code\\\\x"}\n{"cwd":"/srv/y"}';
	assert.deepEqual(mentions(text, 'a.txt', '/home/u').cwds, ['/srv/y']);
});

test('c:\\ and C:\\ folders of the same container folder: both are linked, the second as an alias; a real conflict is still said once', async () => {
	const f = await fixture(); const said = [];
	f.hh.log = { error: (m) => said.push(m) }; f.hh.aliases = () => true; // the Windows runner is on
	await f.add('C--Users-you-code-same', line({ cwd: 'C:\\Users\\you\\code\\same' }), 'aaaaaaaa-2222-4333-8444-555555555555');
	await f.add('c--Users-you-code-same', line({ cwd: 'c:\\Users\\you\\code\\same' }), 'bbbbbbbb-2222-4333-8444-555555555555');
	await f.add('C--Users-you-code-odd', line({ cwd: 'C:\\Users\\you\\code\\odd' }), 'cccccccc-2222-4333-8444-555555555555');
	await f.add('C--Users-you-code-odd2', line({ cwd: 'C:\\Users\\you\\code\\odd' }), 'dddddddd-2222-4333-8444-555555555555'); // not a case difference
	await f.hh.scan();
	const names = await fsp.readdir(f.projects);
	const key = claudeKey('/workspace/same');
	const links = await Promise.all(names.filter((n) => n.startsWith(key)).map(async (n) => [n, path.basename(await fsp.readlink(path.join(f.projects, n)))]));
	assert.equal(links.length, 2, 'both spellings linked');
	assert.deepEqual(links.map((l) => l[1]).sort(), ['C--Users-you-code-same', 'c--Users-you-code-same']);
	assert.ok(links.some(([n]) => n === key), 'one of them under the plain key');
	await f.hh.scan(); await f.hh.scan(); // idempotent
	assert.equal((await fsp.readdir(f.projects)).filter((n) => n.startsWith(key)).length, 2);
	const odd = said.filter((m) => /another spelling/.test(m));
	assert.equal(odd.length, 1); assert.match(odd[0], /odd/); assert.deepEqual(said.filter((m) => /code.same/.test(m)), []);
	await f.done();
});

test('resumeCwd: the Windows folder in the transcript own spelling, only when it is the same folder', async () => {
	const f = await fixture();
	await f.add('c--Users-you-code-lower2', line({ cwd: 'c:\\Users\\you\\code\\lower2' }), 'eeeeeeee-2222-4333-8444-555555555555');
	const file = path.join(f.mount, 'c--Users-you-code-lower2', 'eeeeeeee-2222-4333-8444-555555555555.jsonl');
	assert.equal(await resumeCwd(file, '/workspace/lower2', MAP), 'c:\\Users\\you\\code\\lower2');
	assert.equal(await resumeCwd(file, '/workspace/elsewhere', MAP), null, 'a moved chat: the mapped folder is used');
	assert.equal(await resumeCwd(path.join(f.mount, 'nope.jsonl'), '/workspace/lower2', MAP), null);
	assert.equal(await resumeCwd(file, '/workspace/lower2', []), null);
	await fsp.writeFile(path.join(f.mount, 'ctr.jsonl'), line({ cwd: '/workspace/lower2' }));
	assert.equal(await resumeCwd(path.join(f.mount, 'ctr.jsonl'), '/workspace/lower2', MAP), null, 'a container cwd: nothing to spell');
	await f.done();
});

test('without the Windows runner (sandboxed + history) a second spelling gets no alias: one link and the once-only line, as before', async () => {
	const f = await fixture(); const said = [];
	f.hh.log = { error: (m) => said.push(m) };
	assert.equal(f.hh.aliases(), false, 'default: only with CLAUDE_RUNNER=tcp://');
	await f.add('C--Users-you-code-same2', line({ cwd: 'C:\\Users\\you\\code\\same2' }), 'aaaaaaaa-2222-4333-8444-555555555555');
	await f.add('c--Users-you-code-same2', line({ cwd: 'c:\\Users\\you\\code\\same2' }), 'bbbbbbbb-2222-4333-8444-555555555555');
	await f.hh.scan();
	const key = claudeKey('/workspace/same2');
	assert.equal((await fsp.readdir(f.projects)).filter((n) => n.startsWith(key)).length, 1);
	assert.equal(said.filter((m) => /another spelling/.test(m)).length, 1);
	await f.done();
});

test('transcript(): only the folder key and its known aliases are probed', async () => {
	const f = await fixture(); f.hh.aliases = () => true;
	const A = 'aaaaaaaa-2222-4333-8444-555555555555', B = 'bbbbbbbb-2222-4333-8444-555555555555';
	await f.add('C--Users-you-code-al', line({ cwd: 'C:\\Users\\you\\code\\al' }), A);
	await f.add('c--Users-you-code-al', line({ cwd: 'c:\\Users\\you\\code\\al' }), B);
	await f.hh.scan();
	assert.ok((await f.hh.transcript(A, '/workspace/al'))?.endsWith(`${A}.jsonl`));
	assert.ok((await f.hh.transcript(B, '/workspace/al'))?.endsWith(`${B}.jsonl`), 'the alias folder holds it');
	assert.equal(await f.hh.transcript('cccccccc-2222-4333-8444-555555555555', '/workspace/al'), null);
	await f.done();
});

test('transcript() waits for the boot scan, so a wake before aliases are known still finds an alias-folder chat', async () => {
	const f = await fixture(); f.hh.aliases = () => true;
	const A = 'aaaaaaaa-2222-4333-8444-555555555555', B = 'bbbbbbbb-2222-4333-8444-555555555555';
	await f.add('C--Users-you-code-boot', line({ cwd: 'C:\\Users\\you\\code\\boot' }), A);
	await f.add('c--Users-you-code-boot', line({ cwd: 'c:\\Users\\you\\code\\boot' }), B);
	f.hh.start(3_600_000); // the scan is under way, not finished
	const hit = await f.hh.transcript(B, '/workspace/boot');
	f.hh.stop();
	assert.ok(hit?.endsWith(`${B}.jsonl`), 'found in the alias folder');
	await f.done();
});

test('transcript(): the chat own folder answers at once, a miss waits for the first scan but at most scanWaitMs', async () => {
	const f = await fixture(); f.hh.aliases = () => true;
	const A = 'aaaaaaaa-2222-4333-8444-555555555555';
	await f.add('C--Users-you-code-q', line({ cwd: 'C:\\Users\\you\\code\\q' }), A);
	await f.hh.scan();
	f.hh.firstScan = new Promise(() => {}); // a scan that never ends
	const t0 = Date.now();
	assert.ok(await f.hh.transcript(A, '/workspace/q')); assert.ok(Date.now() - t0 < 200, 'a hit does not wait');
	f.hh.scanWaitMs = 80; const t1 = Date.now();
	assert.equal(await f.hh.transcript('bbbbbbbb-2222-4333-8444-555555555555', '/workspace/q'), null);
	const took = Date.now() - t1; assert.ok(took >= 60 && took < 1000, `waited ${took} ms`);
	await f.done();
});
