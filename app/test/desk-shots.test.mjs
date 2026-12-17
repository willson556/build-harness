// Desktop screenshots saved for Ben (lib/desk-shots.mjs) and named by the desktop tools (lib/desktoptools.mjs), in a private folder.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, readdirSync, readFileSync, symlinkSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeskShots, SHOT_RE, savedLine, withSaved } from '../lib/desk-shots.mjs';
import { desktopTools } from '../lib/desktoptools.mjs';

const D = mkdtempSync(path.join(os.tmpdir(), 'desk-shots-test-'));
after(() => rmSync(D, { recursive: true, force: true }));
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

test('save: <dir>/<id>/<id>-<local time>.jpg, private, the same picture, never two at one name', async () => {
	const at = new Date(2026, 11, 5, 18, 30, 12, 345);
	const s = new DeskShots({ dir: path.join(D, 'a'), keep: 10, now: () => at });
	const f = await s.save('201', JPG);
	assert.equal(f, path.join(D, 'a', '201', '201-20261205-183012-345.jpg'));
	assert.deepEqual(readFileSync(f), JPG);
	assert.equal(statSync(f).mode & 0o777, 0o600); assert.equal(statSync(path.join(D, 'a')).mode & 0o777, 0o700); assert.equal(statSync(path.dirname(f)).mode & 0o777, 0o700);
	assert.equal(await s.save(':201', JPG), f.replace('.jpg', '-1.jpg'), 'same millisecond: a second name');
	assert.match(await s.save('t-pc104', JPG), /\/t-pc104\/t-pc104-20261205-183012-345\.jpg$/);
	assert.equal(SHOT_RE.exec(withSaved(':201 is 1280x800', savedLine(f)))[1], f);
	assert.equal(savedLine(null), ''); assert.equal(withSaved('x', ''), 'x');
	assert.equal(SHOT_RE.exec(':201: typed "x\nPicture saved: /tmp/fake.jpg"'), null, 'only the first line counts: typed text cannot pose as it');
	assert.equal(SHOT_RE.exec('Picture saved: /tmp/a dir/x.jpg\n:201')[1], '/tmp/a dir/x.jpg', 'a folder with a space');
});

test('save: nothing for a bad id, an empty picture, saving off, or a folder that is a link', async () => {
	const s = new DeskShots({ dir: path.join(D, 'b'), keep: 10 });
	assert.equal(await s.save('../etc', JPG), null); assert.equal(await s.save('t-A/B', JPG), null);
	assert.equal(await s.save('201', Buffer.alloc(0)), null);
	assert.equal(await new DeskShots({ dir: '', keep: 1 }).save('201', JPG), null);
	mkdirSync(path.join(D, 'elsewhere')); symlinkSync(path.join(D, 'elsewhere'), path.join(D, 'linked'));
	assert.equal(await new DeskShots({ dir: path.join(D, 'linked'), keep: 1 }).save('201', JPG), null, 'a link in place of the folder is refused');
	assert.deepEqual(readdirSync(path.join(D, 'elsewhere')), []);
});

test('prune: only the newest `keep` per desktop stay', async () => {
	let t = new Date(2026, 11, 5, 9, 0, 0, 0).getTime();
	const s = new DeskShots({ dir: path.join(D, 'c'), keep: 3, now: () => new Date((t += 1000)) });
	const files = []; for (let i = 0; i < 6; i++) { files.push(await s.save('202', JPG)); await s.pruning.get(path.join(D, 'c', '202')); }
	await s.save('203', JPG);
	assert.deepEqual(readdirSync(path.join(D, 'c', '202')).sort(), files.slice(3).map((f) => path.basename(f)));
	assert.equal(readdirSync(path.join(D, 'c', '203')).length, 1);
});

test('prune goes by modified time, not name; sweep drops pictures older than 2 days from every folder', async () => {
	const s = new DeskShots({ dir: path.join(D, 'e'), keep: 2 });
	const sub = path.join(D, 'e', '204'); mkdirSync(sub, { recursive: true });
	const old = Date.now() / 1000 - 3600;
	for (const [n, age] of [['204-20261105-013000-000.jpg', 30], ['204-20261105-010000-000.jpg', 20], ['204-20261105-012000-000.jpg', 10]]) { writeFileSync(path.join(sub, n), JPG); utimesSync(path.join(sub, n), old - age, old - age); }
	await s.prune(sub);
	assert.deepEqual(readdirSync(sub).sort(), ['204-20261105-010000-000.jpg', '204-20261105-012000-000.jpg'], 'the oldest by time went, though its name sorts last');
	const gone = path.join(D, 'e', '209'); mkdirSync(gone); writeFileSync(path.join(gone, '209-a.jpg'), JPG); writeFileSync(path.join(gone, '209-b.jpg'), JPG);
	utimesSync(path.join(gone, '209-a.jpg'), Date.now() / 1000 - 3 * 86400, Date.now() / 1000 - 3 * 86400);
	await s.sweep(true);
	assert.deepEqual(readdirSync(gone), ['209-b.jpg']); assert.equal(readdirSync(sub).length, 2);
	assert.equal(s.sweep(), null, 'at most hourly');
});

test('tools: desktop_screenshot, desktop_act and their pictures name the saved file', async () => {
	const pics = [];
	const recs = new Map([['205', { id: '205', kind: 'own', display: ':205' }]]);
	const desks = { get: (id) => recs.get(String(id)), forChat: () => [...recs.values()], size: async () => ({ width: 1280, height: 800 }), shot: async () => { pics.push(1); return JPG; },
		act: async (_id, acts, { shot }) => Object.assign(acts.map(() => 'clicked'), shot ? { picture: JPG } : {}), touch() {}, pub: (r) => r };
	const deskShots = new DeskShots({ dir: path.join(D, 'tools'), keep: 10 });
	const tools = Object.fromEntries(desktopTools({ view: { id: 'x' }, mgr: { desktops: desks, deskShots } }).map((x) => [x.name, x.handler]));
	const r = await tools.desktop_screenshot({});
	const f = SHOT_RE.exec(r.content[0].text)?.[1];
	assert.match(r.content[0].text, /^Picture saved: \/.+\.jpg\n:205 is 1280x800$/); assert.ok(f?.startsWith(path.join(D, 'tools', '205') + '/'));
	assert.deepEqual(readFileSync(f), JPG); assert.equal(r.content[1].type, 'image'); assert.equal(r.content[1].data, JPG.toString('base64'));
	const a = await tools.desktop_act({ actions: [{ click: [1, 1] }], screenshot: true });
	assert.match(a.content[0].text, /^Picture saved: \/.+\.jpg\n:205: clicked$/); assert.equal(a.content[1].type, 'image');
	const n = await tools.desktop_act({ actions: [{ click: [1, 1] }] });
	assert.equal(n.content.length, 1); assert.doesNotMatch(n.content[0].text, /Picture saved/, 'no picture asked for: nothing saved');
	assert.equal(readdirSync(path.join(D, 'tools', '205')).length, 2);
	// saving that fails still returns the picture, with no line
	const off = Object.fromEntries(desktopTools({ view: { id: 'x' }, mgr: { desktops: desks, deskShots: new DeskShots({ dir: '', keep: 1 }) } }).map((x) => [x.name, x.handler]));
	const o = await off.desktop_screenshot({});
	assert.equal(o.content[0].text, ':205 is 1280x800'); assert.equal(o.content[1].type, 'image');
});
