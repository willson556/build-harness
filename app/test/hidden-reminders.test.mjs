import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripReminders } from '../lib/reminders.mjs';
import { lineText } from '../lib/search.mjs';
import { jobTitle } from '../lib/transcripts.mjs';

const MOVED = '<system-reminder>This conversation was moved by another build chat (the move_chat tool) to /x. Carry on.</system-reminder>';
test('a block that is only reminders shows nothing', () => {
	assert.equal(stripReminders(MOVED), '');
	assert.equal(stripReminders(`  ${MOVED}\n<system-reminder>Meeting mode on</system-reminder> `), '');
});
test('reminders glued to the start or end of real text are cut', () => {
	assert.equal(stripReminders(`how do i access on mobile?\n${MOVED}`), 'how do i access on mobile?');
	assert.equal(stripReminders(`${MOVED}\nhello`), 'hello');
	assert.equal(stripReminders(`a <system-reminder>q</system-reminder> b`), 'a <system-reminder>q</system-reminder> b');
});
test('large whitespace input stays fast, trailing quote is cut', () => {
	const t0 = Date.now();
	stripReminders(' '.repeat(200_000) + '<system-reminder>x'); stripReminders((MOVED + ' '.repeat(2000)).repeat(50) + 'y');
	assert.ok(Date.now() - t0 < 500);
	assert.equal(stripReminders('see this <system-reminder>q</system-reminder>'), 'see this');
	assert.equal(stripReminders('<system-reminder>a</system-reminder> mid <system-reminder>b</system-reminder>'), 'mid');
	assert.equal(stripReminders('<system-reminder>unclosed'), '<system-reminder>unclosed');
});
test('search ignores a trailing reminder in a user message', () => {
	const line = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'find zebra\n' + MOVED }] } });
	const t = lineText(line);
	assert.match(t, /zebra/); assert.doesNotMatch(t, /moved/);
});
test('job titles', () => {
	assert.equal(jobTitle('j', { customTitle: 'job:memory-dream' }, 'x'), 'memory-dream');
	assert.equal(jobTitle('j', {}, '# Memory dream: nightly consolidation by small edits\n\nYou are'), 'Memory dream: nightly consolidation by small edits You are');
	assert.equal(jobTitle('j', {}, '> **Check** `disk`'), 'Check disk');
});
