// One dispatch note for every chat, no types (Ben, 2026-11-19: "drop the types"); chats ask and wait instead of assuming
// (2026-11-18); non-code work is covered by the same note: `node --test app/test/board-generic.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
process.env.BOARD_NOTIFY = '0';
const { Board, dispatchNote, guardNote, pushText, triageRules, closes, DONE, ANSWERED, ASK_WAIT } = await import('../lib/board.mjs');

const D = mkdtempSync(path.join(os.tmpdir(), 'board-generic-'));
writeFileSync(path.join(D, 'projects.json'), JSON.stringify({ shipme: { ship: true }, plain: { about: 'x' }, held: { merge: false } }));
const sent = [], metas = {};
const chat = { views: new Map(), working: () => 0, store: { upsertSession() {}, session: (id) => metas[id] || {} }, view: async () => null, create: async ({ cwd }) => ({ id: 's' + sent.length, cwd }), message: async (v, { text }) => sent.push({ id: v.id, cwd: v.cwd, text }) };
const projects = () => ['Home', 'shipme', 'plain', 'held'].map((name) => ({ name, path: '/w/' + name }));
const board = new Board({ chat, dataDir: D, projects });
await board.load();
test.after(async () => { await new Promise((r) => setTimeout(r, 300)); await board.writing; rmSync(D, { recursive: true, force: true }); });
const go = async (proposal, card = {}) => { const c = { id: 'c' + Math.random(), title: 't', col: 'inbox', ...card, proposal: { target: 'new', account: 'personal', brief: 'do it', ...proposal } }; board.data.cards.push(c); await board.dispatch(c); return { c, text: sent.at(-1).text }; };
const finish = (c, line) => { metas[c.session] = { lastResultAt: Date.now() + 5, preview: line }; board.sync(); return c.col; };

