// Living sidebar marks (lib/pulse.mjs): the stuck / thrashing check, one chat's pulse, the light cgroup reading.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { healthOf, pulseOf, chatLoad, STUCK } from '../lib/pulse.mjs';

const NOW = 10_000_000;
const call = (o) => ({ id: 'c' + Math.random(), tool: 'Read', label: 'x.js', kind: 'read', at: NOW - 10_000, open: false, err: false, by: null, ...o });

test('healthOf: not working is always fine', () => {
	assert.equal(healthOf({ now: NOW, working: false, quiet: 1e7, cpu: 0, calls: [] }).s, 'ok');
});
test('healthOf: quiet with nothing busy turns slow, then stuck', () => {
	assert.equal(healthOf({ now: NOW, working: true, quiet: 5_000, cpu: 0, calls: [] }).s, 'ok');
	const slow = healthOf({ now: NOW, working: true, quiet: STUCK.quietFrom + 30_000, cpu: 0, calls: [] });
	assert.equal(slow.s, 'slow'); assert.ok(slow.level > 0 && slow.level < 1); assert.match(slow.why, /^nothing for \d+ s, CPU 0%/);
	const stuck = healthOf({ now: NOW, working: true, quiet: STUCK.quietFull + 1, cpu: 1, calls: [] });
	assert.equal(stuck.s, 'stuck'); assert.equal(stuck.level, 1);
});
test('healthOf: a long command that is burning CPU is not stuck; one that idles is', () => {
	const open = [call({ tool: 'Bash', label: 'npm test', kind: 'command', open: true })];
	assert.equal(healthOf({ now: NOW, working: true, quiet: 600_000, cpu: 95, calls: open }).s, 'ok');
	const h = healthOf({ now: NOW, working: true, quiet: 600_000, cpu: 0.2, calls: open });
	assert.equal(h.s, 'stuck'); assert.match(h.why, /^npm test: nothing for 10 min, CPU 0%/);
});
test('healthOf: compacting is not stuck, an API retry is', () => {
	assert.equal(healthOf({ now: NOW, working: true, quiet: 600_000, cpu: 0, activity: { kind: 'compacting' }, calls: [] }).s, 'ok');
	const r = healthOf({ now: NOW, working: true, quiet: 1000, cpu: 0, activity: { kind: 'retry', attempt: 3, max: 10 }, calls: [] });
	assert.equal(r.s, 'stuck'); assert.match(r.why, /retrying \(attempt 3 of 10\)/);
});
test('healthOf: failing calls and the same call over and over are thrashing', () => {
	const fails = [1, 2, 3, 4, 5, 6].map((i) => call({ label: 'f' + i, err: i % 2 === 0 || i === 5 }));
	const t = healthOf({ now: NOW, working: true, quiet: 1000, cpu: 20, calls: fails });
	assert.equal(t.s, 'thrash'); assert.match(t.why, /4 of its last 6 calls failed/);
	const reps = [1, 2, 3, 4, 5, 6].map((i) => call({ tool: 'Bash', label: i < 6 ? 'node --test' : 'ls', kind: 'command' }));
	const r = healthOf({ now: NOW, working: true, quiet: 1000, cpu: 20, calls: reps });
	assert.equal(r.s, 'thrash'); assert.match(r.why, /same call 5 times: node --test/);
	// an ordinary mix is fine; old calls and a subagent's do not count
	const mix = ['a', 'b', 'c', 'd', 'e', 'f'].map((l, i) => call({ label: l, err: i === 0 }));
	assert.equal(healthOf({ now: NOW, working: true, quiet: 1000, cpu: 20, calls: mix }).s, 'ok');
	const old = fails.map((c) => ({ ...c, at: NOW - 3_600_000 }));
	assert.equal(healthOf({ now: NOW, working: true, quiet: 1000, cpu: 20, calls: old }).s, 'ok');
	const sub = fails.map((c) => ({ ...c, by: 'agent1' }));
	assert.equal(healthOf({ now: NOW, working: true, quiet: 1000, cpu: 20, calls: sub }).s, 'ok');
});
test('healthOf: stuck wins over thrashing, thrashing over slow', () => {
	const fails = [1, 2, 3, 4, 5].map((i) => call({ label: 'f' + i, err: true }));
	assert.equal(healthOf({ now: NOW, working: true, quiet: STUCK.quietFull + 1, cpu: 0, calls: fails }).s, 'stuck');
	assert.equal(healthOf({ now: NOW, working: true, quiet: STUCK.quietFrom + 1000, cpu: 0, calls: fails }).s, 'thrash');
});

