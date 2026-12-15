// Reusing an open chat (Ben, 2026-11-17): what the dispatcher sees per candidate, when its pick is refused, his own pick on the
// card, and the follow-up note a reused chat gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.ACCOUNTS = 'personal:,work:/tmp/none'; process.env.BOARD_NOTIFY = '0';
const { Board } = await import('../lib/board.mjs');

const ID = (n) => `0000000${n}-0000-4000-8000-000000000000`;
function setup({ rows = [], archived = [], meta = {} } = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'board-reuse-'));
	const home = path.join(dir, 'home'), proj = path.join(dir, 'proj'), other = path.join(dir, 'other');
	for (const d of [home, proj, other]) mkdirSync(d);
	const sent = [], created = [];
	const views = new Map();
	const chat = {
		views, working: () => 0, usage: async () => null,
		list: async ({ scope } = {}) => (scope === 'archived' ? archived : rows).map((r) => ({ ...r, cwd: r.cwd === 'proj' ? proj : r.cwd === 'other' ? other : r.cwd === 'home' ? home : r.cwd })),
		store: { session: (id) => ({ origin: rows.concat(archived).find((r) => r.id === id)?.origin || 'build', ...meta[id] }), upsertSession: () => {} },
		view: async (id) => { const r = [...rows, ...archived].find((x) => x.id === id); if (!r) return null; const cwd = r.cwd === 'proj' ? proj : r.cwd === 'other' ? other : home; return views.get(id) || { id, cwd, account: r.account, queued: [], live: r.state && r.state !== 'asleep' ? { state: () => r.state } : null, status: () => ({ title: r.title }) }; },
		message: async (v, m) => { sent.push({ id: v.id, ...m }); },
		create: async ({ cwd, account }) => { const v = { id: ID(9), cwd, account, queued: [], status: () => ({ title: 'new' }) }; created.push(v); return v; }
	};
	const b = new Board({ chat, dataDir: dir, projects: () => [{ name: 'Home', path: home }, { name: 'proj', path: proj }, { name: 'other', path: other }] });
	return { b, dir, home, proj, other, sent, created };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const row = (n, o) => ({ id: ID(n), title: `chat ${n}`, project: 'proj', account: 'personal', state: 'asleep', origin: 'build', last: Date.now() - n * 60_000, preview: `last line ${n}`, ...o });

test('a thought tacks onto an open chat only when the dispatcher is sure (relevance high) and the chat may take it', async () => {
	const rows = [row(1, { cwd: 'proj' }), row(2, { cwd: 'proj', state: 'running' }), row(3, { cwd: 'other' })];
	const { b, proj, sent, created } = setup({ rows });
	let pick = {};
	b.triage = async (text, hint, asked, cands) => { b.seen = cands; return { kind: 'task', title: 't', account: 'personal', project: proj, projectName: 'proj', target: 'new', brief: text, reason: 'r', auto: true, by: 'model', ...pick }; };
	const go = async (text, p) => { pick = p; const c = await b.add({ text }); await settle(); return b.card(c.id); };
	let k = await go('also make it blue', { target: ID(1) });
	assert.equal(k.session, ID(1)); assert.equal(k.newChat, false); assert.match(sent.at(-1).text, /sent to this chat because it is on the same topic/); assert.equal(sent.at(-1).when, 'after');
	assert.ok(b.seen.some((r) => r.id === ID(1)), 'the dispatcher was shown the open chats');
	assert.equal(created.length, 0);
	k = await go('fix the other thing', { target: ID(2) });
	assert.equal(k.session, ID(9), 'busy chat: a new one'); assert.match(k.proposal.reason, /busy/);
	k = await go('and in other', { target: ID(3) });
	assert.match(k.proposal.reason, /it is in other/); assert.equal(k.proposal.target, 'new');
});

test('triage keeps a chat target only with relevance high', async () => {
	const { b, proj } = setup({ rows: [row(1, { cwd: 'proj' })] });
	const src = (await import('node:fs')).readFileSync(new URL('../lib/board.mjs', import.meta.url), 'utf8');
	assert.match(src, /"relevance"/); assert.match(src, /Recent chats:/);
	assert.match(src, /j\.relevance === 'high' && chats\.some/);
});

