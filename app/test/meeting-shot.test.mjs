// Meeting screenshots (lib/meeting.mjs shot/shotFile): pictures only, safe names, a transcript line naming the file for Claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Meeting } from '../lib/meeting.mjs';

test('a screenshot is saved, becomes a line with its path, and is in the brief', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mshot-'));
	try {
		const m = new Meeting({ dir, svc: 'http://127.0.0.1:9' });
		const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
		const line = m.shot('s1', jpg, { label: 'Screen 2', at: Date.now() });
		assert.equal(line.src, 'screen'); assert.equal(line.who, 'Screen 2');
		const file = m.shotFile('s1', line.img);
		assert.ok(file && fs.existsSync(file) && line.text.endsWith(file));
		assert.deepEqual(fs.readFileSync(file), jpg);
		const brief = m.brief('s1', true);
		assert.match(brief, /Screen 2: Screenshot of the shared screen: /);
		assert.match(brief, /image file you can Read/);
		const png = m.shot('s1', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), { label: '<b>Call</b>' });
		assert.ok(png.img.endsWith('.png')); assert.equal(png.who, 'bCallb');
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('anything but a picture is refused; names cannot leave the folder', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mshot-'));
	try {
		const m = new Meeting({ dir, svc: 'http://127.0.0.1:9' });
		assert.throws(() => m.shot('s1', Buffer.from('<svg/>'), {}), (e) => e.status === 400);
		for (const bad of ['../x.jpg', 'a.jpg', '1-abc.svg', '1-abc.jpg/..', '', undefined]) assert.equal(m.shotFile('s1', bad), null, String(bad));
		assert.ok(m.shotFile('s1', '1795-abc12.jpg'));
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('snap() asks the open panels for a fresh shot and returns nothing', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mshot-'));
	try {
		const m = new Meeting({ dir, svc: 'http://127.0.0.1:9' });
		const got = []; const stop = m.listen('s1', (ev) => got.push(ev));
		assert.equal(m.snap('s1'), undefined);
		assert.deepEqual(got.map((e) => e.t), ['backlog', 'snap']);
		stop();
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