const fakeView = (events, live) => ({ id: 'abcdef12-0000-0000-0000-000000000000', cwd: '/w/p', account: 'personal', events: events.map((e, i) => ({ seq: i + 1, ...e })), seq: events.length, histSeq: 0, live, partial: live?.partial || null,
	status() { return { title: 'T', state: live ? 'running' : 'asleep', mark: null, tasks: live ? live.tasks : [], progress: live?.progress || [], since: null, activity: null, model: 'm' }; } });
test('pulseOf: calls, files, plan, progress, thinking, cpu and ram of a working chat', () => {
	const now = Date.now();
	const v = fakeView([
		{ t: 'assistant', at: now - 5000, parent: null, blocks: [{ type: 'tool_use', id: 'toolu_read1', name: 'Read', input: { file_path: '/w/p/a.js' } }] }, { t: 'tool_result', at: now - 4800, id: 'toolu_read1' },
		{ t: 'assistant', at: now - 4000, parent: null, blocks: [{ type: 'tool_use', id: 'toolu_todo1', name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }, { content: 'c', status: 'pending' }] } }] }, { t: 'tool_result', at: now - 3900, id: 'toolu_todo1' },
		{ t: 'assistant', at: now - 3000, parent: null, blocks: [{ type: 'tool_use', id: 'toolu_edit1', name: 'Edit', input: { file_path: 'lib/b.js', old_string: 'x', new_string: 'y' } }] }, { t: 'tool_result', at: now - 2800, id: 'toolu_edit1', isError: true },
		{ t: 'assistant', at: now - 1000, parent: null, blocks: [{ type: 'tool_use', id: 'toolu_bash1', name: 'Bash', input: { command: 'sleep 5' } }] },
		{ t: 'assistant', at: now - 999_000, parent: null, blocks: [{ type: 'tool_use', id: 'toolu_old', name: 'Read', input: { file_path: '/w/old.js' } }] }, { t: 'tool_result', at: now - 998_000, id: 'toolu_old' }
	], { working: true, tasks: [], lastActivity: now - 2000, activity: null, partial: { thought: true, text: '' }, progress: [{ label: 'x', frac: 0.25, done: false }] });
	const use = new Map([['abcdef12', { cpu: 42.04, ram: 5e8 }]]);
	const p = pulseOf(v, use, now);
	assert.equal(p.working, true); assert.equal(p.cpu, 42); assert.equal(p.ram, 5e8); assert.equal(p.think, true);
	assert.deepEqual(p.calls.map((c) => [c.kind, c.open, c.err]), [['command', true, false], ['edit', false, true], ['plan', false, false], ['read', false, false]]);
	assert.ok(p.calls.every((c) => c.id.length === 8 && c.age >= 0));
	assert.deepEqual(p.files.map((f) => f.kind), ['edit', 'read']); // the old read is out of the window; `sleep 5` has no path
	assert.ok(p.files.every((f) => f.d >= 0 && f.d < 1 && f.h >= 0 && f.h < 1));
	assert.equal(p.files[0].call, p.calls[1].id); // a file names the call that touched it, so the page can draw the line between them
	assert.deepEqual(p.plan, [1, 3]); assert.equal(p.prog, 0.25); assert.equal(p.subs, 0);
	assert.equal(p.health.s, 'ok');
	assert.equal(pulseOf(fakeView([], null), use, now), null); // asleep
});

test('chatLoad: cpu between two readings and memory, per chat', async () => {
	const root = mkdtempSync(path.join(os.tmpdir(), 'pulse-cg-'));
	try {
		const d = path.join(root, 'build-chat-abcdef12-mwxyz.scope'); mkdirSync(d);
		writeFileSync(path.join(d, 'cpu.stat'), 'usage_usec 1000000\n'); writeFileSync(path.join(d, 'memory.current'), '2048\n');
		mkdirSync(path.join(root, 'other.scope'));
		const a = await chatLoad(root);
		assert.deepEqual(a.get('abcdef12'), { cpu: null, ram: 2048 }); assert.equal(a.size, 1);
		await new Promise((r) => setTimeout(r, 600));
		writeFileSync(path.join(d, 'cpu.stat'), 'usage_usec 1300000\n');
		const b = await chatLoad(root);
		assert.ok(b.get('abcdef12').cpu > 30 && b.get('abcdef12').cpu < 60, String(b.get('abcdef12').cpu));
		assert.equal((await chatLoad(path.join(root, 'missing'))).size, 0);
	} finally { rmSync(root, { recursive: true, force: true }); }
});
