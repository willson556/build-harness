// The board's dispatch note follows the projects file's `ship` field: `node --test app/test/board-ship.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
process.env.BOARD_NOTIFY = '0'; // never push to his phone from a test
const { Board, dispatchNote } = await import('../lib/board.mjs');

const D = mkdtempSync(path.join(os.tmpdir(), 'board-ship-'));
test.after(async () => { await new Promise((r) => setTimeout(r, 300)); await board.writing; rmSync(D, { recursive: true, force: true }); });
writeFileSync(path.join(D, 'projects.json'), JSON.stringify({ shipme: { ship: true }, steps: { ship: 'Deploy with deploy/deploy.sh --delayed.' }, plain: { about: 'x' }, held: { merge: false } }));
const sent = [];
const chat = { views: new Map(), working: () => 0, store: { upsertSession() {}, session: () => ({}) }, view: async () => null, create: async ({ cwd }) => ({ id: 's' + sent.length, cwd }), message: async (v, { text }) => sent.push({ cwd: v.cwd, text }) };
const projects = () => ['Home', 'shipme', 'steps', 'plain', 'held'].map((name) => ({ name, path: '/w/' + name }));
const board = new Board({ chat, dataDir: D, projects });
await board.load();
const go = async (project) => { const c = { id: 'c' + Math.random(), title: 't', col: 'inbox', proposal: { project: '/w/' + project, target: 'new', account: 'personal', brief: 'do it' } }; board.data.cards.push(c); await board.dispatch(c); return sent.at(-1).text; };

