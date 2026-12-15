// lib/share-upload.mjs: the phone's share assembled from a manifest and raw file PUTs that arrive in any order, any number of times.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { ShareUploads, buildMessage, humanSize, parseManifest, WEEK } from '../lib/share-upload.mjs';

const roots = [];
test.after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const cleanName = (n) => String(n || 'upload').replace(/[^\w.-]/g, '_');
function make(opts = {}) {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'share-up-')); roots.push(dir);
	const sent = [];
	const s = new ShareUploads({ dir, max: 1000, cleanName, check: async () => {}, send: async (m, paths) => { sent.push({ m, paths }); return { to: 'chat', id: 'c1' }; }, ...opts });
	return { s, dir, sent };
}
const put = (s, cid, n, data, headers = {}) => { const buf = Buffer.from(data); const req = Readable.from([buf]); req.headers = { 'content-length': String(buf.length), ...headers }; return s.putFile(cid, n, req); };
const man = (files, extra = {}) => ({ target: 'new', note: 'hi', files: files.map(([name, bytes, mediaType = 'text/plain']) => ({ name, mediaType, bytes })), ...extra });
const CID = 'aaaaaaaa-1111-2222-3333-444444444444';

test('manifest first, then files: sends once, on the last file', async () => {
	const { s, sent } = make();
	let r = await s.putManifest(CID, man([['a.txt', 3], ['b.txt', 2]]));
	assert.deepEqual(r, { manifest: true, have: [], sent: false });
	r = await put(s, CID, 1, 'bb'); assert.deepEqual([r.have, r.sent], [[1], false]);
	r = await put(s, CID, 0, 'aaa'); assert.equal(r.sent, true); assert.equal(r.to, 'chat'); assert.equal(r.id, 'c1');
	assert.equal(sent.length, 1);
	assert.equal(readFileSync(sent[0].paths[0], 'utf8'), 'aaa');
	assert.match(path.basename(sent[0].paths[1]), /^1-b\.txt$/);
});

test('files first, then the manifest: the manifest request sends', async () => {
	const { s, sent } = make();
	let r = await put(s, CID, 0, 'aaa'); assert.deepEqual(r, { manifest: false, have: [0], sent: false });
	await put(s, CID, 1, 'bb');
	r = await s.putManifest(CID, man([['a.txt', 3], ['b.txt', 2]]));
	assert.equal(r.sent, true); assert.equal(sent.length, 1);
	assert.deepEqual(r.have, [0, 1]);
});

test('a file that arrived before the manifest with the wrong size is dropped, and can be sent again', async () => {
	const { s, sent } = make();
	await put(s, CID, 0, 'xx');
	let r = await s.putManifest(CID, man([['a.txt', 3]]));
	assert.deepEqual([r.have, r.sent], [[], false]);
	r = await put(s, CID, 0, 'aaa'); assert.equal(r.sent, true); assert.equal(sent.length, 1);
});

test('size mismatch with the manifest known: 400, nothing kept', async () => {
	const { s, dir } = make();
	await s.putManifest(CID, man([['a.txt', 3]]));
	await assert.rejects(put(s, CID, 0, 'aaaa'), { status: 400 });
	await assert.rejects(put(s, CID, 0, 'aa', { 'content-length': undefined }), { status: 400 }); // chunked: caught after streaming
	assert.deepEqual((await s.state(CID)).have, []);
	assert.deepEqual(readdirSync(path.join(dir, CID)).filter((f) => f !== 'state.json'), []);
	await assert.rejects(put(s, CID, 5, 'aaa'), { status: 400 }); // no such file in this manifest
});

test('idempotent: a repeated manifest and a repeated PUT never send twice', async () => {
	const { s, sent } = make();
	await s.putManifest(CID, man([['a.txt', 3]]));
	await put(s, CID, 0, 'aaa');
	const again = await s.putManifest(CID, man([['other.txt', 9]], { note: 'second manifest' }));
	assert.equal(again.sent, true);
	const rep = await put(s, CID, 0, 'aaa'); assert.equal(rep.sent, true);
	assert.equal(sent.length, 1); assert.equal(sent[0].m.note, 'hi'); // the first manifest won
});

