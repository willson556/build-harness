// lib/picsize.mjs: pictures shrunk to the box the page shows them in (memory audit, 2026-12-11)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { picBox, vipsArgs, createPicSize } from '../lib/picsize.mjs';

const q = (s) => new URLSearchParams(s);
const hasVips = (() => { try { execFileSync('vipsthumbnail', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'picsize-'));

test('box: sides go up to 160 px steps, 160 to 2400; no w = the file itself; cover is square unless h is given', () => {
	assert.equal(picBox(q('')), null);
	assert.equal(picBox(q('w=abc')), null);
	assert.deepEqual(picBox(q('w=1032&h=960')), { w: 1120, h: 960, cover: false });
	assert.deepEqual(picBox(q('w=1')), { w: 160, h: 0, cover: false });
	assert.deepEqual(picBox(q('w=99999')), { w: 2400, h: 0, cover: false });
	assert.deepEqual(picBox(q('w=288&fit=cover')), { w: 320, h: 320, cover: true });
});

test('vips arguments: shrink only, crop to fill for cover, quality and stripped metadata', () => {
	assert.deepEqual(vipsArgs('/a/x.png', '/c/o.png', { w: 640, h: 0, cover: false }, 'png'), ['/a/x.png', '--size', '640x>', '-o', '/c/o.png[strip]']);
	assert.deepEqual(vipsArgs('/a/x.jpg', '/c/o.jpg', { w: 320, h: 320, cover: true }, 'jpg'), ['/a/x.jpg', '--size', '320x320>', '--smartcrop', 'centre', '-o', '/c/o.jpg[Q=82,strip]']);
});

test('gif, svg and unknown kinds are sent as they are; no box = no copy', async () => {
	const P = createPicSize({ dataDir: await tmp(), run: async () => assert.fail('no run'), probe: async () => assert.fail('no probe') });
	const st = { size: 10, mtimeMs: 1 };
	assert.equal(await P.sized('/x.gif', st, { w: 320, h: 0 }, 'gif'), null);
	assert.equal(await P.sized('/x.svg', st, { w: 320, h: 0 }, 'svg'), null);
	assert.equal(await P.sized('/x.png', st, null, 'png'), null);
});

test('one run per copy however many ask at once, two runs at a time, a failed run answers null', async () => {
	const D = await tmp(); let live = 0, most = 0, runs = 0;
	const run = async (cmd, args) => { runs++; live++; most = Math.max(most, live); await new Promise((r) => setTimeout(r, 30)); live--; const out = args[args.indexOf('-o') + 1].replace(/\[.*$/, ''); if (args[0].includes('bad')) return false; await fs.writeFile(out, 'x'); return true; };
	const P = createPicSize({ dataDir: D, run, probe: async () => [4000, 3000] });
	const st = { size: 10, mtimeMs: 1 }, box = { w: 320, h: 0, cover: false };
	const same = await Promise.all([1, 2, 3].map(() => P.sized('/a.png', st, box, 'png')));
	assert.equal(runs, 1); assert.ok(same[0] && same.every((x) => x === same[0]));
	await Promise.all(['/b.png', '/c.png', '/d.png', '/e.png'].map((p) => P.sized(p, st, box, 'png')));
	assert.ok(most <= 2, `at most two at once (${most})`);
	assert.equal(await P.sized('/bad.png', st, box, 'png'), null);
	assert.ok(!(await fs.readdir(P.dir)).some((n) => n.includes('.part')), 'no part files left');
	assert.equal(await P.sized('/a.png', st, box, 'png'), same[0]); assert.equal(runs, 6, 'made once, then served from the folder');
	assert.notEqual(await P.sized('/a.png', { size: 11, mtimeMs: 2 }, box, 'png'), same[0], 'a changed file gets a new copy');
});

test('the folder is trimmed to its cap, oldest first', async () => {
	const D = await tmp(); const P = createPicSize({ dataDir: D, maxBytes: 1000, run: async () => true });
	await fs.mkdir(P.dir, { recursive: true });
	for (let i = 0; i < 6; i++) { const f = path.join(P.dir, `f${i}.png`); await fs.writeFile(f, Buffer.alloc(300)); const t = new Date(Date.now() - (10 - i) * 60_000); await fs.utimes(f, t, t); }
	await P.trim();
	assert.deepEqual((await fs.readdir(P.dir)).sort(), ['f4.png', 'f5.png']); // 1800 bytes > 1000: down to 800 or less, newest kept
});

test('real vipsthumbnail: a 1200x2600 screenshot in a 640 px box, a photo in a 288 px tile, never enlarged', { skip: !hasVips && 'no vipsthumbnail' }, async () => {
	const D = await tmp(), src = path.join(D, 'shot.png'), small = path.join(D, 'small.jpg');
	execFileSync('vips', ['black', src, '1200', '2600']); execFileSync('vips', ['black', small + '[Q=90]', '200', '100']);
	const P = createPicSize({ dataDir: D }), dims = (f) => execFileSync('vipsheader', ['-f', 'width', f]).toString().trim() + 'x' + execFileSync('vipsheader', ['-f', 'height', f]).toString().trim();
	const st = await fs.stat(src);
	assert.equal(dims(await P.sized(src, st, picBox(q('w=640')), 'png')), '640x1387');
	assert.equal(dims(await P.sized(src, st, picBox(q('w=600&h=900')), 'png')), '443x960');
	assert.equal(dims(await P.sized(src, st, picBox(q('w=288&fit=cover')), 'png')), '320x320');
	const kept = await P.sized(small, await fs.stat(small), picBox(q('w=640')), 'jpg');
	assert.equal(kept, null, 'a picture already inside the box is the file itself, never enlarged');
});

test('a picture already inside its box is sent as it is (no copy, no quality lost), remembered by a marker', async () => {
	const D = await tmp(); let runs = 0, probes = 0;
	const run = async () => { runs++; return true; }, probe = async () => { probes++; return [300, 200]; };
	const P = createPicSize({ dataDir: D, run, probe }), st = { size: 40, mtimeMs: 1 };
	assert.equal(await P.sized('/a.png', st, { w: 320, h: 0, cover: false }, 'png'), null);
	assert.equal(await P.sized('/a.png', st, { w: 320, h: 0, cover: false }, 'png'), null); assert.equal(probes, 1, 'not looked at again'); assert.equal(runs, 0);
	assert.equal(await P.sized('/a.png', st, { w: 320, h: 320, cover: true }, 'png'), null, 'a tile it already fits');
	assert.equal(runs, 0);
	const J = createPicSize({ dataDir: await tmp(), run: async (cmd, args) => { runs++; await fs.writeFile(args[args.indexOf('-o') + 1].replace(/\[.*$/, ''), 'x'); return true; }, probe: async () => [300, 500] });
	assert.ok(await J.sized('/p.jpg', st, { w: 320, h: 320, cover: false }, 'jpg'), 'a jpeg that fits only one way up (EXIF may turn it) is shrunk');
	assert.deepEqual((await fs.readdir(P.dir)).filter((n) => !n.endsWith('.same')), []);
});

test('an animated WebP is sent as it is (vips keeps only its first frame); a still one is shrunk', async () => {
	const D = await tmp(), anim = path.join(D, 'a.webp'), still = path.join(D, 's.webp');
	const head = (flags) => { const b = Buffer.alloc(30); b.write('RIFF', 0, 'latin1'); b.write('WEBP', 8, 'latin1'); b.write('VP8X', 12, 'latin1'); b[20] = flags; return b; };
	await fs.writeFile(anim, head(0x02)); await fs.writeFile(still, head(0x10));
	const P = createPicSize({ dataDir: D, probe: async () => [4000, 3000], run: async (cmd, args) => { await fs.writeFile(args[args.indexOf('-o') + 1].replace(/\[.*$/, ''), 'x'); return true; } }), box = { w: 320, h: 0, cover: false };
	assert.equal(await P.sized(anim, await fs.stat(anim), box, 'webp'), null);
	assert.ok(await P.sized(still, await fs.stat(still), box, 'webp'));
});
