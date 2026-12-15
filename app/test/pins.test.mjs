import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPinOp, applyPin, PIN_MAX } from '../lib/pins.mjs';

test('cleanPinOp accepts each kind and refuses bad input', () => {
	assert.deepEqual(cleanPinOp({ kind: 'file', ref: '/mnt/x/a.md' }), { kind: 'file', ref: '/mnt/x/a.md', on: true });
	assert.deepEqual(cleanPinOp({ kind: 'file', ref: 'mac:/Users/b/x.txt', on: false }), { kind: 'file', ref: 'mac:/Users/b/x.txt', on: false });
	assert.equal(cleanPinOp({ kind: 'link', ref: 'https://e.com/a', label: '  The   doc ' }).label, 'The doc');
	assert.equal(cleanPinOp({ kind: 'media', ref: '/uploads/s/p.png' }).kind, 'media');
	assert.deepEqual(cleanPinOp({ kind: 'msg', ref: '0b6f1c2e-1111-4a4a-9b9b-123456789abc:2', who: 'claude' }).who, 'claude');
	assert.equal(cleanPinOp({ kind: 'msg', ref: '0b6f1c2e-1111-4a4a-9b9b-123456789abc', who: 'user' }).who, 'user');
	for (const bad of [null, {}, { kind: 'chat', ref: 'x' }, { kind: 'file', ref: '' }, { kind: 'file', ref: 'a\nb' }, { kind: 'file', ref: 'x'.repeat(3000) },
		{ kind: 'link', ref: 'javascript:alert(1)' }, { kind: 'media', ref: '/etc/passwd' }, { kind: 'msg', ref: 'not a uuid!' }])
		assert.throws(() => cleanPinOp(bad), /pin:/);
});

test('applyPin adds newest first, moves a repeat to the top, removes', () => {
	let l = applyPin(undefined, cleanPinOp({ kind: 'file', ref: '/a', label: 'A' }), 1);
	l = applyPin(l, cleanPinOp({ kind: 'link', ref: 'https://b' }), 2);
	assert.deepEqual(l.map((p) => p.ref), ['https://b', '/a']);
	const before = l;
	l = applyPin(l, cleanPinOp({ kind: 'file', ref: '/a' }), 3);
	assert.deepEqual(l.map((p) => p.ref), ['/a', 'https://b']);
	assert.equal(l[0].label, 'A', 'label kept when pinned again without one');
	assert.equal(before.length, 2); assert.equal(before[0].ref, 'https://b', 'input untouched');
	l = applyPin(l, cleanPinOp({ kind: 'file', ref: '/a', on: false }));
	assert.deepEqual(l.map((p) => p.ref), ['https://b']);
	assert.deepEqual(applyPin(l, cleanPinOp({ kind: 'file', ref: '/zzz', on: false })), l, 'unpinning something not pinned changes nothing');
	// same ref, different kind: two pins
	l = applyPin(l, cleanPinOp({ kind: 'file', ref: '/uploads/x.png' }));
	l = applyPin(l, cleanPinOp({ kind: 'media', ref: '/uploads/x.png' }));
	assert.equal(l.length, 3);
});

test('applyPin caps the list', () => {
	let l = [];
	for (let i = 0; i < PIN_MAX + 10; i++) l = applyPin(l, cleanPinOp({ kind: 'file', ref: '/f' + i }), i);
	assert.equal(l.length, PIN_MAX);
	assert.equal(l[0].ref, '/f' + (PIN_MAX + 9));
});
