// Weekly recap (lib/recap.mjs): validation, storage and replace, list order, "waiting on you" from fixture board/asks/jobs, the push argv,
// and that no real push goes out (the notifier is a stand-in; the router's own gate is RECAP_NOTIFY=0 in the instance scripts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Recaps, clean, validWeek, waitingNow, waitingLine } from '../lib/recap.mjs';
import { parseNtfy, pagePath } from '../lib/notify.mjs';

const prof = (o = {}) => ({ name: 'personal', chats: '- did a thing', learned: '- learned a thing', counts: { sessions: 3, skills: 1 }, ...o });
const body = (o = {}) => ({ week: '2026-12-01', headline: 'A quiet week', profiles: [prof()], ...o });
const fixture = () => ({
	cards: async () => [{ id: 'c1', col: 'need', title: 'Pick a colour', session: 's-need' }, { id: 'c2', col: 'review', text: 'Review me' }, { id: 'c3', col: 'doing', title: 'x' }, { id: 'c4', col: 'done', title: 'y' }],
	asks: async () => [{ sid: 's-need', title: 'dup of card' }, { sid: 's-ask', title: 'Which one?' }],
	jobs: async () => [{ name: 'good', status: 'ok' }, { name: 'bad', status: 'failed' }, { name: 'p', status: 'paused' }],
});
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'recap-test-'));

test('week must be a real date', () => {
	for (const w of ['2026-12-01', '2024-02-29']) assert.ok(validWeek(w), w);
	for (const w of ['2026-02-30', '2026-13-01', '26-12-01', '', null, 5, '2026-12-01x', '../etc']) assert.ok(!validWeek(w), String(w));
});

test('validation: bad input is a 400 and nothing is written', async () => {
	const dir = await tmp();
	const r = new Recaps({ dir: path.join(dir, 'r'), waiting: async () => ({}), send: null });
	const bads = [null, [], 'x', body({ week: '2026-02-30' }), body({ headline: 5 }), body({ headline: '' }), body({ headline: 'x'.repeat(201) }), body({ profiles: 'x' }),
		body({ profiles: Array.from({ length: 7 }, () => prof()) }), body({ profiles: [prof({ chats: 'x'.repeat(20 * 1024 + 1) })] }), body({ profiles: [prof({ learned: 5 })] }),
		body({ profiles: [prof({ counts: { sessions: 'many' } })] }), body({ profiles: [prof({ name: '../x' })] }), body({ push: 'yes' }), body({ profiles: [null] })];
	for (const b of bads) await assert.rejects(r.post(b), (e) => e.status === 400, JSON.stringify(b)?.slice(0, 60));
	await assert.rejects(fs.stat(path.join(dir, 'r')));
	assert.deepEqual(clean(body({ profiles: [{ name: 'work' }] })).profiles, [{ name: 'work', chats: '', learned: '', counts: { sessions: 0, projects: 0, notesChanged: 0, corrections: 0, skills: 0, auditReverts: 0 } }]);
	assert.equal(clean(body()).push, true); assert.equal(clean(body({ push: false })).push, false);
	await fs.rm(dir, { recursive: true });
});

test('stores, replaces the same week, lists newest first, 404-style null for none', async () => {
	const dir = await tmp(); let t = 1000;
	const r = new Recaps({ dir, waiting: waitingFn(), send: null, now: () => ++t });
	function waitingFn() { return () => waitingNow(fixture()); }
	assert.deepEqual(await r.list(), []); assert.equal(await r.get('2026-12-01'), null); assert.equal(await r.get('../x'), null);
	await r.post(body({ week: '2026-11-17', headline: 'old' })); await r.post(body({ week: '2026-12-01', headline: 'first' })); await r.post(body({ week: '2026-11-24', headline: 'mid' }));
	const out = await r.post(body({ week: '2026-12-01', headline: 'second', push: false }));
	assert.equal(out.ok, true); assert.equal(out.week, '2026-12-01'); assert.equal(out.pushed, false);
	assert.deepEqual((await r.list()).map((x) => [x.week, x.headline]), [['2026-12-01', 'second'], ['2026-11-24', 'mid'], ['2026-11-17', 'old']]);
	const rec = await r.get('2026-12-01');
	assert.deepEqual(Object.keys(rec).sort(), ['at', 'headline', 'profiles', 'waiting', 'week']);
	assert.equal(rec.profiles[0].counts.sessions, 3);
	assert.deepEqual((await fs.readdir(dir)).sort(), ['2026-11-17.json', '2026-11-24.json', '2026-12-01.json']); // no temp files left
	await fs.rm(dir, { recursive: true });
});

