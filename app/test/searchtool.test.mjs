import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webSearch, SEARCH_TOOLS } from '../lib/searchtool.mjs';

const stub = (body, { status = 200, seen = [] } = {}) => async (u) => { seen.push(u); return { ok: status === 200, status, json: async () => body }; };
const URL_ = 'http://search.test';

test('results become a numbered list with links and snippets; the query goes as JSON with filters', async () => {
	const seen = [];
	const r = await webSearch({ query: ' arc b60 ', max_results: 2, time_range: 'week', language: 'en' }, { url: URL_, get: stub({ results: [
		{ title: 'One', url: 'https://a.example/1', content: 'first   snippet', publishedDate: '2026-11-30T10:00:00' },
		{ title: 'bad', url: 'javascript:alert(1)' }, { title: 'obj', url: { x: 1 } }, { title: 'Two', url: 'https://b.example/2' }, { title: 'Three', url: 'https://c.example/3' }, { title: 'no url' }],
		answers: ['42', { answer: '43' }], unresponsive_engines: [['duckduckgo', 'CAPTCHA']] }, { seen }) });
	const t = r.content[0].text;
	assert.equal(r.isError, undefined);
	assert.match(t, /^Results for "arc b60"/);
	assert.match(t, /1\. One\n   https:\/\/a\.example\/1\n   published 2026-11-30\n   first snippet/);
	assert.match(t, /2\. Two\n   https:\/\/b\.example\/2/);
	assert.doesNotMatch(t, /Three/);
	assert.match(t, /Answer: 42 \| 43/); assert.match(t, /untrusted web content/); assert.doesNotMatch(t, /javascript:|object Object/); assert.match(t, /did not answer: duckduckgo/);
	const u = new URL(seen[0]);
	assert.equal(u.origin + u.pathname, 'http://search.test/search');
	assert.deepEqual(Object.fromEntries(u.searchParams), { q: 'arc b60', format: 'json', safesearch: '0', time_range: 'week', language: 'en' });
	assert.deepEqual(SEARCH_TOOLS, ['mcp__build__web_search']);
});

test('errors are tool errors, never throws', async () => {
	assert.equal((await webSearch({ query: '' }, { url: URL_, get: stub({}) })).isError, true);
	assert.match((await webSearch({ query: 'x' }, { url: '', get: stub({}) })).content[0].text, /not set up/);
	assert.match((await webSearch({ query: 'x' }, { url: URL_, get: stub({}, { status: 403 }) })).content[0].text, /403 \(is json/);
	const boom = await webSearch({ query: 'x' }, { url: URL_, get: async () => { throw new Error('ECONNREFUSED'); } });
	assert.equal(boom.isError, true); assert.match(boom.content[0].text, /ECONNREFUSED/);
	assert.match((await webSearch({ query: 'x' }, { url: URL_, get: stub({ results: [] }) })).content[0].text, /^No results for "x"/);
});

test('bad filters are dropped and max_results is clamped', async () => {
	const seen = [];
	const many = { results: Array.from({ length: 30 }, (_, i) => ({ title: `t${i}`, url: `https://x.example/${i}` })) };
	const r = await webSearch({ query: 'q', max_results: 99, time_range: 'decade', language: 'en; drop' }, { url: URL_, get: stub(many, { seen }) });
	assert.match(r.content[0].text, /20\. t19/); assert.doesNotMatch(r.content[0].text, /21\./);
	const p = new URL(seen[0]).searchParams; assert.equal(p.get('time_range'), null); assert.equal(p.get('language'), null);
});

test('a non-JSON body or a timeout is a tool error', async () => {
	const bad = await webSearch({ query: 'x' }, { url: URL_, get: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }) });
	assert.equal(bad.isError, true); assert.match(bad.content[0].text, /Unexpected token/);
	const slow = await webSearch({ query: 'x' }, { url: URL_, get: async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); } });
	assert.equal(slow.isError, true); assert.match(slow.content[0].text, /timeout/);
	assert.match((await webSearch({ query: 'x' }, { url: URL_, get: stub({ results: 'nope' }) })).content[0].text, /^No results/);
});
