// tools/build-mcp.mjs list_chats: time phrases, filters, search past the first rows, the row fields. No server: a stub api.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWhen, listChats, chatRow, localIso, checkArgs, findProject, TOOLS, handle } from '../tools/build-mcp.mjs';

const NOW = new Date(2026, 10, 19, 10, 0).getTime(); // Thu 2026-11-19 10:00 local
const H = 3600_000, D = 86400_000;

test('time phrases', () => {
	assert.equal(parseWhen('2h', NOW).at, NOW - 2 * H);
	assert.equal(parseWhen('3 days ago', NOW).at, NOW - 3 * D);
	assert.equal(parseWhen('30m', NOW).at, NOW - 30 * 60_000);
	assert.deepEqual(parseWhen('today', NOW), { at: new Date(2026, 10, 19).getTime(), end: new Date(2026, 10, 20).getTime() });
	assert.deepEqual(parseWhen('yesterday', NOW), { at: new Date(2026, 10, 18).getTime(), end: new Date(2026, 10, 19).getTime() });
	assert.equal(parseWhen('monday', NOW).at, new Date(2026, 10, 16).getTime());
	assert.equal(parseWhen('thu', NOW).at, new Date(2026, 10, 19).getTime());
	assert.deepEqual(parseWhen('2026-11-01', NOW), { at: new Date(2026, 10, 1).getTime(), end: new Date(2026, 10, 2).getTime() });
	assert.equal(parseWhen('2026-11-18 14:30', NOW).at, new Date(2026, 10, 18, 14, 30).getTime());
	assert.equal(parseWhen('2026-11-18T22:30:00Z', NOW).at, Date.UTC(2026, 10, 18, 22, 30));
	assert.equal(parseWhen(String(NOW), NOW).at, NOW);
	assert.equal(parseWhen('', NOW), null);
	assert.throws(() => parseWhen('blah', NOW), /can't read the time/);
	assert.match(localIso(NOW), /^2026-11-19T10:00[+-]\d\d:\d\d$/);
});

const row = (i, extra = {}) => ({ id: `id${i}`, title: `chat ${i}`, project: i % 2 ? 'build-harness' : 'Home', account: 'personal', state: 'idle', last: NOW - i * H, createdAt: NOW - i * H - D, firstPrompt: `first ${i}`, preview: i === 1 ? '' : `latest ${i}`, ...extra });
const ROWS = Array.from({ length: 120 }, (_, i) => row(i));
function stub() {
	const calls = [];
	const call = async (method, p, body) => {
		calls.push({ method, p, body });
		if (p.startsWith('/api/sessions?')) { const qs = new URLSearchParams(p.split('?')[1]); return { sessions: ROWS.slice(0, Number(qs.get('limit'))) }; }
		if (p === '/api/search') return { rows: ROWS.filter((r) => r.id.endsWith('7')).reverse().slice(0, body.limit).map((r) => ({ ...r, hit: { text: `…${r.title} matched…`, at: 1, len: 2 } })), total: 12, pending: 0 };
		if (p === '/api/previews') return { previews: Object.fromEntries(body.ids.map((id) => [id, `lazy ${id}`])) };
		throw new Error(p);
	};
	return { call, calls };
}

test('plain list: limit, rows carry the summary fields, lazy previews filled', async () => {
	const { call, calls } = stub();
	const r = await listChats({ limit: 3 }, call, NOW);
	assert.ok(calls[0].p.includes('limit=2000'), 'asks for every row so matched is the true total');
	assert.equal(r.shown, 3); assert.equal(r.matched, 120);
	assert.match(r.more, /^117 more not shown/, 'a cut-off list always says so (2026-12-09: 20 of 1000 chats looked complete)');
	const [a, b] = r.chats;
	assert.equal(a.first, 'first 0'); assert.equal(a.latest, 'latest 0'); assert.equal(a.ago, '0s'); assert.ok(a.created && a.last);
	assert.equal(b.latest, 'lazy id1', 'a row without a preview gets the lazy one');
	assert.deepEqual(calls.find((c) => c.p === '/api/previews').body.ids, ['id1']);
});

test('time window: since/until by last or created, over every chat, not the first page', async () => {
	const { call, calls } = stub();
	const r = await listChats({ since: '100h', until: '90h', limit: 50 }, call, NOW);
	assert.ok(calls[0].p.includes('limit=2000'), 'a filtered list asks for everything');
	assert.deepEqual(r.chats.map((c) => c.id), ['id91', 'id92', 'id93', 'id94', 'id95', 'id96', 'id97', 'id98', 'id99', 'id100']);
	assert.equal(r.matched, 10); assert.ok(r.window.since && r.window.until);
	const c = await listChats({ since: '100h', by: 'created', project: 'home', limit: 500 }, stub().call, NOW);
	assert.ok(c.chats.every((x) => x.project === 'Home'));
	assert.deepEqual(c.chats.map((x) => x.id), ['id0', 'id2', 'id4', 'id6', 'id8', 'id10', 'id12', 'id14', 'id16', 'id18', 'id20', 'id22', 'id24', 'id26', 'id28', 'id30', 'id32', 'id34', 'id36', 'id38', 'id40', 'id42', 'id44', 'id46', 'id48', 'id50', 'id52', 'id54', 'id56', 'id58', 'id60', 'id62', 'id64', 'id66', 'id68', 'id70', 'id72', 'id74', 'id76']);
});

test('search: the full-text search over all chats, then filters, then the limit', async () => {
	const { call, calls } = stub();
	const r = await listChats({ q: 'seven', limit: 2 }, call, NOW);
	assert.deepEqual(calls[0].body, { q: 'seven', all: false, limit: 5000 });
	assert.equal(r.matched, 12); assert.equal(r.shown, 2); assert.match(r.more, /10 more/);
	assert.equal(r.chats[0].id, 'id117', 'old chats are found: the search is not cut at the first 50');
	assert.equal(r.chats[0].match, '…chat 117 matched…');
	const t = await listChats({ q: 'seven', until: '100h' }, stub().call, NOW);
	assert.deepEqual(t.chats.map((c) => c.id), ['id117', 'id107']);
});

test('row: state words, optional flags, cached summary', () => {
	const r = chatRow(row(2, { state: 'running', pinned: true, summary: { text: 'did X', upTo: 'now' }, context: 40 }), NOW);
	assert.equal(r.state, 'working'); assert.equal(r.pinned, true); assert.equal(r.summary, 'did X'); assert.equal(r.context, 40);
	assert.equal('unread' in chatRow(row(3), NOW), false);
});

test('no filter, default limit: matched is the true total and the more note shows; a complete list has none', async () => {
	const r = await listChats({}, stub().call, NOW);
	assert.equal(r.shown, 100); assert.equal(r.matched, 120); assert.match(r.more, /^20 more/);
	assert.ok(r.chats.slice(0, 20).every((c) => !c.short && 'first' in c), 'the first 20 are full rows');
	assert.ok(r.chats.slice(20).every((c) => c.short && c.title && c.link && c.ago && !('first' in c) && !('latest' in c)), 'the rest are short');
	const all = await listChats({ limit: 500 }, stub().call, NOW);
	assert.equal(all.matched, 120); assert.equal(all.shown, 120); assert.equal('more' in all, false);
	const cap = await listChats({ limit: 5 }, async () => ({ sessions: Array.from({ length: 2000 }, (_, i) => row(i)) }), NOW);
	assert.match(cap.more, /^1995\+ more/, 'at the server cap the count says "+"');
});

test('unknown parameters are an error naming the valid ones, with a near match', async () => {
	const lc = TOOLS.find((t) => t.name === 'list_chats'), sd = TOOLS.find((t) => t.name === 'send'), rn = TOOLS.find((t) => t.name === 'rename_chat');
	for (const k of ['query', 'search', 'text', 'Q']) assert.throws(() => checkArgs(lc, { [k]: 'csb' }), new RegExp(`"${k}" \\(did you mean q\\?\\).*Valid parameters: scope, q, project`));
	assert.throws(() => checkArgs(lc, { projet: 'csb' }), /did you mean project\?/);
	assert.throws(() => checkArgs(lc, { zzz: 1 }), (e) => !/did you mean/.test(e.message) && /unknown parameter "zzz"/.test(e.message));
	assert.throws(() => checkArgs(sd, { chat: 'x', text: 'hi' }), /"chat" \(did you mean to\?\)/, 'send chat: the old send_message parameter');
	assert.throws(() => checkArgs(sd, { to: 'auto', message: 'hi' }), /"message" \(did you mean text\?\)/, 'send message: the old new_chat parameter');
	assert.throws(() => checkArgs(rn, { id: 'x', title: 't' }), /did you mean chat\?/, 'rename_chat id: used to rename THIS chat');
	assert.throws(() => checkArgs(rn, {}), /missing "title"/);
	checkArgs(lc, { q: 'x', limit: 5 }); checkArgs(TOOLS.find((t) => t.name === 'chat_status'), {});
	const r = await handle({ id: 1, method: 'tools/call', params: { name: 'list_chats', arguments: { query: 'csb' } } });
	assert.equal(r.result.isError, true); assert.match(r.result.content[0].text, /did you mean q/);
});

test('every tool parameter has a description', () => {
	const none = TOOLS.flatMap((t) => Object.entries(t.input || {}).filter(([, v]) => !v.description && !v.enum).map(([k]) => `${t.name}.${k}`));
	assert.deepEqual(none, []);
});

test('project by name: exact, case-insensitive, a prefix only when one project has it', () => {
	const ps = ['Home', 'Scratch', 'scratch', 'csb', 'csb-bom', 'build-harness'].map((name) => ({ name, path: `/p/${name}` }));
	assert.equal(findProject(ps, 'scratch').path, '/p/scratch'); assert.equal(findProject(ps, 'CSB').name, 'csb');
	assert.equal(findProject(ps, 'build').name, 'build-harness');
	assert.throws(() => findProject(ps, 'cs'), /could be csb, csb-bom/); assert.throws(() => findProject(ps, 'nope'), /no project "nope"/);
});

test('sidebar sections: rows name their section, `section` filters, an unknown one is an error', async () => {
	const rows = [row(1, { section: 'sec0001' }), row(2), row(3, { section: 'sec0002' }), row(4, { section: 'gone000' })];
	const call = async (method, p) => {
		if (p.startsWith('/api/sessions?')) return { sessions: rows.map((r) => ({ ...r })) };
		if (p === '/api/sections') return { sections: [{ id: 'sec0001', name: 'Ideas' }, { id: 'sec0002', name: 'Errands' }] };
		if (p === '/api/previews') return { previews: {} };
		throw new Error(p);
	};
	const all = await listChats({}, call, NOW);
	assert.deepEqual(all.chats.map((c) => c.section ?? null), ['Ideas', null, 'Errands', null]); // a stale id names nothing
	const ideas = await listChats({ section: 'ideas' }, call, NOW);
	assert.deepEqual(ideas.chats.map((c) => c.id), ['id1']);
	const none = await listChats({ section: '' }, call, NOW);
	assert.deepEqual(none.chats.map((c) => c.id), ['id2', 'id4']);
	await assert.rejects(listChats({ section: 'Work' }, call, NOW), /no section "Work"\. Sections: Ideas, Errands/);
});