test('he picks the chat on the card: the card takes its project and account, and it is never second-guessed', async () => {
	const rows = [row(1, { cwd: 'other', account: 'work', state: 'running' })];
	const { b, proj, other, sent } = setup({ rows });
	b.triage = async () => ({ kind: 'task', title: 't', account: 'personal', project: proj, projectName: 'proj', target: 'new', brief: 'x', reason: 'r', auto: true, by: 'model' });
	b.full = () => true; // waiting for a slot, so there is time to pick
	const c = await b.add({ text: 'fix Z' }); await settle();
	assert.equal(b.card(c.id).waiting, true);
	await b.act(c.id, 'target', { target: ID(1) });
	let k = b.card(c.id);
	assert.deepEqual([k.proposal.target, k.account, k.project, k.proposal.projectName, k.proposal.where], [ID(1), 'work', other, 'other', 'Open chat "chat 1" · queued as its next message']);
	await b.act(c.id, 'target', { target: 'new' });
	k = b.card(c.id);
	assert.deepEqual([k.proposal.target, k.account, k.project], ['new', 'personal', proj], 'back to the dispatcher\'s project');
	await b.act(c.id, 'target', { target: ID(1) });
	b.full = () => false; b.sync(); await settle();
	assert.equal(sent[0].id, ID(1), 'busy and on another account, but he chose it');
	await assert.rejects(b.act(c.id, 'target', { target: 'new' }), /already started/);
	b.full = () => true;
	const d = await b.add({ text: 'fix Q' }); await settle();
	await assert.rejects(b.act(d.id, 'target', { target: 'nope' }), /no such chat/);
});

test('a follow-up card in a board-started chat still moves from Review to Done on a later "Merged:" turn', async () => {
	const { b } = setup({ rows: [row(1, { cwd: 'proj' })], meta: { [ID(1)]: { board: 'cafe0001', lastResultAt: Date.now(), preview: 'Merged: fix into master' } } });
	await b.load();
	b.data.cards.push({ id: 'beef0001', title: 'y', kind: 'task', session: ID(1), col: 'review', newChat: false, finishedAt: Date.now() - 1000, updated: 0 });
	b.sync();
	assert.equal(b.card('beef0001').col, 'done');
});

test('a card he points at an auto:false project or with risky words keeps going; its chat is told to ask first', async () => {
	const { b, dir, proj, sent } = setup({ rows: [row(1, { cwd: 'other' }), row(2, { cwd: 'proj' })] });
	(await import('node:fs')).writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ other: { auto: false } }));
	await b.load();
	const mk = (id, text) => { const c = { id, title: 't', text, source: 'thought', col: 'inbox', state: 'proposed', waiting: true, updated: 0, proposal: { kind: 'task', target: 'new', project: proj, projectName: 'proj', account: 'personal', auto: true, ship: false, where: 'x', reason: 'r' } }; b.data.cards.push(c); return c; };
	b.full = () => true;
	mk('dead0001', 'fix the thing');
	await b.act('dead0001', 'target', { target: ID(1) });
	let k = b.card('dead0001');
	assert.deepEqual([k.col, k.waiting], ['inbox', true]); assert.match(k.proposal.guard, /Tasks in other need their OK/);
	mk('dead0002', 'fix it and deploy it');
	await b.act('dead0002', 'target', { target: ID(2) });
	k = b.card('dead0002');
	assert.deepEqual([k.col, k.proposal.g.held], ['inbox', 'deploy']); assert.match(k.proposal.guard, /"deploy"/);
	b.full = () => false; b.sync(); await settle(); b.sync(); await settle();
	assert.equal(b.card('dead0001').col, 'doing'); assert.equal(b.card('dead0002').col, 'doing');
	assert.ok(sent.some((m) => m.id === ID(1) && /need their OK before anything changes/.test(m.text)));
	assert.ok(sent.some((m) => m.id === ID(2) && /says "deploy"/.test(m.text)));
});

test('on load: an old reuse pick is kept (checked again at dispatch); a sorted thought left in the Inbox is re-armed to start', async () => {
	const { b, dir } = setup();
	const old = { id: 'old00001', title: 't', text: 'x', source: 'thought', col: 'inbox', state: 'proposed', kind: 'task', updated: 0, proposal: { kind: 'task', target: ID(1), targetTitle: 'A', where: 'Open chat "A" · queued as its next message', projectName: 'proj', account: 'personal' } };
	(await import('node:fs')).writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ cards: [old] }));
	await b.load();
	assert.equal(b.card('old00001').proposal.target, ID(1)); assert.equal(b.card('old00001').waiting, true); assert.equal(b.card('old00001').col, 'inbox');
});

