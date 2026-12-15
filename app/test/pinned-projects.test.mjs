// The pinnedProjects pref's validation (lib/pinned-projects.mjs; PUT /api/prefs answers 400 for null)
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanPinnedProjects, PIN_PROJECTS_MAX, PIN_PROJECT_NAME_MAX } from '../lib/pinned-projects.mjs';

test('a list of names passes, in order, duplicates dropped (first wins)', () => {
	assert.deepEqual(cleanPinnedProjects(['build', 'Home', 'build', 'Scratch']), ['build', 'Home', 'Scratch']);
	assert.deepEqual(cleanPinnedProjects([]), []);
});
test('not a list, or a bad entry, is refused', () => {
	for (const v of [null, undefined, 'build', {}, 5, [''], ['  '], [1], [null], ['ok', ['x']], ['x'.repeat(PIN_PROJECT_NAME_MAX + 1)]]) assert.equal(cleanPinnedProjects(v), null, JSON.stringify(v));
});
test('the limits: 200 characters a name, 50 names', () => {
	assert.deepEqual(cleanPinnedProjects(['x'.repeat(PIN_PROJECT_NAME_MAX)]), ['x'.repeat(PIN_PROJECT_NAME_MAX)]);
	const fifty = Array.from({ length: PIN_PROJECTS_MAX }, (_, i) => 'p' + i);
	assert.equal(cleanPinnedProjects(fifty).length, PIN_PROJECTS_MAX);
	assert.equal(cleanPinnedProjects([...fifty, 'one more']), null);
	assert.equal(cleanPinnedProjects([...fifty, 'p3']), null, 'over the count even when the extra is a duplicate');
});
