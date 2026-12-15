// The dispatch result names the chat it started (Ben, 2026-11-29: "make the dispatch tool's result include the started chat's id,
// title, and link, so the dispatch tool call in the message transcript links to the chat it started. Keep the existing result fields").
import { test } from 'node:test';
import { PUBLIC_ORIGIN } from '../lib/site.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.ACCOUNTS = 'personal:,work:/tmp/none'; process.env.BOARD_NOTIFY = '0'; process.env.APP_LINKS = '0';
const { Board } = await import('../lib/board.mjs');

function setup(origin) {
	const dir = mkdtempSync(path.join(tmpdir(), 'board-started-'));
	const home = path.join(dir, 'home'), proj = path.join(dir, 'proj');
	for (const d of [home, proj]) mkdirSync(d);
	const meta = {}; let n = 0;
	const chat = {
		views: new Map(), working: () => 0, models: [], list: async () => [],
		store: { session: (id) => meta[id], upsertSession: (id, m) => { meta[id] = { ...meta[id], ...m }; } },
		view: async () => null, message: async () => {},
		create: async ({ cwd, account }) => { const id = `00000000-0000-4000-8000-00000000000${++n}`; meta[id] = { cwd, account }; return { id, cwd, account, queued: [] }; },
	};
	const b = new Board({ chat, dataDir: dir, origin, projects: () => [{ name: 'Home', path: home }, { name: 'proj', path: proj }] });
	b.triage = async (text) => ({ kind: 'task', title: 'Fix the cache', account: 'personal', project: proj, projectName: 'proj', target: 'new', brief: text, reason: 'r', auto: true, by: 'model', model: null, effort: null });
	return { b, meta };
}

test('a started dispatch reports the chat: id, its title and a web link, beside the old fields', async () => {
	const { b } = setup('https://build.example');
	const r = await b.submit({ text: 'fix the cache in proj' });
	assert.equal(r.outcome, 'started');
	// the old fields are all still there
	for (const k of ['card', 'title', 'project', 'account', 'model', 'effort', 'where', 'chat', 'newChat', 'url']) assert.ok(k in r, k);
	assert.equal(r.newChat, true); assert.equal(r.url, `https://build.example/#/s/${r.chat}`);
	assert.deepEqual(r.started, { id: r.chat, title: 'Fix the cache', link: `https://build.example/#/s/${r.chat}` });
});

test('the title is the chat\'s own (renamed, or a chat the work was handed to), not the card\'s', async () => {
	const { b, meta } = setup();
	const r = await b.submit({ text: 'fix the cache in proj' });
	meta[r.chat].title = 'Cache work, renamed';
	const again = b.result(b.data.cards.find((c) => c.id === r.card));
	assert.equal(again.title, 'Fix the cache'); // the card's
	assert.equal(again.started.title, 'Cache work, renamed');
	assert.equal(again.started.link, `${PUBLIC_ORIGIN}/#/s/${r.chat}`); // the default origin
});

test('the link is always the web one, even when chat links in pushes go to the iPhone app', async () => {
	const { b } = setup('https://build.example');
	const r = await b.submit({ text: 'fix the cache in proj' });
	process.env.APP_LINKS = '1';
	const { sawApp } = await import('../lib/applink.mjs'); sawApp('BuildApp/1.0');
	const again = b.result(b.data.cards.find((c) => c.id === r.card));
	try { assert.match(again.url, /^buildapp:\/\//); assert.equal(again.started.link, `https://build.example/#/s/${r.chat}`); }
	finally { process.env.APP_LINKS = '0'; (await import('../lib/applink.mjs'))._reset(); }
});

test('no started block when nothing started (waiting for a slot)', async () => {
	const { b } = setup();
	b.full = () => true;
	const r = await b.submit({ text: 'fix the cache in proj' });
	assert.notEqual(r.outcome, 'started'); assert.equal(r.started, undefined);
});
