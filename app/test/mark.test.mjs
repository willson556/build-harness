// a chat's own mark: meta `mark` {seed, hue} (cleanMark/markOf in lib/chat.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanMark, markOf } from '../lib/chat.mjs';

test('cleanMark merges, clears and validates', () => {
	assert.deepEqual(cleanMark({ seed: 'abc123' }), { seed: 'abc123' });
	assert.deepEqual(cleanMark({ hue: 212 }, { seed: 'abc' }), { seed: 'abc', hue: 212 });
	assert.deepEqual(cleanMark({ seed: null }, { seed: 'abc', hue: 4 }), { hue: 4 });
	assert.equal(cleanMark({ hue: null }, { hue: 4 }), null);
	assert.equal(cleanMark(null, { hue: 4 }), null);
	assert.deepEqual(cleanMark({}, { hue: 4, junk: 1 }), { hue: 4 });
	for (const bad of [{ hue: 360 }, { hue: -1 }, { hue: 1.5 }, { hue: '4' }, { seed: 'a b' }, { seed: 'x'.repeat(17) }, { seed: 5 }, [], 'x'])
		assert.throws(() => cleanMark(bad), (e) => e.status === 400, JSON.stringify(bad));
});
test('markOf reads only the known fields', () => {
	assert.equal(markOf({}), null);
	assert.equal(markOf(null), null);
	assert.deepEqual(markOf({ mark: { seed: 'a', hue: 3, x: 1 } }), { seed: 'a', hue: 3 });
	assert.equal(markOf({ mark: { hue: 'red' } }), null);
});