test('every place gets the same note: question, code and other work, all asking and waiting', async () => {
	for (const project of ['/w/plain', '/w/shipme', null]) {
		const { c, text } = await go({ project });
		assert.doesNotMatch(text, /not watching|get on with it/);
		assert.ok(text.includes(ASK_WAIT), text.slice(0, 120));
		assert.match(text, /A question: answer it directly/); assert.match(text, /A change to code in a git repository/); assert.match(text, /Anything else \(research, writing/);
		assert.match(text, /"Answered: /); assert.match(text, /"Done: /); assert.match(text, /"Not merged: <reason>"/);
		assert.equal(c.kind, undefined); assert.equal(c.work, undefined);
	}
});
test('the code part follows the project: merge yourself, merge: false, ship', () => {
	assert.match(dispatchNote({}), /merge your branch into the repository's main branch yourself/); assert.match(dispatchNote({}), /Do not push, deploy/);
	assert.match(dispatchNote({ merge: false }), /do not merge: stop when the work is ready for their review/); assert.doesNotMatch(dispatchNote({ merge: false }), /merge your branch/);
	assert.match(dispatchNote({ ship: true }), /deploy it yourself/); assert.match(dispatchNote({ ship: true }), /Apart from deploying tested work/);
	assert.match(dispatchNote({ ship: 'Run x.' }), /Project steps: Run x\./);
});
test('non-code work keeps files out of a checked-out branch and asks before touching his files', () => { assert.match(dispatchNote(), /never leave files in its checked-out branch/); assert.match(dispatchNote(), /before deleting, moving or overwriting/); });
test('reaching outside the machine: ask first, unless a Go ahead approved it', () => { assert.match(dispatchNote(), /ask them with a question card before that step/); assert.match(dispatchNote({}, { ok: true }), /which they have approved/); });
test('notes carry NO_NOTIFY', () => { assert.match(dispatchNote({ ship: true }), /Do not run `notify`/); assert.match(dispatchNote(), /Do not run `notify`/); });

test('a card closes by its status line alone', async () => {
	for (const [line, col] of [['Answered: 42', 'done'], ['Done: wrote plan.md', 'done'], ['Merged: x into master', 'done'], ['Not merged: tests fail', 'review'], ['Not done: no dates', 'review'], ['all good', 'review']]) {
		const { c } = await go({ project: '/w/plain' }); assert.equal(finish(c, line), col, line);
	}
});
test('a ship card closes only when live', async () => {
	let { c } = await go({ project: '/w/shipme' }); assert.equal(c.ship, true); assert.equal(finish(c, 'Merged: x into master'), 'review');
	({ c } = await go({ project: '/w/shipme' })); assert.equal(finish(c, 'Merged and deployed: x into master, live abc'), 'done');
});
test('cards started before the types were dropped finish under their old rule', () => {
	assert.equal(closes({ kind: 'question' }, 'anything'), true);
	assert.equal(closes({ work: 'other' }, 'Merged: x'), false); assert.equal(closes({ work: 'other' }, 'Done: x'), true);
	assert.equal(closes({ work: 'code' }, 'Done: x'), false); assert.equal(closes({ work: 'code' }, 'Merged: x'), true);
	assert.equal(closes({ work: 'code', ship: true }, 'Merged: x'), false);
});
test('an unclear thought still starts a chat, which asks first and waits', () => { assert.match(guardNote({ question: 'Which trip?' }), /Which trip\? Then wait for their answer/); });
test('risky words hold the risky step for any thought, questions too', async () => {
	process.env.BOARD_TRIAGE = 'rules';
	const c = await board.add({ text: 'should I sell my bitcoin today?' }); await new Promise((r) => setTimeout(r, 30));
	delete process.env.BOARD_TRIAGE;
	const k = board.card(c.id); assert.equal(k.proposal.g.held, 'sell'); assert.match(sent.at(-1).text, /Their thought says "sell"/); assert.equal(k.kind, undefined);
	assert.equal(board.risky(k), true);
});
test('pushes follow the status line: Answered, Done, Not done, Merged', () => {
	const c = { title: 'Plan trip', project: null };
	assert.equal(pushText(c, 'Wrote it.\n\nDone: plan in plan.md').outcome, 'Done');
	const n = pushText(c, 'Could not.\n\nNot done: no dates given'); assert.equal(n.kind, 'notdone'); assert.match(n.outcome, /^Not done: no dates given/);
	const a = pushText(c, 'It is 42, because reasons.\n\nAnswered: 42'); assert.equal(a.kind, 'answer'); assert.match(a.body, /^Answered\nIt is 42/);
	assert.match(pushText(c, 'Answered: the port is 3009').body, /^Answered\nthe port is 3009/);
	assert.equal(pushText({ title: 'X', project: '/w/plain' }, 'Fixed.\n\nMerged: a into master').outcome, 'Merged');
	assert.equal(pushText({ title: 'X', project: '/w/shipme', ship: true }, 'Fixed.\n\nMerged: a into master').kind, 'review');
	assert.ok(DONE.test('**Done:** x')); assert.ok(!DONE.test('Not done: x')); assert.ok(ANSWERED.test('**Answered:** 42'));
});
test('old cards keep their push rule (review finding)', () => {
	assert.equal(pushText({ kind: 'task', work: 'code', title: 'X', project: '/w/plain' }, 'Fixed.\n\nDone: login fixed').outcome, 'Ready for review');
	assert.equal(pushText({ kind: 'task', work: 'other', title: 'X' }, 'Wrote it.\n\nMerged: no repository').outcome, 'Ready for review');
	assert.equal(pushText({ kind: 'question', title: 'X' }, 'It is 42.').outcome, 'Answered');
});
test('rules fallback names no type', () => {
	const ps = projects().map((p) => ({ ...p, aliases: [] }));
	for (const t of ['research the best standing desks under 500', 'fix plain login', 'what is plain?']) { const r = triageRules(t, { projects: ps }); assert.equal(r.kind, undefined); assert.equal(r.work, undefined); }
});
test('a status line that does not end the reply counts for neither the card nor the push (review)', async () => {
	const reply = 'Merged: x into master\n\nLet me know if you want more.';
	assert.equal(pushText({ title: 'X', project: '/w/plain' }, reply).outcome, 'Ready for review');
	assert.equal(pushText({ title: 'X' }, 'Answered: 42\nAnything else?').kind, 'review');
	const { c } = await go({ project: '/w/plain' }); assert.equal(finish(c, 'Let me know if you want more.'), 'review');
});
test('code work is not told to ask before deleting files on its branch (review)', () => {
	const t = dispatchNote({}), code = t.split('\n').find((l) => l.startsWith('- A change to code')), other = t.split('\n').find((l) => l.startsWith('- Anything else'));
	assert.doesNotMatch(code, /before deleting/); assert.match(other, /before deleting, moving or overwriting/);
});
test('a Review card whose chat was handed a newer card stays in Review when that card\'s turn merges (review)', async () => {
	const { c: old } = await go({ project: '/w/plain' }); assert.equal(finish(old, 'Not merged: needs a look'), 'review');
	const c2 = { id: 'c2' + Math.random(), title: 't2', col: 'doing', state: 'dispatched', session: old.session, dispatchedAt: Date.now() + 1, newChat: false, proposal: {} };
	board.data.cards.push(c2);
	metas[old.session] = { lastResultAt: Date.now() + 10, preview: 'Merged: y into master' }; board.sync();
	assert.equal(c2.col, 'done'); assert.equal(old.col, 'review');
});
