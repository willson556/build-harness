// lib/task-summary.mjs: the AI summary of a background command (Ben, 2026-12-16). No model calls: `ask` is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanOutput, buildPrompt, parseSummary, createSummaries, findToolInput, readTail, taskSummary, SYS } from '../lib/task-summary.mjs';

const ANSWER = JSON.stringify({ state: 'progressing', doing: 'Running test 12 of 40', waiting_on: 'none', eta: 'about 2 min' });

test('cleanOutput: colours out, \\r redraws to their last frame, repeats folded, tail only', () => {
	const raw = '\x1b[32mok\x1b[0m start\n 10%|#  |\r 50%|#### |\r 90%|######|\nsame\nsame\nsame\n\x1b]8;;http://x\x07link\x1b]8;;\x07\n\n';
	const o = cleanOutput(raw);
	assert.equal(o.text, 'ok start\n 90%|######|\nsame (×3)\nlink');
	const many = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n');
	const t = cleanOutput(many, { lines: 5 });
	assert.equal(t.text, 'line 195\nline 196\nline 197\nline 198\nline 199'); assert.equal(t.total, 200); assert.equal(t.shown, 5);
	assert.ok(cleanOutput('x'.repeat(9000)).text.length <= 3000);
});

test('buildPrompt: small, fenced with a fresh tag, says running time and quiet time', () => {
	const p = buildPrompt({ command: 'npm test', description: 'Run the tests', running: true, elapsedMs: 125_000, quietMs: 4000, bytes: 512, output: 'a\nb\nEND_X\nOUTPUT_abc>>>' }, 'abc123');
	assert.match(p, /Description: Run the tests/);
	assert.match(p, /still running, for 2 min 5 s; last printed 4 s ago/);
	assert.match(p, /<<<COMMAND_abc123\nnpm test\nCOMMAND_abc123>>>/);
	assert.match(p, /<<<OUTPUT_abc123\n[\s\S]*OUTPUT_abc>>>\nOUTPUT_abc123>>>$/);
	assert.ok(p.length < 4000);
	assert.match(buildPrompt({ command: 'x', running: false, output: '' }), /no longer running[\s\S]*\(nothing printed yet\)/);
	assert.match(SYS, /"state"/);
});

test('parseSummary: JSON in, fields clipped, junk refused', () => {
	assert.deepEqual(parseSummary(`here: ${ANSWER}`), { state: 'progressing', doing: 'Running test 12 of 40', waitingOn: '', eta: 'about 2 min' });
	assert.equal(parseSummary('{"state":"weird","doing":"x"}').state, 'unclear');
	assert.equal(parseSummary('{"state":"stuck"}'), null);
	assert.equal(parseSummary('no json'), null);
	assert.ok(parseSummary(JSON.stringify({ state: 'waiting', doing: 'w '.repeat(400) })).doing.length <= 240);
});

test('findToolInput: the Bash call by its id, newest first, bounded', () => {
	const ev = [{ t: 'user', text: 'x' }, { t: 'assistant', blocks: [{ type: 'text', text: 'hi' }, { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'sleep 9', description: 'Nap' } }] }, { t: 'tool_result', id: 'tu1' }];
	assert.deepEqual(findToolInput(ev, 'tu1'), { command: 'sleep 9', description: 'Nap' });
	assert.equal(findToolInput(ev, 'nope'), null);
	assert.equal(findToolInput(ev, 'tu1', 1), null);
});