test('reuse is refused for chats started outside build, with background work, in voice/meeting mode, or archived', async () => {
	const { b, proj, created } = setup({ rows: [row(1, { cwd: 'proj', origin: 'terminal' }), row(2, { cwd: 'proj', bg: 1 }), row(3, { cwd: 'proj', convo: true })] });
	let t = ID(1);
	b.triage = async (text, h, a, cands) => { b.seen = cands.map((r) => r.id); b.seenRows = cands; return { kind: 'task', title: 't', account: 'personal', project: proj, projectName: 'proj', target: t, brief: text, reason: 'r', auto: true, by: 'model' }; };
	await b.add({ text: 'also do it' }); await settle();
	assert.deepEqual(b.seen, [ID(1), ID(2), ID(3)], 'every recent chat is shown (2026-11-19)');
	assert.deepEqual(b.seenRows.filter((r) => b.candOut(r).canTake).map((r) => r.id), [ID(2)], 'only build\'s own non-voice chats can take a thought');
	assert.equal(created.length, 1);
	const { reuseBlock } = await import('../lib/board.mjs');
	const ok = { cwd: proj, account: 'personal', state: 'idle', origin: 'build' }, want = { cwd: proj, account: 'personal', home: '/nowhere' };
	assert.equal(reuseBlock(ok, want), null);
	assert.match(reuseBlock({ ...ok, bg: 1 }, want), /busy/); assert.match(reuseBlock({ ...ok, starting: true }, want), /busy/);
	assert.match(reuseBlock({ ...ok, origin: 'adopted' }, want), /not started in build/); assert.match(reuseBlock({ ...ok, archived: true }, want), /archived/);
	assert.match(reuseBlock({ ...ok, meeting: true }, want), /conversation or meeting/); assert.match(reuseBlock({ ...ok, concierge: true }, want), /concierge/);
});

test('a Go ahead on a retry or a held-back card keeps the risky guard; only the old "Start it anyway?" approves it', async () => {
	const { b, proj, sent } = setup();
	let fail = true;
	b.chat.create = async ({ cwd, account }) => { if (fail) throw new Error('nope'); return { id: ID(9), cwd, account, queued: [], status: () => ({}) }; };
	b.triage = async (text) => ({ kind: 'task', title: 't', account: 'personal', project: proj, projectName: 'proj', target: 'new', brief: text, reason: 'r', auto: true, by: 'model' });
	const c = await b.add({ text: 'buy a raspberry pi' }); await settle();
	assert.equal(b.card(c.id).col, 'need');
	fail = false; await b.act(c.id, 'answer', { answer: 'Go ahead' });
	assert.match(sent.at(-1).text, /says "buy"/);
	await b.load(); b.data.cards.push({ id: 'oldrisky', text: 'buy a pi', title: 't', source: 'thought', col: 'need', kind: 'risky', state: 'proposed', updated: 0, ask: { type: 'ok', q: 'It says "buy", so it never starts by itself. Start it anyway?', opts: ['Go ahead', 'Not now'] }, proposal: { kind: 'risky', target: 'new', project: proj, projectName: 'proj', account: 'personal', brief: 'buy a pi', where: 'x' } });
	await b.act('oldrisky', 'answer', { answer: 'Go ahead' });
	assert.doesNotMatch(sent.at(-1).text, /says "buy"/); assert.match(sent.at(-1).text, /which they have approved/);
});

test('re-pointing a "deploy" thought to a ship project drops the deploy guard', async () => {
	const { b, dir, proj, other } = setup({ rows: [row(1, { cwd: 'other' })] });
	(await import('node:fs')).writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ other: { ship: true } }));
	b.full = () => true;
	b.triage = async (text) => ({ kind: 'task', title: 't', account: 'personal', project: proj, projectName: 'proj', target: 'new', brief: text, reason: 'r', auto: true, by: 'model', ship: false });
	const c = await b.add({ text: 'fix it and deploy it' }); await settle();
	assert.equal(b.card(c.id).proposal.g.held, 'deploy');
	await b.act(c.id, 'target', { target: ID(1) });
	assert.equal(b.card(c.id).proposal.g.held, null); assert.equal(b.card(c.id).proposal.guard, null);
});

test('Home never needs permission: an auto:false Home task starts with no ask-first note; another auto:false project gets one', async () => {
	const { b, dir, home, proj, sent } = setup();
	(await import('node:fs')).writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ Home: { auto: false }, proj: { auto: false } }));
	let to = null;
	b.triage = async (text) => { const pr = b.catalog().find((p) => p.path === (to || home)); return { kind: 'task', title: 't', account: 'personal', project: to, projectName: to ? 'proj' : 'Home', auto: pr.auto, target: 'new', brief: text, reason: 'r', by: 'model' }; };
	const c = await b.add({ text: 'tidy my downloads folder' }); await settle();
	assert.equal(b.card(c.id).col, 'doing'); assert.doesNotMatch(sent[0].text, /need their OK/);
	to = proj;
	const d = await b.add({ text: 'tidy the proj readme' }); await settle();
	assert.equal(b.card(d.id).col, 'doing'); assert.match(sent[1].text, /Tasks in proj need their OK before anything changes/);
});

