// lib/http.mjs: the route matcher (decoded segments, params, wildcard, regexp rows, the control-socket flag) and the JSON helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Routes, HttpError, json } from '../lib/http.mjs';

const seg = (p) => p.split('/').filter(Boolean).map(decodeURIComponent);
const R = new Routes([
	['GET', '/api/a', () => 'a'],
	[['GET', 'POST'], '/api/b/:name', (c) => c.params.name, { where: { name: /^[a-z]+$/ } }],
	['*', '/api/w/**', () => 'w', { ctl: 'never' }],
	['GET', /^\/api\/r\/(?<id>\d+)$/, (c) => c.params.id],
]);

test('exact rows match their method and path only', () => {
	assert.ok(R.find('GET', seg('/api/a')));
	assert.equal(R.find('POST', seg('/api/a')), null);
	assert.equal(R.find('GET', seg('/api/a/x')), null);
	assert.equal(R.find('GET', seg('/api')), null);
});
test('a param takes one segment and its where rule decides', () => {
	assert.equal(R.find('POST', seg('/api/b/foo')).params.name, 'foo');
	assert.equal(R.find('GET', seg('/api/b/Foo')), null, 'fails where: falls through to the old chain');
	assert.equal(R.find('GET', seg('/api/b/foo/log')), null);
});
test('matching is on decoded segments: %-escapes and a trailing slash cannot dodge a row', () => {
	assert.ok(R.find('GET', seg('/api/%61')), '%61 is a');
	assert.ok(R.find('GET', seg('/api/a/')));
	assert.ok(R.find('GET', seg('/api//a')));
});
test('a wildcard row covers the path itself and everything under it', () => {
	for (const p of ['/api/w', '/api/w/', '/api/w/x', '/api/w/x/y', '/api/%77/x']) assert.ok(R.find('PATCH', seg(p)), p);
	assert.equal(R.find('GET', seg('/api/x')), null);
});
test('regexp rows give their named groups as params', () => {
	assert.equal(R.find('GET', seg('/api/r/42')).params.id, '42');
	assert.equal(R.find('GET', seg('/api/r/x')), null);
});
test('the first matching row wins', () => {
	const T = new Routes([['GET', '/x', () => 1], ['GET', '/x', () => 2]]);
	assert.equal(T.find('GET', seg('/x')).row.handler(), 1);
});
test("ctl: 'never' refuses the control socket before the handler runs, other callers pass", async () => {
	let ran = 0; const T = new Routes([['*', '/z/**', () => { ran++; return 'ok'; }, { ctl: 'never' }], ['*', '/y', () => 'y']]);
	const hit = T.find('POST', seg('/z/q'));
	await assert.rejects(T.run(hit, { who: { ctl: true } }), (e) => e instanceof HttpError && e.status === 403);
	assert.equal(ran, 0);
	assert.equal(await T.run(hit, { who: { ctl: false } }), 'ok');
	assert.equal(await T.run(T.find('GET', seg('/y')), { who: { ctl: true } }), 'y', 'a row without the flag is open to the socket');
});
test('json() writes status, type and a length', () => {
	let head, out; const res = { req: { headers: {} }, writeHead: (s, h) => { head = [s, h]; }, end: (b) => { out = b; } };
	json(res, 201, { a: 1 });
	assert.equal(head[0], 201); assert.equal(head[1]['content-type'], 'application/json'); assert.equal(head[1]['cache-control'], 'no-store');
	assert.equal(out, '{"a":1}');
});
