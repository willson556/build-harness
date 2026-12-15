// The golden set (test/voice-golden.json) through the command layer, model stubbed: grammar and gate only. Holds the line on the
// errors that cost Ben most: words meant for Claude taken as a command, and replies to Claude waiting for the model.
// Numbers measured 2026-12-08 (stage 1); lower the limits when the grammar improves, never raise them without saying why.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from './voice-intent-eval.mjs';

test('voice golden set, offline', async () => {
	const r = await evaluate();
	assert.ok(r.n >= 100, `golden set has ${r.n} items`);
	assert.ok(r.falseCommands <= 1, `false commands: ${r.items.filter((x) => x.kind === 'false-command').map((x) => x.text).join(' | ')}`);
	assert.ok(r.noneWaited <= 7, `replies to Claude that wait for the model: ${r.items.filter((x) => x.expect === 'none' && x.waited).map((x) => x.text).join(' | ')}`);
	assert.ok(r.ok >= 83, `right offline: ${r.ok}/${r.n}`);
});