test('double-complete race: the last PUT, a duplicate of it and a repeat manifest at once send once', async () => {
	const sent = [];
	const { s } = make({ send: async (m) => { await new Promise((r) => setImmediate(r)); sent.push(m); return { to: 'board' }; } });
	await s.putManifest(CID, man([['a.txt', 3], ['b.txt', 2]]));
	await put(s, CID, 0, 'aaa');
	await Promise.all([put(s, CID, 1, 'bb'), put(s, CID, 1, 'bb'), s.putManifest(CID, man([['a.txt', 3], ['b.txt', 2]])), put(s, CID, 0, 'aaa')]);
	assert.equal(sent.length, 1);
	assert.equal((await s.state(CID)).sent, true);
});

test('an empty file list completes at once; a 4xx from the send is kept and not retried; a 5xx is retried by the next request', async () => {
	let mode = 'fail5', calls = 0;
	const { s } = make({ send: async () => { calls++; if (mode === 'fail5') throw Object.assign(new Error('boom'), { status: 502 }); if (mode === 'fail4') throw Object.assign(new Error('that chat is gone'), { status: 404 }); return { to: 'board' }; } });
	await assert.rejects(s.putManifest(CID, man([])), { status: 502 });
	assert.deepEqual(await s.state(CID), { manifest: true, have: [], sent: false });
	mode = 'fail4';
	let r = await s.putManifest(CID, man([])); assert.equal(r.error, 'that chat is gone'); assert.equal(r.sent, false);
	mode = 'ok'; r = await s.putManifest(CID, man([])); assert.equal(r.error, 'that chat is gone'); assert.equal(calls, 2); // no automatic retry after a 4xx
	r = await s.putManifest('bbbbbbbb-1111-2222-3333-444444444444', man([])); assert.deepEqual([r.sent, r.to], [true, 'board']);
});

test('the manifest is validated up front', async () => {
	const { s } = make({ check: async (m) => { if (m.cwd === '/nope') throw Object.assign(new Error('no such folder'), { status: 400 }); } });
	await assert.rejects(s.putManifest(CID, { target: 'elsewhere', files: [] }), { status: 400 });
	await assert.rejects(s.putManifest(CID, man([['a', 1]], { target: 'new', cwd: '/nope' })), /no such folder/);
	await assert.rejects(s.putManifest(CID, { target: 'thought', files: new Array(21).fill({ name: 'a', mediaType: 'x/y', bytes: 1 }) }), { status: 400 });
	await assert.rejects(s.putManifest(CID, man([['a', 5000]])), { status: 413 });
	await assert.rejects(s.putManifest(CID, { target: 'thought', files: [{ name: 'a', mediaType: 'x/y', bytes: 1.5 }] }), { status: 400 });
	assert.equal((await s.state(CID)).manifest, false); // nothing was stored
	assert.throws(() => s.d('../etc'), { status: 400 });
});

test('the per-file cap: refused by content-length, and cut off while streaming', async () => {
	const { s, dir } = make({ max: 10 });
	await assert.rejects(put(s, CID, 0, 'x'.repeat(11)), { status: 413 });
	await assert.rejects(put(s, CID, 0, 'x'.repeat(11), { 'content-length': undefined }), { status: 413 });
	assert.deepEqual(readdirSync(path.join(dir, CID)), []);
	assert.equal((await put(s, CID, 0, 'x'.repeat(10))).have[0], 0);
});

test('sweep: an unsent share quiet for a week goes, a sent one and a recent one stay', async () => {
	const DAY = 24 * 3600_000;
	const { s, dir } = make();
	const old = 'cccccccc-1111-2222-3333-444444444444', fresh = 'dddddddd-1111-2222-3333-444444444444', done = 'eeeeeeee-1111-2222-3333-444444444444';
	await put(s, old, 0, 'a'); await put(s, fresh, 0, 'a'); await s.putManifest(done, man([]));
	const past = new Date(Date.now() - 8 * DAY);
	for (const c of [old, done]) { for (const f of readdirSync(path.join(dir, c))) utimesSync(path.join(dir, c, f), past, past); utimesSync(path.join(dir, c), past, past); }
	assert.equal(await s.sweep(), 1);
	assert.ok(!existsSync(path.join(dir, old))); assert.ok(existsSync(path.join(dir, fresh))); assert.ok(existsSync(path.join(dir, done)));
	assert.equal(WEEK, 7 * DAY);
});

