// lib/office.mjs: Word/PowerPoint to PDF, spreadsheets to HTML through LibreOffice in bwrap (Ben, 2026-12-02). The real conversions
// run only where soffice and bwrap are installed (they are on the maintainer's server); the limits use a fake soffice and need neither.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createOffice, sheetPage } from '../lib/office.mjs';
import { officeConfig } from '../lib/config.mjs';

const FIX = path.join(import.meta.dirname, 'fixtures', 'office');
const has = (bin) => String(process.env.PATH || '').split(':').some((d) => d && existsSync(path.join(d, bin)));
const REAL = has('soffice') && has('bwrap');
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'office-test-'));
const cfg = (over = {}) => ({ ...officeConfig({ PATH: process.env.PATH }), ...over });
// a soffice that sleeps (or fails) instead of converting; unsandboxed, so no bwrap is needed. CHAT_SCOPE is not touched: the scope is fine either way.
async function fakeSoffice(dir, body) { const f = path.join(dir, 'fake-soffice'); await fs.writeFile(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; }

test('Word, PowerPoint and Excel convert in the sandbox, once per version of the file', { skip: !REAL && 'soffice or bwrap not installed' }, async () => {
	const d = await tmp();
	try {
		const runs = []; const counted = (cmd, args, opts) => { runs.push(cmd); return spawn(cmd, args, opts); };
		const o = createOffice({ dataDir: d, cfg: cfg(), spawn: counted });
		const one = async (name) => { const f = path.join(d, name); await fs.copyFile(path.join(FIX, name), f); return [f, await o.convert(f, await fs.stat(f))]; };
		const [[docF, doc], [, deck], [, sheet]] = await Promise.all([one('doc.docx'), one('deck.pptx'), one('sheet.xlsx')]); // asked at once: one runs at a time
		assert.equal(doc.as, 'pdf'); assert.equal(deck.as, 'pdf'); assert.equal(sheet.as, 'html');
		assert.match((await fs.readFile(doc.file)).subarray(0, 5).toString(), /^%PDF-/);
		assert.match((await fs.readFile(deck.file)).subarray(0, 5).toString(), /^%PDF-/);
		const html = await fs.readFile(sheet.file, 'utf8');
		assert.ok(!/<script/i.test(html), 'no script in the sheet page');
		assert.match(html, /Numbers/); assert.match(html, /Second/); // both sheets
		assert.match(html, /<img[^>]+src="data:image\/(png|gif|jpeg)/i, 'the chart picture is inlined');
		assert.ok(!/<img[^>]+src="(?!data:)/i.test(html), 'no picture left pointing at a file');
		assert.match(html, /<a target="_blank" rel="noopener noreferrer"\s+href="https:\/\/example\.com\/"/i, 'an outside link opens a new tab');
		assert.ok(existsSync(sheet.file + '.gz'), 'a gzipped copy for the route');
		assert.equal(runs.length, 3);
		// asked again: the cache, no run; a changed file: a new run
		assert.equal((await o.convert(docF, await fs.stat(docF))).file, doc.file); assert.equal(runs.length, 3);
		const later = new Date(Date.now() + 5000); await fs.utimes(docF, later, later);
		const again = await o.convert(docF, await fs.stat(docF));
		assert.notEqual(again.file, doc.file); assert.equal(runs.length, 4);
		assert.deepEqual((await fs.readdir(path.join(d, 'cache', 'office'))).filter((n) => n.startsWith('.work-')), [], 'work folders are removed');
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('limits: size cap, not an office file, turned off, missing LibreOffice', async () => {
	const d = await tmp();
	try {
		const f = path.join(d, 'a.docx'); await fs.writeFile(f, 'x'.repeat(2000));
		const st = await fs.stat(f);
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ maxBytes: 1000 }) }).convert(f, st), (e) => e.status === 413 && /too big/.test(e.message));
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg() }).convert(path.join(d, 'a.txt'), st), (e) => e.status === 415);
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ off: true }) }).convert(f, st), (e) => e.status === 415 && /off/.test(e.message));
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ soffice: 'no-such-soffice-here' }) }).convert(f, st), (e) => e.status === 415 && /not installed/.test(e.message));
		await assert.rejects(createOffice({ dataDir: d, cfg: cfg({ bwrap: 'no-such-bwrap-here', soffice: await fakeSoffice(d, 'exit 0') }) }).convert(f, st), (e) => e.status === 415 && /bwrap/.test(e.message));
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('a conversion that runs too long is killed, and a failure is not retried for that version', async () => {
	const d = await tmp();
	try {
		const f = path.join(d, 'slow.pptx'); await fs.writeFile(f, 'x');
		const t0 = Date.now();
		const slow = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, timeoutMs: 1000, soffice: await fakeSoffice(d, 'sleep 30') }) });
		await assert.rejects(slow.convert(f, await fs.stat(f)), (e) => e.status === 504);
		assert.ok(Date.now() - t0 < 10_000, `killed in time (${Date.now() - t0} ms)`);
		let runs = 0; const counted = (cmd, args, opts) => { runs++; return spawn(cmd, args, opts); };
		const bad = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice: await fakeSoffice(d, 'echo broken file >&2; exit 3') }), spawn: counted });
		await assert.rejects(bad.convert(f, await fs.stat(f)), (e) => e.status === 500 && /broken file/.test(e.message));
		await assert.rejects(bad.convert(f, await fs.stat(f)), (e) => e.status === 500);
		assert.equal(runs, 1, 'the second ask got the remembered failure');
		const none = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice: await fakeSoffice(d, 'exit 0') }) }); // ran, made nothing
		await assert.rejects(none.convert(f, await fs.stat(f)), (e) => e.status === 500 && /no usable output/.test(e.message));
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('sheetPage: inlines only pictures in its own folder, links out open a new tab, anchors stay', async () => {
	const d = await tmp();
	try {
		await fs.writeFile(path.join(d, 'c.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		const html = await sheetPage('<html><head><title></title></head><body><a href="#table1">Sheet 2</a> <a href="https://x.test/">out</a> <img src="c.png"> <img src="../etc/x.png"> <img src="/etc/y.png"></body></html>', d);
		assert.match(html, /<a href="#table1">/);
		assert.match(html, /<a target="_blank" rel="noopener noreferrer" href="https:\/\/x\.test\/">/);
		assert.match(html, /<img src="data:image\/png;base64,/);
		assert.match(html, /<img src="\.\.\/etc\/x\.png">/); assert.match(html, /<img src="\/etc\/y\.png">/); // left alone (and the CSP allows only data: pictures)
		assert.match(html, /<meta name="viewport"[^>]*><style>[^<]*<\/style><\/head>/);
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

// the fake converter's --outdir argument
const OUTDIR = 'while [ $# -gt 0 ]; do [ "$1" = --outdir ] && out=$2; shift; done';

test('what the converter leaves is untrusted: a planted symlink is neither read nor written through', async () => {
	const d = await tmp();
	try {
		const secret = path.join(d, 'secret.txt'); await fs.writeFile(secret, 'keep me\n');
		for (const [name, as] of [['s.xlsx', 'html'], ['s.docx', 'pdf']]) {
			const f = path.join(d, name); await fs.writeFile(f, 'x');
			const o = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice: await fakeSoffice(d, `${OUTDIR}\nln -s '${secret}' "$out/input.${as}"`) }) });
			await assert.rejects(o.convert(f, await fs.stat(f)), (e) => e.status === 500 && /no usable output/.test(e.message), name);
		}
		assert.equal(await fs.readFile(secret, 'utf8'), 'keep me\n', 'the target was not written');
		// a hard link to a file outside, or a picture that is a symlink, is not taken either
		const f = path.join(d, 'h.xlsx'); await fs.writeFile(f, 'x');
		const o = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice: await fakeSoffice(d, `${OUTDIR}\nln '${secret}' "$out/input.html"`) }) });
		await assert.rejects(o.convert(f, await fs.stat(f)), (e) => e.status === 500);
		const out = await tmp(); await fs.symlink(secret, path.join(out, 'pic.png'));
		assert.match(await sheetPage('<img src="pic.png">', out), /<img src="pic\.png">/, 'a symlinked picture is not inlined');
		await fs.rm(out, { recursive: true, force: true });
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('unsandboxed, the timeout kills the whole process group (soffice forks soffice.bin)', async () => {
	const d = await tmp();
	try {
		const pidFile = path.join(d, 'child.pid'), f = path.join(d, 'g.pptx'); await fs.writeFile(f, 'x');
		const o = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, timeoutMs: 800, soffice: await fakeSoffice(d, `sleep 30 & echo $! > '${pidFile}'; wait`) }) });
		await assert.rejects(o.convert(f, await fs.stat(f)), (e) => e.status === 504);
		const pid = Number(await fs.readFile(pidFile, 'utf8'));
		let alive = true; for (let i = 0; i < 40 && alive; i++) { try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; } }
		assert.equal(alive, false, 'the forked child is gone too');
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});

