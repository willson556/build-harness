// The unified router (Ben, 2026-12-11: "let's unify according to the plan, except for #4, concierge may still re-route"):
// the Quick thought box's search feeds the board's router (lib/board-route.mjs), its guess is the router's first stage, the router may
// hand a thought to the Concierge, and a Quick thought carries the box's guess to the Concierge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.ACCOUNTS = 'personal:,work:/tmp/none'; process.env.BOARD_NOTIFY = '0'; delete process.env.BOARD_TRIAGE;
const { Board } = await import('../lib/board.mjs');
const { searchFor, mergeFound, guessPrior, guessText, CAND_SEARCH } = await import('../lib/board-route.mjs');
const { makeFind, fuseChats, guessTarget } = await import('../lib/find.mjs');
const { postThought, THOUGHT_LEAD } = await import('../lib/concierge.mjs');
const { qtWrap } = await import('../public/js/injected.js');

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const settle = () => new Promise((r) => setTimeout(r, 30));

function setup(n = 30) {
	const dir = mkdtempSync(path.join(tmpdir(), 'board-route-'));
	const home = path.join(dir, 'home'), proj = path.join(dir, 'proj');
	for (const d of [home, proj]) mkdirSync(d);
	// n chats, newest first: chat 1 is the newest, chat n the oldest (outside the router's 25 most recent)
	const rows = Array.from({ length: n }, (_, i) => ({ id: ID(i + 1), title: `chat ${i + 1}`, project: 'proj', cwd: proj, account: 'personal', state: 'asleep', origin: 'build', last: Date.now() - (i + 1) * 60_000 }));
	const sent = [], created = [];
	const chat = {
		views: new Map(), working: () => 0, usage: async () => null,
		list: async () => rows,
		store: { session: () => ({ origin: 'build' }), upsertSession: () => {} },
		view: async (id) => { const r = rows.find((x) => x.id === id); return r ? { id, cwd: r.cwd, account: r.account, queued: [], live: null, status: () => ({ title: r.title }) } : null; },
		message: async (v, m) => { sent.push({ id: v.id, ...m }); },
		create: async ({ cwd, account }) => { const v = { id: ID(999), cwd, account, queued: [], status: () => ({ title: 'new' }) }; created.push(v); return v; }
	};
	const b = new Board({ chat, dataDir: dir, projects: () => [{ name: 'Home', path: home }, { name: 'proj', path: proj }] });
	return { b, rows, proj, sent, created };
}

test('mergeFound: the search adds on-topic chats outside the recent ones, guess first, capped, never the concierge or a job run', () => {
	const recent = [{ id: 'a' }, { id: 'b' }];
	const rows = ['a', 'old', 'x1', 'x2', 'conc', 'job', ...Array.from({ length: 12 }, (_, i) => `y${i}`)].map((id) => ({ id, title: id, ...(id === 'old' ? { archivedRow: true } : {}) }));
	const chats = ['x1', 'a', 'conc', 'job', 'x2', ...Array.from({ length: 12 }, (_, i) => `y${i}`)].map((id) => ({ id, concierge: id === 'conc', job: id === 'job' ? 'nightly' : null }));
	chats[0].snip = { text: 'the  UPS\nruntime', at: 4, len: 3 };
	const out = mergeFound(recent, { chats, rows, guess: { kind: 'continue', chat: { id: 'old', title: 'old' } } });
	assert.deepEqual(out.slice(0, 2), recent);
	assert.equal(out[2].id, 'old', 'the guessed chat comes first'); assert.ok(out[2].found && out[2].archived);
	assert.deepEqual(out.slice(3, 5).map((r) => r.id), ['x1', 'x2']); assert.equal(out[3].matched, 'the UPS runtime', 'the search snippet rides along'); assert.ok(!out[4].matched);
	assert.ok(!out.some((r) => r.id === 'conc' || r.id === 'job'));
	assert.equal(out.length - recent.length, CAND_SEARCH, 'at most CAND_SEARCH more');
	assert.equal(mergeFound(recent, null), recent); assert.equal(mergeFound(recent, { error: 'x' }), recent);
});

test('searchFor: no finder, empty text, an error or a slow search all give null (the router falls back to recent chats)', async () => {
	assert.equal(await searchFor(null, 'x'), null);
	assert.equal(await searchFor(async () => ({ chats: [] }), '   '), null);
	assert.equal(await searchFor(async () => { throw new Error('index down'); }, 'fix it'), null);
	assert.equal(await searchFor(async () => ({ error: 'still loading' }), 'fix it'), null);
	assert.equal(await searchFor(() => new Promise((r) => setTimeout(() => r({ chats: [] }), 200)), 'fix it', null, 20), null);
	const seen = []; const r = await searchFor(async (q, a) => { seen.push([q, a]); return { chats: [], guess: null }; }, '  the  ups\nthing ', 'work');
	assert.deepEqual(r, { chats: [], guess: null }); assert.deepEqual(seen, [['the ups thing', 'work']]);
});

