// Model and effort for dispatched chats (2026-11-18, task board: "the concierge and dispatch should be able to select the model"):
// his words, the dispatcher's pick, an explicit pick from the concierge / a POST, and what the new chat is created with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.ACCOUNTS = 'personal:,work:/tmp/none'; process.env.BOARD_NOTIFY = '0';
const { Board, modelWords, pickModel, pickEffort } = await import('../lib/board.mjs');

const ROWS = [
	{ value: 'default', name: 'Default (recommended)', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
	{ value: 'opus', name: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
	{ value: 'sonnet', name: 'Sonnet 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
	{ value: 'haiku', name: 'Haiku 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
	{ value: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5' },
	{ value: 'claude-opus-4-6', name: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'] },
];
function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'board-model-'));
	const home = path.join(dir, 'home'), proj = path.join(dir, 'proj');
	for (const d of [home, proj]) mkdirSync(d);
	const meta = {}, sent = [];
	let n = 0;
	const chat = {
		views: new Map(), working: () => 0, models: ROWS, list: async () => [],
		store: { session: (id) => meta[id], upsertSession: (id, m) => { meta[id] = { ...meta[id], ...m }; } },
		view: async () => null,
		message: async (v, m) => { sent.push({ id: v.id, model: meta[v.id]?.model, effort: meta[v.id]?.effort, ...m }); },
		create: async ({ cwd, account }) => { const id = `s${++n}`; meta[id] = { cwd, account, model: 'acct-default' }; return { id, cwd, account, queued: [] }; },
	};
	const b = new Board({ chat, dataDir: dir, projects: () => [{ name: 'Home', path: home }, { name: 'proj', path: proj }] });
	let pick = {};
	b.triage = async (text) => ({ kind: 'task', title: 't', account: 'personal', project: proj, projectName: 'proj', target: 'new', brief: text, reason: 'r', auto: true, by: 'model', model: null, effort: null, ...pick });
	return { b, meta, sent, setPick: (p) => { pick = p; } };
}
const settle = () => new Promise((r) => setTimeout(r, 30));

test('modelWords takes only a trailing order, never a thought that is about a model', () => {
	assert.deepEqual(modelWords('fix the login bug, use opus'), { model: 'opus', effort: null });
	assert.deepEqual(modelWords('look into the cache. Use haiku at high effort.'), { model: 'haiku', effort: 'high' });
	assert.deepEqual(modelWords('tidy the readme. Run it on Sonnet, max effort'), { model: 'sonnet', effort: 'max' });
	assert.deepEqual(modelWords('refactor the parser, extra high effort please'), { model: null, effort: 'xhigh' });
	assert.deepEqual(modelWords('fix it, on opus'), { model: 'opus', effort: null });
	for (const t of ['make the dispatcher use haiku instead of sonnet', 'we should switch to haiku for triage', 'why does the chat crash on haiku?',
		'the voice fallback should run on sonnet', 'the default model opus is slow on the board', 'switch to opus in the model sheet should keep effort',
		'use the opus model picker', 'the opus row in the model picker is misaligned', 'move the model selector in line with the text box',
		'make the haiku poem generator nicer', 'this is a low effort fix to the README', 'it should default to opus', 'Change the voice fallback:\n- drop the regex\n- use haiku', 'the board model: use haiku', 'Bug — on haiku'])
		assert.deepEqual(modelWords(t), { model: null, effort: null }, t);
});

test('pickModel / pickEffort accept only what the picker lists', () => {
	assert.equal(pickModel('Opus', ROWS), 'opus');
	assert.equal(pickModel('claude-opus-4-6', ROWS), 'claude-opus-4-6');
	assert.equal(pickModel('default', ROWS), null);
	assert.equal(pickModel('gpt-5', ROWS), null);
	assert.equal(pickModel('haiku', []), 'haiku', 'no list yet: the aliases');
	assert.equal(pickEffort('high', 'opus', ROWS), 'high');
	assert.equal(pickEffort('xhigh', 'claude-opus-4-6', ROWS), null, 'a level that model lacks');
	assert.equal(pickEffort('low', 'claude-haiku-4-5-20251001', ROWS), null, 'a model with no levels');
	assert.equal(pickEffort('high', null, ROWS), 'high');
	assert.equal(pickEffort('turbo', null, ROWS), null);
});

test('no pick: the new chat keeps its account default, as before', async () => {
	const { b, meta, sent } = setup();
	const c = await b.add({ text: 'fix the flaky test in proj' }); await settle();
	const k = b.card(c.id);
	assert.equal(k.proposal.model, null); assert.equal(meta[k.session].model, 'acct-default'); assert.equal(meta[k.session].effort, undefined);
	assert.doesNotMatch(k.proposal.where, /Opus|Haiku|effort/);
	assert.equal(sent.length, 1);
});

test('the dispatcher picks the model; the new chat is created with it before its first message', async () => {
	const { b, meta, sent, setPick } = setup();
	setPick({ model: 'opus', effort: 'high' });
	const c = await b.add({ text: 'a hard refactor in proj' }); await settle();
	const k = b.card(c.id);
	assert.equal(meta[k.session].model, 'opus'); assert.equal(meta[k.session].effort, 'high');
	assert.equal(sent[0].model, 'opus', 'set before the message that starts the process');
	assert.match(k.proposal.where, /New chat in proj · personal · Opus 5\.5, high effort/);
});

test('his own words win over the dispatcher; an explicit pick (concierge / POST) wins over both', async () => {
	const { b, meta, setPick } = setup();
	setPick({ model: 'opus' });
	let c = await b.add({ text: 'tidy the readme in proj, use haiku' }); await settle();
	assert.equal(meta[b.card(c.id).session].model, 'haiku');
	c = await b.add({ text: 'tidy the readme in proj, use haiku', model: 'sonnet', effort: 'low' }); await settle();
	assert.equal(meta[b.card(c.id).session].model, 'sonnet'); assert.equal(meta[b.card(c.id).session].effort, 'low');
	c = await b.add({ text: 'make the dispatcher use haiku instead of sonnet' }); await settle();
	assert.equal(meta[b.card(c.id).session].model, 'opus', 'a thought about models leaves the dispatcher\'s pick');
	c = await b.add({ text: 'tidy the readme in proj', model: 'default' }); await settle();
	assert.equal(meta[b.card(c.id).session].model, 'acct-default', '"default" pins no pick, over the dispatcher\'s opus');
});

test('an unknown model or effort is refused with the list, and nothing is added', async () => {
	const { b } = setup();
	await b.load(); const before = b.data.cards.length;
	await assert.rejects(b.add({ text: 'x in proj', model: 'gpt-5' }), (e) => e.status === 400 && /unknown model.*opus/.test(e.message));
	await assert.rejects(b.add({ text: 'x in proj', model: 'claude-opus-4-6', effort: 'xhigh' }), (e) => e.status === 400 && /effort/.test(e.message));
	assert.equal(b.data.cards.length, before);
});

test('submit (the concierge door) passes model and effort through and reports them', async () => {
	const { b, meta } = setup();
	const r = await b.submit({ text: 'look into the cache in proj', model: 'haiku', effort: 'medium' });
	assert.equal(r.outcome, 'started'); assert.equal(r.model, 'haiku'); assert.equal(r.effort, 'medium');
	assert.equal(meta[r.chat].model, 'haiku');
});

test('the dispatcher prompt lists the models and asks for model and effort', async () => {
	const src = (await import('node:fs')).readFileSync(new URL('../lib/board.mjs', import.meta.url), 'utf8');
	assert.match(src, /- "model": the "value"/); assert.match(src, /size it to the work/); assert.doesNotMatch(src, /Never pick a weaker model/); assert.match(src, /- "effort": one of low/); assert.match(src, /size it to the work, like the model/); assert.match(src, /\\nModels: /);
	const { TOOLS } = await import('../tools/build-mcp.mjs'); const d = TOOLS.find((t) => t.name === 'send').input;
	assert.equal(d.model.type, 'string'); assert.equal(d.effort.type, 'string');
});

test('an explicit model never goes into an open chat; the dispatcher\'s own pick there is not reported as the model', async () => {
	const { b, meta, sent, setPick } = setup();
	const id = 'old1', proj = b.projects().find((x) => x.name === 'proj').path;
	meta[id] = { origin: 'build', model: 'sonnet' };
	b.chat.list = async () => [{ id, title: 'old', project: 'proj', account: 'personal', state: 'asleep', origin: 'build', last: Date.now(), cwd: proj }];
	b.chat.view = async (x) => (x === id ? { id, cwd: proj, account: 'personal', queued: [] } : null);
	setPick({ target: id, relevance: 'high', model: 'opus' });
	let r = await b.submit({ text: 'also make it blue', model: 'haiku' });
	assert.equal(r.newChat, true); assert.equal(meta[r.chat].model, 'haiku'); assert.match(b.card(r.card).proposal.reason, /runs on the model asked for/);
	r = await b.submit({ text: 'also make it blue' });
	assert.equal(r.chat, id); assert.equal(r.newChat, false); assert.equal(r.model, null); assert.equal(meta[id].model, 'sonnet', 'its own model is kept');
	assert.match(b.card(r.card).proposal.where, /keeps its own model/);
});

test('effort is checked against the model the chat really runs on (the profile default when nothing is picked)', async () => {
	const { b, meta, setPick } = setup();
	b.chat.modelFor = () => 'claude-haiku-4-5-20251001';
	setPick({ effort: 'high' });
	const c = await b.add({ text: 'tidy the readme in proj' }); await settle();
	assert.equal(b.card(c.id).proposal.effort, null); assert.equal(meta[b.card(c.id).session].effort, undefined);
});

test('his own trailing order also gets a new chat; an explicit "default" does not block reusing one', async () => {
	const { b, meta, setPick } = setup();
	const id = 'old2', proj = b.projects().find((x) => x.name === 'proj').path;
	meta[id] = { origin: 'build', model: 'sonnet' };
	b.chat.list = async () => [{ id, title: 'old', project: 'proj', account: 'personal', state: 'asleep', origin: 'build', last: Date.now(), cwd: proj }];
	b.chat.view = async (x) => (x === id ? { id, cwd: proj, account: 'personal', queued: [] } : null);
	setPick({ target: id, relevance: 'high' });
	let r = await b.submit({ text: 'also make it blue, use opus' });
	assert.equal(r.newChat, true); assert.equal(meta[r.chat].model, 'opus');
	r = await b.submit({ text: 'also make it green', model: 'default' });
	assert.equal(r.chat, id); assert.equal(r.newChat, false);
});

test('a level his words name that the model lacks falls back to the dispatcher\'s valid one', async () => {
	const { b, setPick } = setup();
	setPick({ model: 'claude-opus-4-6', effort: 'high' });
	const c = await b.add({ text: 'refactor the parser in proj, xhigh effort' }); await settle();
	assert.equal(b.card(c.id).proposal.effort, 'high');
});