test('buildMessage: images and PDFs inline, the rest listed by path, thoughts cut to the limit without losing the list', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'share-msg-')); roots.push(dir);
	const w = async (n, data) => { const p = path.join(dir, n); await fsp.writeFile(p, data); return p; };
	const m = { note: ' look ', url: 'https://x.test/a', files: [
		{ name: 'a.jpg', mediaType: 'image/jpeg', bytes: 3 }, { name: 'b.pdf', mediaType: 'application/pdf', bytes: 5 }, { name: 'c.mov', mediaType: 'video/quicktime', bytes: 1.5 * 2 ** 30 },
		{ name: 'big.png', mediaType: 'image/png', bytes: 6 << 20 }] };
	const JPG = Buffer.from([0xff, 0xd8, 0xff]);
	const paths = [await w('a', JPG), await w('b', '%PDF-'), '/data/uploads/share/x/2-c.mov', '/data/uploads/share/x/3-big.png'];
	const r = await buildMessage(m, paths);
	assert.equal(r.images.length, 1); assert.equal(r.images[0].data, JPG.toString('base64'));
	assert.equal(r.files.length, 1); assert.equal(r.files[0].name, 'b.pdf');
	assert.equal(r.text, 'look\nhttps://x.test/a\n\nShared files on this machine:\n- /data/uploads/share/x/2-c.mov (1.5 GB, video/quicktime)\n- /data/uploads/share/x/3-big.png (6.0 MB, image/png)');
	const cut = await buildMessage({ ...m, note: 'n'.repeat(5000) }, paths, { limit: 4000 });
	assert.equal(cut.text.length, 4000); assert.ok(cut.text.endsWith('(6.0 MB, image/png)'));
	assert.equal((await buildMessage({ note: '', url: '', files: [] }, [])).text, '(shared from iPhone)');
	assert.equal(humanSize(1536), '2 KB');
});

test('buildMessage: a file that does not start like its declared type, or past the inline total, is listed by path', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'share-msg-')); roots.push(dir);
	const fake = path.join(dir, 'fake.png'); await fsp.writeFile(fake, 'not a png');
	const r = await buildMessage({ note: '', url: '', files: [{ name: 'fake.png', mediaType: 'image/png', bytes: 9 }] }, [fake]);
	assert.deepEqual([r.images.length, r.files.length], [0, 0]); assert.match(r.text, /fake\.png \(9 B, image\/png\)/);
	const pdfs = []; const files = [];
	for (let i = 0; i < 3; i++) { const p = path.join(dir, `p${i}.pdf`); await fsp.writeFile(p, Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc((15 << 20) - 5)])); pdfs.push(p); files.push({ name: `p${i}.pdf`, mediaType: 'application/pdf', bytes: 15 << 20 }); }
	const big = await buildMessage({ note: 'x', url: '', files }, pdfs);
	assert.equal(big.files.length, 2); assert.match(big.text, /p2\.pdf/); // 40 MB inline in all: the third waits on disk
});

test('a retry after a 5xx keeps what the failed attempt made (memo), and poll() retries a complete unsent share', async () => {
	let calls = 0; const made = [];
	const { s } = make({ send: async (_m, _p, { memo, persist }) => { calls++; if (!memo.chat) { memo.chat = 'made-' + calls; made.push(memo.chat); await persist(); } if (calls === 1) throw Object.assign(new Error('down'), { status: 503 }); return { to: 'chat', id: memo.chat }; } });
	await assert.rejects(s.putManifest(CID, man([])), { status: 503 });
	const r = await s.poll(CID);
	assert.deepEqual([r.sent, r.id, made.length], [true, 'made-1', 1]);
	assert.equal((await s.poll(CID)).sent, true); assert.equal(calls, 2); // sent: poll does not send again
	assert.deepEqual(await s.poll('ffffffff-1111-2222-3333-444444444444'), { manifest: false, have: [], sent: false });
});

test('parseManifest: names are cleaned, odd media types fall back', () => {
	const m = parseManifest({ target: 'thought', files: [{ name: 'x y.png', mediaType: 'nonsense', bytes: 1 }] }, { max: 10, cleanName });
	assert.equal(m.files[0].name, 'x_y.png');
	assert.equal(m.files[0].mediaType, 'application/octet-stream');
});
