// What holds a thought for Ben's OK ("Needs you"), and what starts by itself: `node --test app/test/board-risky.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { riskyWord, triageRules } from '../lib/board.mjs';

// [his words, held?, held in a `ship` project?]
const ROWS = [
	['move the model selector in line with the text box', false],
	['loosen the needs me rules in build', false],
	['delete the old test files in build', false],
	['remove the backup button', false],
	['delete the voice code', false],
	['send a toast when the board merges', false],
	['fix the email parser', false],
	['fix the Message Box layout', false],
	['purge the cache', false],
	['pay attention to the spinner', false],
	['make the deploy script quieter', true, false],
	['deploy build', true, false],
	['delete my gmail account', true],
	['drop the users table', true],
	['wipe the database on the NAS', true],
	['rm -rf the old folder', true],
	['git push the branch', true],
	['force-push master', true],
	['Email Sean the design doc', true],
	['fix it and then ping Alex', true],
	['send an email to mom', true],
	['send the report to the team', true],
	['post this on twitter', true],
	['publish the package', true],
	['buy 10 shares of NVDA', true],
	['pay the electricity bill', true],
];
for (const [t, held, heldShip = held] of ROWS) {
	test(`${held ? 'holds' : 'starts'}: ${t}`, () => {
		assert.equal(Boolean(riskyWord(t)), held, String(riskyWord(t)));
		assert.equal(Boolean(riskyWord(t, { ship: true })), heldShip, 'ship project');
	});
}

const projects = [{ name: 'Home', path: '/h' }, { name: 'build-harness', path: '/w/build-harness', aliases: ['build'], ship: true }, { name: 'trading-bot', path: '/w/trading-bot' }];
// no types since 2026-11-19: the rules only pick WHERE, plus a question for a scrap that names nothing; risky words are guard()'s
test('rules: a short action in a named project goes there, no question', () => { const r = triageRules('fix build login', { projects }); assert.equal(r.project, '/w/build-harness'); assert.equal(r.question, null); assert.equal(r.kind, undefined); });
test('rules: a scrap with no project gets a question for its chat', () => { const r = triageRules('fix login', { projects }); assert.equal(r.project, null); assert.match(r.question, /Which project/); });
test('rules: a longer thought with no project goes to Home with no question', () => { const r = triageRules('research standing desks under 500', { projects }); assert.equal(r.project, null); assert.equal(r.question, null); });
test('rules: a short question is never asked back', () => { assert.equal(triageRules('why slow?', { projects }).question, null); });
test('rules: deleting code in a named project goes there', () => { assert.equal(triageRules('remove the dead code in trading-bot', { projects }).project, '/w/trading-bot'); });