test('ship: true gets the merge-and-deploy note', async () => { const t = await go('shipme'); assert.match(t, /merge it into the main branch and deploy it yourself/); assert.doesNotMatch(t, /Project steps/); });
test('a ship string adds the project steps', async () => { assert.match(await go('steps'), /Project steps: Deploy with deploy\/deploy\.sh --delayed\./); });
test('no ship: merge yourself, never deploy; last line asked for', async () => { const t = await go('plain'); assert.match(t, /merge your branch into the repository's main branch yourself/); assert.match(t, /Do not push, deploy/); assert.doesNotMatch(t, /deploy it yourself/); assert.match(t, /"Merged: <branch> into <main branch>"/); });
test('merge: false keeps the wait-for-review note', async () => { const t = await go('held'); assert.match(t, /do not merge: stop when the work is ready for their review/); });
test('ship tasks are asked for the last line too', async () => { assert.match(await go('shipme'), /"Not merged: <reason>"/); });
test('one note covers a question too (no types, 2026-11-19): answer it, change nothing, end Answered:; no read-only mode', async () => { const t = await go('shipme'); assert.match(t, /A question: answer it directly/); assert.match(t, /"Answered: <the answer in one line>"/); assert.doesNotMatch(t, /Read-only/); });
test('the ship note never allows merging untested work', () => { assert.match(dispatchNote({ ship: true }), /if the tests fail or you could not test it, do not merge or deploy/); });
test('a done item in the drop folder moves that chat\'s card to Done', async () => {
	const c = { id: 'cdone1', title: 't', col: 'review', session: 'abcdef12-0000-0000-0000-000000000000', proposal: {} };
	const other = { id: 'cother', title: 'u', col: 'review', session: 'ffffffff-0000-0000-0000-000000000000', proposal: {} };
	board.data.cards.push(c, other);
	writeFileSync(path.join(board.drop, 'done-x.json'), JSON.stringify({ done: c.session, note: 'live: 1234abc' }));
	writeFileSync(path.join(board.drop, 'bad.json'), JSON.stringify({ done: '../../etc' }));
	await board.ingest();
	assert.equal(c.col, 'done'); assert.equal(c.result, 'live: 1234abc'); assert.equal(other.col, 'review');
	board.sync(); assert.equal(c.col, 'done');
	assert.ok(!board.data.cards.some((x) => x.text === undefined && x.col === 'inbox' && x.state === 'digest'), 'a done item never becomes a digest card');
});
test('instant auto-dispatch skips a card that was started, dropped or moved meanwhile', async () => {
	const n = sent.length;
	const gone = { id: 'cg', title: 't', col: 'inbox', state: 'proposed', proposal: { kind: 'task', project: '/w/plain', target: 'new', account: 'personal', brief: 'x' } };
	board.arm(gone); // not on the board
	const doing = { ...gone, id: 'cd', col: 'doing', state: 'dispatched' }; board.data.cards.push(doing); board.arm(doing);
	await new Promise((r) => setTimeout(r, 20)); assert.equal(sent.length, n);
});
test('a deploy waiting to restart counts as full', () => { chat.restartHeld = () => true; assert.equal(board.full(), true); chat.restartHeld = () => false; assert.equal(board.full(), false); });
test('two overlapping dispatches of one card start one chat', async () => {
	const n = sent.length, slow = chat.create;
	chat.create = async (o) => { await new Promise((r) => setTimeout(r, 30)); return slow(o); };
	const c = { id: 'c2x', title: 't', col: 'inbox', state: 'proposed', proposal: { kind: 'task', project: '/w/plain', target: 'new', account: 'personal', brief: 'x' } };
	board.data.cards.push(c);
	const r = await Promise.allSettled([board.dispatch(c), board.dispatch(c)]);
	board.arm(c); await new Promise((r) => setTimeout(r, 60));
	chat.create = slow;
	assert.equal(sent.length - n, 1); assert.equal(r.filter((x) => x.status === 'rejected').length, 1);
});
test('cutOff: a stopped chat is not cut off, an unanswered tool call is', async () => {
	const { ChatManager } = await import('../lib/chat.mjs');
	const f = path.join(D, 't.jsonl'), fake = { store: { session: () => ({}) }, pathFor: () => f };
	const line = (type, content) => JSON.stringify({ type, message: { role: type, content } });
	writeFileSync(f, [line('user', 'go'), line('assistant', [{ type: 'tool_use', id: 'a', name: 'Bash', input: {} }])].join('\n') + '\n');
	assert.equal(ChatManager.prototype.cutOff.call(fake, 'x'), true);
	writeFileSync(f, [line('user', 'go'), line('user', [{ type: 'text', text: '[Request interrupted by user]' }])].join('\n') + '\n');
	assert.equal(ChatManager.prototype.cutOff.call(fake, 'x'), false);
	writeFileSync(f, [line('user', 'go'), line('assistant', [{ type: 'text', text: 'done' }])].join('\n') + '\n');
	assert.equal(ChatManager.prototype.cutOff.call(fake, 'x'), false);
});

test('sync: a finished task ending "Merged:" goes to Done, "Not merged:" to Review, a later Merged: moves Review to Done', () => {
	const meta = {}; chat.store.session = (id) => meta[id] || {};
	const t0 = Date.now() - 1000;
	const a = { id: 'sa', title: 'a', col: 'doing', kind: 'task', session: 'sa-sess', dispatchedAt: t0 }, b = { id: 'sb', title: 'b', col: 'doing', kind: 'task', session: 'sb-sess', dispatchedAt: t0 };
	board.data.cards.push(a, b);
	meta['sa-sess'] = { lastResultAt: Date.now(), preview: 'Merged: fix-x into master' };
	meta['sb-sess'] = { lastResultAt: Date.now(), preview: 'Not merged: tests fail' };
	board.sync(); assert.equal(a.col, 'done'); assert.equal(b.col, 'review');
	meta['sb-sess'] = { lastResultAt: Date.now() + 5, preview: 'Thanks, looking.' }; board.sync(); assert.equal(b.col, 'review');
	meta['sb-sess'] = { lastResultAt: Date.now() + 10, preview: 'Merged: fix-y into master' }; board.sync(); assert.equal(b.col, 'done');
	chat.store.session = () => ({});
});
test('ship cards close only on "Merged and deployed:", reopen does not bounce, other chats are not followed', async () => {
	const { MERGED, SHIPPED } = await import('../lib/board.mjs');
	assert.ok(MERGED.test('**Merged**: a into master')); assert.ok(SHIPPED.test('Merged and deployed: a into master, live 1234'));
	const meta = {}; chat.store.session = (id) => meta[id] || {};
	const t0 = Date.now() - 1000;
	const s = { id: 'ship1', title: 's', col: 'doing', kind: 'task', ship: true, session: 'ship-sess', dispatchedAt: t0 };
	const own = { id: 'own1', title: 'o', col: 'review', kind: 'task', newChat: false, session: 'own-sess', finishedAt: t0 };
	board.data.cards.push(s, own);
	meta['ship-sess'] = { lastResultAt: Date.now(), preview: 'Merged: x into master' };
	meta['own-sess'] = { lastResultAt: Date.now(), preview: 'Merged: other-branch into master' };
	board.sync(); assert.equal(s.col, 'review', 'merged but not said deployed'); assert.equal(own.col, 'review', 'his own chat is not followed');
	meta['ship-sess'] = { lastResultAt: Date.now() + 5, preview: 'Merged and deployed: x into master, live abc1234' }; board.sync(); assert.equal(s.col, 'done');
	meta['ship-sess'].lastResultAt = Date.now() - 1; // that turn is in the past now
	await board.act(s.id, 'reopen', {}); assert.equal(s.col, 'review');
	board.sync(); assert.equal(s.col, 'review', 'reopen must not bounce back');
	chat.store.session = () => ({});
});
test('ship steps up to 3000 characters are kept whole; a longer text is clipped with a warning (was 600, harness review P0-2)', async () => {
	const long = 'Step. '.repeat(105).trim(); // 629 characters, over the old 600 limit
	const huge = 'x'.repeat(3500);
	writeFileSync(path.join(D, 'projects.json'), JSON.stringify({ long: { ship: long }, huge: { ship: huge } }));
	const warns = []; const orig = console.error; console.error = (...a) => warns.push(a.join(' '));
	try {
		const b = new Board({ chat, dataDir: D, projects: () => ['Home', 'long', 'huge'].map((name) => ({ name, path: '/w/' + name })) });
		await b.load();
		const cat = b.catalog();
		assert.equal(cat.find((p) => p.name === 'long').ship, long);
		const h = cat.find((p) => p.name === 'huge').ship;
		assert.equal(h.length, 3000); assert.ok(h.endsWith('…'));
		b.catalog(); // a second call does not warn again
	} finally { console.error = orig; }
	assert.equal(warns.filter((w) => /ship steps of project huge are 3500 characters/.test(w)).length, 1);
	assert.ok(!warns.some((w) => /project long /.test(w)));
});
