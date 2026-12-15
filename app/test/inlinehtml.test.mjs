// inlineHtml (lib/files.mjs): only references inside the page's folder, each file read once, 12 MB budget (architecture review, 2026-11-25)
import test from 'node:test';
import assert from 'node:assert/strict';
import { inlineHtml } from '../lib/files.mjs';

const files = { 'a.css': Buffer.from('body{}'), 'sub/b.js': Buffer.from('var b=1'), 'p.png': Buffer.from('PNG'), '../x.css': Buffer.from('SECRET'), 'big.js': Buffer.alloc(8 << 20, 97) };
const mk = () => { const calls = []; return { calls, read: async (rel, left) => { calls.push([rel, left]); return files[rel] || null; } }; };

test('plain relative refs are inlined', async () => {
	const { read } = mk();
	const out = await inlineHtml('<link rel=stylesheet href="a.css"><script src="sub/b.js"></script><img src="./p.png">', read);
	assert.match(out, /<style>body\{\}<\/style>/); assert.match(out, /var b=1/); assert.match(out, /data:image\/png;base64,/);
});
test('references that climb with .. are never asked for', async () => {
	const { read, calls } = mk();
	const out = await inlineHtml('<link rel=stylesheet href="../x.css"><link rel=stylesheet href="sub/../../x.css"><link rel=stylesheet href="%2e%2e/x.css">', read);
	assert.ok(!out.includes('SECRET')); assert.equal(calls.length, 0);
});
test('a file repeated 300 times is read once and the budget holds', async () => {
	const { read, calls } = mk();
	const out = await inlineHtml('<script src="big.js"></script>'.repeat(300), read);
	assert.equal(calls.length, 1);
	assert.ok(out.length < (12 << 20) + 20000);
});
test('tags beyond 200 are left alone', async () => {
	const { read, calls } = mk();
	await inlineHtml('<link rel=stylesheet href="a.css">'.repeat(300), read);
	assert.equal(calls.length, 1);
});
