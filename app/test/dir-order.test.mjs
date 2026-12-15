// Folder listing order on the server (routes/files.mjs dirOrder, 2026-12-14): folders first, by name with numbers in order, or
// newest first with ?sort=recent, decided BEFORE the listing is cut at 500 (the page's Modified header).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirOrder } from '../routes/files.mjs';

const E = () => [{ name: 'b.txt', mtime: 5 }, { name: 'file-10', mtime: 9 }, { name: 'sub', dir: true, mtime: 1 }, { name: 'file-2', mtime: 2 }, { name: 'a.txt', mtime: 9 }, { name: 'old', dir: true, mtime: 7 }];
const names = (l) => l.map((e) => e.name);

test('by name: folders first, numbers in order', () => {
	assert.deepEqual(names(dirOrder(E(), new URL('http://x/api/file?path=/x'))), ['old', 'sub', 'a.txt', 'b.txt', 'file-2', 'file-10']);
	assert.deepEqual(names(dirOrder(E(), null)), ['old', 'sub', 'a.txt', 'b.txt', 'file-2', 'file-10']);
});
test('sort=recent: folders first, newest first, ties by name', () => {
	assert.deepEqual(names(dirOrder(E(), new URL('http://x/api/file?path=/x&sort=recent'))), ['old', 'sub', 'a.txt', 'file-10', 'b.txt', 'file-2']);
});
test('name-desc and recent-asc reverse, folders still first', () => {
	assert.deepEqual(names(dirOrder(E(), new URL('http://x/api/file?sort=name-desc'))), ['sub', 'old', 'file-10', 'file-2', 'b.txt', 'a.txt']);
	assert.deepEqual(names(dirOrder(E(), new URL('http://x/api/file?sort=recent-asc'))), ['sub', 'old', 'file-2', 'b.txt', 'file-10', 'a.txt']);
});
test('an unknown sort is the name order', () => {
	assert.deepEqual(names(dirOrder(E(), new URL('http://x/api/file?sort=size'))), ['old', 'sub', 'a.txt', 'b.txt', 'file-2', 'file-10']);
});
