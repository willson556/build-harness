// the Projects page's folder tree (public/js/memory-tree.js): nesting by path inside the workspace and Home, folding a lone folder
// into its child, counts, problems and profiles over a fold, newest change first
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectTree } from '../public/js/memory-tree.js';

const ROOT = '/ws', HOME = '/home/u';
const row = (path, name, at, more = {}) => ({ account: 'personal', folder: String(path).replace(/[^a-zA-Z0-9]/g, '-'), path, name, lastWritten: at, problems: 0, ...more });
const shape = (items) => items.map((x) => (x.kind === 'group' ? { g: x.label, n: x.count, own: x.rows.length, in: shape(x.children) } : x.label));

test('nests by folder inside the workspace and Home; plain folders stay leaves; newest first', () => {
	const t = projectTree([
		row('/ws/app', 'app', 50),
		row('/ws/co', 'co', 10),
		row('/ws/co/hiring', 'co/hiring', 20),
		row('/ws/co/projects/a', 'co/projects/a', 30),
		row('/ws/co/projects/b', 'co/projects/b', 40),
		row(HOME, 'Home', 5),
		row('/home/u/.local/state/scratch', 'Scratch', 1),
	], { root: ROOT, home: HOME });
	assert.deepEqual(shape(t), ['app', { g: 'co', n: 3, own: 1, in: [{ g: 'projects', n: 2, own: 0, in: ['b', 'a'] }, 'hiring'] }, { g: 'Home', n: 1, own: 1, in: ['Scratch'] }]);
	assert.equal(t[1].newest, 40); assert.equal(t[1].key, 'co'); assert.equal(t[1].children[0].key, 'co/projects');
});

test('a folder with no memory and one thing inside folds into it; two profiles share one leaf', () => {
	const t = projectTree([row('/ws/x/y/z', 'x/y/z', 1), row('/ws/p', 'p', 2), row('/ws/p', 'p', 3, { account: 'work' })], { root: ROOT, home: HOME });
	assert.deepEqual(shape(t), ['p', 'x/y/z']);
	assert.equal(t[0].rows.length, 2); assert.equal(t[1].key, 'x/y/z');
	const g = projectTree([row('/ws/x/y/a', 'x/y/a', 1), row('/ws/x/y/b', 'x/y/b', 2)], { root: ROOT, home: HOME });
	assert.deepEqual(shape(g), [{ g: 'x/y', n: 2, own: 0, in: ['b', 'a'] }]);
});

test('a fold sums problems and profiles over everything inside; unknown and outside folders stand alone', () => {
	const t = projectTree([
		row('/ws/co', 'co', 1, { problems: 1 }), row('/ws/co/a', 'co/a', 2, { problems: 2, account: 'work' }), row('/ws/co/b/c', 'co/b/c', 3), row('/ws/co/b/d', 'co/b/d', 4, { problems: 1 }),
		row(null, '-odd-folder', 0, { folder: '-odd-folder' }), row('/opt/thing', '/opt/thing', 9),
	], { root: ROOT, home: HOME });
	const co = t.find((x) => x.label === 'co');
	assert.equal(co.problems, 4); assert.deepEqual(co.accounts.sort(), ['personal', 'work']); assert.equal(co.count, 3);
	assert.equal(co.children.find((x) => x.label === 'b').problems, 1);
	assert.deepEqual(t.filter((x) => x.kind === 'leaf').map((x) => x.label), ['/opt/thing', '-odd-folder']);
	assert.deepEqual(projectTree([], { root: ROOT, home: HOME }), []);
});

test('no workspace known: paths still nest under Home, others stand alone', () => {
	const t = projectTree([row(HOME, 'Home', 1), row('/home/u/projects/a', '~/projects/a', 2), row('/srv/a', '/srv/a', 3)], { home: HOME });
	assert.deepEqual(shape(t), ['/srv/a', { g: 'Home', n: 1, own: 1, in: ['projects/a'] }]);
});