test('one conversion at a time, even with three waiting; a file that changed while waiting is skipped, not remembered', async () => {
	const d = await tmp();
	try {
		const log = path.join(d, 'log');
		const soffice = await fakeSoffice(d, `${OUTDIR}\necho start >> '${log}'; sleep 0.3; echo end >> '${log}'; printf '%%PDF-1.4 x' > "$out/input.pdf"`);
		const o = createOffice({ dataDir: d, cfg: cfg({ sandbox: false, soffice }) });
		const files = await Promise.all(['a', 'b', 'c', 'e'].map(async (n) => { const f = path.join(d, `${n}.docx`); await fs.writeFile(f, n); return f; }));
		const asks = files.map(async (f) => o.convert(f, await fs.stat(f)).then(() => 'ok', (e) => e.status));
		await new Promise((r) => setTimeout(r, 100));
		await fs.writeFile(files[3], 'changed!'); // still in line when this lands
		const got = await Promise.all(asks);
		assert.deepEqual(got, ['ok', 'ok', 'ok', 409]);
		assert.equal((await fs.readFile(log, 'utf8')).trim(), 'start\nend\nstart\nend\nstart\nend', 'never two at once');
		assert.deepEqual(await o.convert(files[3], await fs.stat(files[3])).then((r) => r.as), 'pdf', 'the new version converts');
	} finally { await fs.rm(d, { recursive: true, force: true }); }
});