test('summaries of the 25 most recent chats are kept warm, survive a restart, and reach the dispatcher (2026-11-19)', async () => {
	const old = Date.now() - 10 * 60_000;
	const rows = Array.from({ length: 28 }, (_, i) => row(i + 1, { cwd: 'proj', last: old - i * 1000, origin: i === 0 ? 'terminal' : 'build' }));
	rows[1].state = 'running'; rows[2].last = Date.now() - 5000; // mid-turn, and just spoke: next round
	const { b, dir } = setup({ rows });
	const asked = [];
	b.chat.summarize = async (v) => { asked.push(v.id); if (v.id === ID(4)) throw new Error('There is nothing in this chat to summarize yet.'); return { summary: `about ${v.id.slice(0, 8)}`, upTo: 'x' }; };
	await b.load();
	assert.ok((await b.warmSums()) >= 20);
	assert.equal(asked.length, 23, '25 newest, less the running one and the one that just spoke'); assert.ok(!asked.includes(ID(2)) && !asked.includes(ID(3)) && !asked.includes(ID(26)));
	assert.ok(asked.includes(ID(1)), 'a terminal chat is summarised too');
	assert.equal(b.chat.lastSummary.get(ID(5)).text, 'about 00000005');
	// nothing moved: nothing asked again, a failed one included
	asked.length = 0; await b.warmSums(); assert.deepEqual(asked, []);
	// a chat that moved is summarised again
	rows[4].last = old + 5000; await b.warmSums(); assert.deepEqual(asked, [ID(5)]);
	// a restart reads them back, asks nothing
	const b2 = new (await import('../lib/board.mjs')).Board({ chat: { ...b.chat, lastSummary: undefined, summarize: async (v) => { asked.push('again ' + v.id); return { summary: 'x' }; } }, dataDir: dir, projects: () => [] });
	await b2.load(); asked.length = 0; await b2.warmSums(); assert.deepEqual(asked, []);
	assert.equal(b2.chat.lastSummary.get(ID(6)).text, 'about 00000006');
	// what the dispatcher is shown: summary, last line, canTake
	const c = b.candOut({ ...rows[5] }); assert.equal(c.summary, 'about 00000006'); assert.equal(c.lastReply, 'last line 6'); assert.equal(c.canTake, true);
	assert.equal(b.candOut({ ...rows[0] }).canTake, false, 'a terminal chat is context only');
	rows[5].last = Date.now(); assert.match(b.candOut({ ...rows[5] }).summary, /written before its latest messages/);
	assert.equal((await b.candidates()).length, 25);
});
test('the dispatcher prompt shows summaries and only takes a canTake chat', async () => {
	const src = (await import('node:fs')).readFileSync(new URL('../lib/board.mjs', import.meta.url), 'utf8');
	assert.match(src, /s\.id === j\.target && s\.canTake/); assert.match(src, /"canTake": true when the thought is on THAT chat's topic/);
});
test('summaries: a failure is tried again later and the old text reads as out of date; chats build does not run wait SUM_GAP (review)', async () => {
	const old = Date.now() - 10 * 60_000;
	const rows = [row(1, { cwd: 'proj', last: old }), row(2, { cwd: 'proj', last: old, origin: 'terminal' })];
	const { b } = setup({ rows });
	let fail = false; const asked = [];
	b.chat.summarize = async (v) => { asked.push(v.id); if (fail) throw new Error('timed out'); return { summary: 'first' }; };
	await b.load(); await b.warmSums(); assert.equal(asked.length, 2);
	rows[0].last = rows[1].last = old + 1000; fail = true; asked.length = 0;
	await b.warmSums(); assert.deepEqual(asked, [ID(1)], 'the terminal chat waits SUM_GAP');
	assert.match(b.candOut({ ...rows[0] }).summary, /written before its latest messages/);
	asked.length = 0; await b.warmSums(); assert.deepEqual(asked, [], 'not retried at once');
	b.sums[ID(1)].at -= 11 * 60_000; fail = false; await b.warmSums(); assert.deepEqual(asked, [ID(1)], 'retried after SUM_RETRY');
	assert.equal(b.candOut({ ...rows[0] }).summary, 'first');
});
test('summaries: the day cap counts real calls only (second review)', async () => {
	const rows = [row(1, { cwd: 'proj', last: Date.now() - 2000 }), row(2, { cwd: 'proj', state: 'running', last: Date.now() - 600_000 })];
	const { b } = setup({ rows }); b.chat.summarize = async () => ({ summary: 's' });
	await b.load(); for (let i = 0; i < 400; i++) await b.warmSums();
	assert.equal(b.sumDay?.n || 0, 0, 'skipped chats are not counted');
	rows.push(row(3, { cwd: 'proj', last: Date.now() - 600_000 })); assert.equal(await b.warmSums(), 1);
});