test('guessPrior and guessText: what the router and the Concierge are told', () => {
	assert.equal(guessPrior(null), null); assert.equal(guessText(null), '');
	const go = { kind: 'continue', chat: { id: ID(7), title: 'UPS sizing' } };
	assert.deepEqual(guessPrior(go), { kind: 'continue', chat: ID(7), title: 'UPS sizing' });
	assert.equal(guessText(go), `(The box guessed: continue in “UPS sizing” ${ID(7)})`);
	const nw = { kind: 'new', project: 'proj', blocked: { id: ID(8), title: 'Busy one', why: 'it is busy with other work' } };
	assert.deepEqual(guessPrior(nw), { kind: 'new', project: 'proj', ruledOut: { chat: ID(8), title: 'Busy one', why: 'it is busy with other work' } });
	assert.equal(guessText(nw), `(The box guessed: a new chat in proj; “Busy one” ${ID(8)} was ruled out: it is busy with other work)`);
	assert.equal(guessText({ kind: 'new', project: null }), '(The box guessed: a new chat in Home)');
});

test('the router sees an on-topic chat older than the 25 most recent, and gets the box\'s guess as its prior', async () => {
	const { b, rows, sent } = setup(30);
	const old = rows[29]; // chat 30: not among the 25 most recent
	b.finder = async () => ({ chats: [{ id: old.id }], rows, guess: { kind: 'continue', chat: { id: old.id, title: old.title } } });
	let seen = null;
	b.triage = async (text, hint, asked, cands, opts) => { seen = { cands, opts }; return { title: 't', account: 'personal', project: rows[0].cwd, projectName: 'proj', target: old.id, relevance: 'high', brief: text, reason: 'same topic', auto: true, by: 'model' }; };
	const c = await b.add({ text: 'also handle the battery runtime' }); await settle();
	assert.ok(seen.cands.some((r) => r.id === old.id && r.found), 'the old chat is a candidate, marked found');
	assert.equal(seen.cands.filter((r) => !r.found).length, 25, 'the recent 25 are still there');
	assert.deepEqual(seen.opts.guess, { kind: 'continue', chat: { id: old.id, title: old.title } });
	assert.equal(seen.opts.concierge, false, 'no Concierge outcome without one wired');
	const k = b.card(c.id); assert.equal(k.session, old.id, 'it went to the old chat'); assert.equal(sent.at(-1).id, old.id);
});

test('a failing search leaves the router on the recent chats alone', async () => {
	const { b } = setup(30);
	b.finder = async () => { throw new Error('index down'); };
	let cands = null; b.triage = async (text, h, a, cs) => { cands = cs; return { title: 't', account: 'personal', project: null, projectName: 'Home', target: 'new', brief: text, reason: 'r', auto: true, by: 'model' }; };
	await b.add({ text: 'something new' }); await settle();
	assert.equal(cands.length, 25); assert.ok(!cands.some((r) => r.found));
});

test('the router\'s "concierge" outcome: his own thought goes to the Concierge with the reason, the card is done; a chat\'s send never does', async () => {
	const { b, created } = setup(3);
	const handed = []; b.toConcierge = async (o) => { handed.push(o); return { session: ID(500) }; };
	let opts = null; b.triage = async (text, h, a, cs, o) => { opts = o; return { title: 'status', account: 'personal', project: null, projectName: 'Home', target: o.concierge ? 'concierge' : 'new', brief: text, reason: 'a status question', auto: true, by: 'model' }; };
	const c = await b.add({ text: 'how is the search work going?' }); await settle();
	assert.equal(opts.concierge, true);
	assert.equal(handed.length, 1); assert.equal(handed[0].text, 'how is the search work going?'); assert.match(handed[0].note, /router sent this to you rather than to a chat: a status question/);
	const k = b.card(c.id); assert.equal(k.col, 'done'); assert.equal(k.state, 'concierge'); assert.equal(k.conciergeChat, ID(500)); assert.ok(!k.session, 'the card never follows the Concierge chat'); assert.equal(created.length, 0);
	assert.equal(handed[0].via, 'sent through the task board');
	assert.equal(b.result(k).outcome, 'concierge'); assert.equal(b.result(k).chat, ID(500));
	// a send from another chat (from = its id) or from the Concierge itself: the outcome is not offered
	await b.add({ text: 'how is it going?', from: ID(1) }); await settle();
	assert.equal(opts.concierge, false); assert.equal(handed.length, 1);
	await b.add({ text: 'a digest item about status', source: 'digest' }); await settle(); // not a thought of his: never sorted to the Concierge
	assert.equal(handed.length, 1);
});