test('list is capped at 52 weeks', async () => {
	const dir = await tmp(); await fs.mkdir(dir, { recursive: true });
	const r = new Recaps({ dir, waiting: async () => ({}), send: null });
	let d = Date.UTC(2025, 0, 6);
	for (let i = 0; i < 55; i++, d += 7 * 864e5) await fs.writeFile(path.join(dir, new Date(d).toISOString().slice(0, 10) + '.json'), JSON.stringify({ week: new Date(d).toISOString().slice(0, 10), headline: 'h', at: 1 }));
	const l = await r.list(); assert.equal(l.length, 52); assert.ok(l[0].week > l[51].week);
	await fs.rm(dir, { recursive: true });
});

test('waiting is computed from board, asks and jobs', async () => {
	const w = await waitingNow(fixture());
	assert.deepEqual(w.need, [{ id: 'c1', title: 'Pick a colour' }]);
	assert.deepEqual(w.review, [{ id: 'c2', title: 'Review me' }]);
	assert.deepEqual(w.questions, [{ sid: 's-ask', title: 'Which one?' }]); // the chat a Needs-you card already covers is not counted twice
	assert.deepEqual(w.jobs, [{ name: 'bad' }]);
	assert.equal(waitingLine(w), 'Waiting on you: 2 cards, 1 question, 1 failing job');
	assert.equal(waitingLine({ need: [], review: [], questions: [], jobs: [] }), 'Nothing waiting on you');
	assert.equal(waitingLine({ need: [{}], review: [], questions: [], jobs: [{}, {}] }), 'Waiting on you: 1 card, 2 failing jobs');
});

test('push: one external call, ntfy argv the router understands, click opens the Projects page with the week', async () => {
	const dir = await tmp(), sent = [];
	const r = new Recaps({ dir, waiting: () => waitingNow(fixture()), send: async (argv) => { sent.push(argv); return 1; }, link: (w) => `https://b.example/?recap=${w}#/projects` });
	const out = await r.post(body());
	assert.equal(sent.length, 1); assert.equal(out.pushed, true);
	const m = parseNtfy(sent[0]);
	assert.equal(m.title, 'Weekly recap'); assert.equal(m.body, 'A quiet week\nWaiting on you: 2 cards, 1 question, 1 failing job');
	assert.deepEqual(pagePath(m.click), { url: '/?recap=2026-12-01#/projects', sid: null });
	await r.post(body({ push: false })); assert.equal(sent.length, 1, 'push:false sends nothing');
	const bad = new Recaps({ dir, waiting: async () => ({ need: [], review: [], questions: [], jobs: [] }), send: async () => { throw new Error('boom'); } });
	assert.equal((await bad.post(body())).pushed, false, 'a failing push does not fail the post');
	await fs.rm(dir, { recursive: true });
});

test('push gate: RECAP_NOTIFY=0 turns the router call into nothing (instance scripts set it)', async () => {
	const { Notifier } = await import('../lib/notify.mjs');
	const webpush = [], ntfy = [];
	const n = new Notifier({ store: { session: () => ({}) }, state: () => null, title: () => ({}), webpush: async (m) => { webpush.push(m); return 1; }, ntfy: (a) => { ntfy.push(a); return true; }, feed: null, link: () => '' });
	const old = process.env.RECAP_NOTIFY; process.env.RECAP_NOTIFY = '0';
	try { assert.equal(await n.external(['-t', 'Weekly recap', 'x'], { kind: 'done', why: 'recap', sw: 'RECAP_NOTIFY' }), 0); } finally { if (old === undefined) delete process.env.RECAP_NOTIFY; else process.env.RECAP_NOTIFY = old; }
	assert.deepEqual([webpush, ntfy], [[], []]);
});

test('a failing waiting source still stores the recap, with empty lists marked error', async () => {
	const dir = await tmp();
	const r = new Recaps({ dir, waiting: async () => { throw new Error('board not loaded'); }, send: null });
	const out = await r.post(body());
	assert.equal(out.ok, true); assert.deepEqual(out.waiting, { need: [], review: [], questions: [], jobs: [], error: true });
	assert.equal((await r.get('2026-12-01')).headline, 'A quiet week');
	assert.equal(waitingLine(out.waiting), 'Waiting list unavailable when this was sent');
});
