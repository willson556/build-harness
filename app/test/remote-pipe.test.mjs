// pipeChild(): backpressure from a slow browser pauses ssh's pipe instead of buffering the file
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { pipeChild } from '../lib/remote.mjs';

const fakeChild = () => { const c = new EventEmitter(); c.stdout = new PassThrough(); c.kill = () => { c.killed = true; c.stdout.end(); c.emit('close'); }; return c; };

test('pauses the child while the response is full, resumes on drain, drops the header', async () => {
	const child = fakeChild(), got = [];
	let release; const gate = new Promise((r) => { release = r; });
	const res = new Writable({ highWaterMark: 1024, write(chunk, _e, cb) { got.push(chunk); gate.then(() => cb()); } });
	const done = pipeChild(child, res, 60000);
	child.stdout.write('h1\nh2\nh3\nh4\nh5\n');
	const blob = Buffer.alloc(4096, 1);
	for (let i = 0; i < 6; i++) child.stdout.write(blob);
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(child.stdout.isPaused(), true);
	assert.ok(got.reduce((n, b) => n + b.length, 0) <= 4096 * 2, 'only a little was handed to the slow writable');
	release();
	await new Promise((r) => setTimeout(r, 50));
	child.stdout.end(); child.emit('close');
	await done;
	assert.equal(got.reduce((n, b) => n + b.length, 0), 4096 * 6);
});

test('a spawn error ends the stream', async () => {
	const child = fakeChild(), res = new Writable({ write(_c, _e, cb) { cb(); } });
	const done = pipeChild(child, res, 60000);
	child.emit('error', new Error('ENOENT'));
	await done;
});