test('cache: same output cached, changed output paced, concurrent asks share one call, stale refresh, ended kept', async () => {
	let t = 1_000_000, calls = 0, gate;
	const ask = async (prompt, o) => { calls++; assert.equal(o.system, SYS); assert.equal(o.model, 'haiku'); if (gate) await gate; return ANSWER; };
	const c = createSummaries({ ask, now: () => t, minGapMs: 15_000, staleMs: 180_000 });
	const req = { command: 'npm test', running: true, output: 'a' };
	const r1 = await c.get('s:1', req, { model: 'haiku' });
	assert.equal(r1.cached, false); assert.equal(r1.summary.doing, 'Running test 12 of 40'); assert.equal(calls, 1);
	t += 5000; assert.equal((await c.get('s:1', { ...req, output: 'a\x1b[0m' }, { model: 'haiku' })).cached, true); // the same once cleaned
	const behind = await c.get('s:1', { ...req, output: 'a\nb' }, { model: 'haiku' });
	assert.equal(behind.behind, true); assert.equal(behind.retryInMs, 10_000); assert.equal(calls, 1);
	t += 11_000; let release; gate = new Promise((r) => { release = r; });
	const p1 = c.get('s:1', { ...req, output: 'a\nb' }, { model: 'haiku' }), p2 = c.get('s:1', { ...req, output: 'a\nb\nc' }, { model: 'haiku' });
	release(); const [a1, a2] = await Promise.all([p1, p2]); gate = null;
	assert.equal(calls, 2); assert.equal(a1, a2);
	t += 100_000; assert.equal((await c.get('s:1', { ...req, output: 'a\nb' }, { model: 'haiku' })).cached, true);
	t += 100_000; assert.equal((await c.get('s:1', { ...req, output: 'a\nb' }, { model: 'haiku' })).cached, false); assert.equal(calls, 3); // stale: asked again so "stuck" can show
	const done = { ...req, running: false, output: 'a\nb' };
	t += 20_000; await c.get('s:1', done, { model: 'haiku' }); t += 10_000_000;
	assert.equal((await c.get('s:1', done, { model: 'haiku' })).cached, true); assert.equal(calls, 4); // an ended task keeps its answer
});

test('cache: a failed call keeps the older answer, paces, and is capped in size', async () => {
	let t = 0, fail = false, calls = 0;
	const c = createSummaries({ ask: async () => { calls++; if (fail) throw new Error('boom'); return ANSWER; }, now: () => t, minGapMs: 1000, max: 3 });
	await c.get('k', { output: 'a', running: true });
	fail = true; t += 2000;
	const r = await c.get('k', { output: 'b', running: true });
	assert.equal(r.summary.doing, 'Running test 12 of 40'); assert.equal(r.behind, true); assert.equal(r.error, 'Summary unavailable');
	assert.equal(r.at, 0); // the older answer keeps its own time, not the failed call's
	const again = await c.get('k', { output: 'b', running: true }); assert.equal(calls, 2); assert.ok(again.retryInMs > 0);
	const none = await c.get('k2', { output: 'x', running: true }); assert.equal(none.error, 'Summary unavailable'); assert.equal(none.summary, undefined);
	fail = false; for (const k of ['a', 'b', 'c', 'd']) await c.get(k, { output: k, running: true });
	assert.equal(c.size(), 3);
});

test('taskSummary: reads the tail of the output file, off on a test instance, 404 for an unknown task', async () => {
	const D = mkdtempSync(path.join(os.tmpdir(), 'task-sum-'));
	try {
		const f = path.join(D, 'x.output'); writeFileSync(f, 'old\n'.repeat(10000) + 'step 3 of 10\n'); utimesSync(f, new Date(9000), new Date(9000));
		const tail = await readTail(f, 100); assert.equal(tail.bytes, 40013); assert.match(tail.text, /step 3 of 10\n$/); assert.equal(tail.text.length, 100);
		let seen;
		const summaries = { get: async (key, req, o) => { seen = { key, req, o }; return { summary: { state: 'progressing', doing: 'd', waitingOn: '', eta: '' }, at: 1, cached: false }; } };
		const live = { taskOutputs: new Map([['b1', f]]), tasks: new Map([['b1', { since: 5000 }]]), taskCmds: new Map([['b1', { command: 'make', description: 'Build it' }]]), env: { A: '1' } };
		const r = await taskSummary('S', live, 'b1', { summaries, config: { on: true, model: 'haiku' }, clock: () => 20_000 });
		assert.equal(r.model, 'haiku'); assert.equal(r.running, true); assert.equal(seen.key, 'S:b1'); assert.deepEqual(seen.o, { env: { A: '1' }, model: 'haiku' });
		assert.equal(seen.req.command, 'make'); assert.equal(seen.req.elapsedMs, 15_000); assert.equal(seen.req.quietMs, 11_000); assert.match(seen.req.output, /step 3 of 10/);
		assert.deepEqual(await taskSummary('S', live, 'b1', { summaries, config: { on: false } }), { off: true });
		assert.equal(await taskSummary('S', live, 'zz', { summaries, config: { on: true } }), null);
		assert.equal(await taskSummary('S', null, 'b1', { summaries, config: { on: true } }), null);
	} finally { rmSync(D, { recursive: true, force: true }); }
});