test('a failed hand-off to the Concierge falls back to a new chat', async () => {
	const { b, created } = setup(3);
	b.toConcierge = async () => { throw new Error('concierge down'); };
	b.triage = async (text, h, a, cs, o) => ({ title: 't', account: 'personal', project: null, projectName: 'Home', target: o.rules ? 'new' : 'concierge', brief: text, reason: 'r', auto: true, by: o.rules ? 'rules' : 'model' });
	const c = await b.add({ text: 'what is the weather' }); await settle();
	assert.equal(b.card(c.id).session, ID(999)); assert.equal(created.length, 1);
});

test('makeFind: the guess /api/find shows is guessTarget over the fused chats (one function for the box and the router)', async () => {
	const rows = [{ id: ID(1), title: 'UPS sizing for the rack', project: 'proj', cwd: '/p', account: 'personal', origin: 'build', last: 1 }, { id: ID(2), title: 'other', project: 'proj', cwd: '/p', account: 'personal', origin: 'build', last: 2 }];
	const words = [{ id: ID(1), why: 1 }], meaning = [{ id: ID(1), score: 0.8 }];
	const find = makeFind({ chat: { searchRows: async () => rows }, search: { query: async () => ({ hits: words }) }, semantic: { query: async () => ({ hits: meaning }) }, searchRow: (r) => r, semRow: (r) => r, tokens: (q) => q.toLowerCase().split(/\W+/).filter(Boolean) });
	const r = await find('ups sizing rack', null);
	const chats = fuseChats({ rows, words, meaning, limit: 12 });
	assert.deepEqual(r.guess, guessTarget({ chats, rows, words: 3, account: null }));
	assert.equal(r.guess.kind, 'continue'); assert.equal(r.guess.chat.id, ID(1)); assert.equal(r.rows, rows);
	assert.deepEqual((await find('   ', null)).chats, []);
	// the router's time box on the meaning half: a slow model keeps the word hits (the box itself waits)
	const slowFind = makeFind({ chat: { searchRows: async () => rows }, search: { query: async () => ({ hits: words }) }, semantic: { query: () => new Promise((res) => setTimeout(() => res({ hits: meaning }), 300)) }, searchRow: (r) => r, semRow: (r) => r, tokens: (q) => q.split(' ') });
	const t0 = Date.now(), quick = await slowFind('ups sizing', null, { semMs: 20 });
	assert.ok(Date.now() - t0 < 250); assert.equal(quick.meaning, false); assert.equal(quick.chats[0].id, ID(1));
	assert.equal((await slowFind('ups sizing', null)).meaning, true);
});

test('a Quick thought carries the box\'s guess to the Concierge', async () => {
	const sm = {}, sv = new Map(), got = [];
	const chat = { listCache: null, pingFeed() {}, store: { data: { sessions: sm }, upsertSession(id, m) { Object.assign(sm[id] ||= {}, m); } },
		create: async ({ cwd }) => { const v = { id: ID(77), cwd }; sv.set(v.id, v); sm[v.id] = { createdAt: Date.now() }; return v; },
		view: async (id) => sv.get(id) || null, message: async (v, m) => { got.push(m); return {}; } };
	const board = { finder: async (q) => ({ chats: [], guess: q.includes('ups') ? { kind: 'continue', chat: { id: ID(7), title: 'UPS sizing' } } : null }) };
	await postThought({ chat, board, cwd: '/s', useConcierge: true }, { text: 'add the ups battery runtime' });
	const said = (m) => qtWrap(m.qt, m.text); // what the Concierge reads (the wrapper rides as `qt` since 2026-12-13, public/js/injected.js)
	assert.equal(got[0].text, 'add the ups battery runtime'); assert.equal(got[0].qt.guess.chat.id, ID(7));
	assert.ok(said(got[0]).startsWith(THOUGHT_LEAD)); assert.ok(said(got[0]).endsWith(`add the ups battery runtime\n(The box guessed: continue in “UPS sizing” ${ID(7)})`), said(got[0]));
	await postThought({ chat, board, cwd: '/s', useConcierge: true }, { text: 'something else' });
	assert.ok(said(got[1]).endsWith('\nsomething else') && !got[1].qt.note, 'no guess: no line');
});
