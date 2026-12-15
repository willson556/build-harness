// lib/workflow-watch.mjs on fixture journals: node --test test/workflow-watch.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkflowWatch, parseLaunch, findRun, readAgentMessages, MAX_AGENTS } from '../lib/workflow-watch.mjs';

const mk = (t) => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wfw-')), folder = path.join(base, 'sess');
	const root = path.join(folder, 'subagents', 'workflows'); fs.mkdirSync(root, { recursive: true });
	const run = (name) => { const d = path.join(root, name); fs.mkdirSync(d, { recursive: true }); return d; };
	t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	return { base, folder, root, run };
};
const line = (o) => JSON.stringify(o) + '\n';
const started = (n, phase, id = `a${n}abcdef`) => line({ type: 'started', key: `k${n}`, agentId: id, label: `agent ${n}`, phase });
const result = (n, r, id = `a${n}abcdef`) => line({ type: 'result', key: `k${n}`, agentId: id, result: r });
const agentLine = (tool) => line({ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }, { type: 'tool_use', name: tool, input: {} }] } });

test('parseLaunch reads Run ID and Transcript dir', () => {
	const t = 'Workflow launched in background. Task ID: w1\nTranscript dir: /x/sess/subagents/workflows/wf_abc123-d4\nRun ID: wf_abc123-d4\n';
	assert.deepEqual(parseLaunch(t), { run: 'wf_abc123-d4', dir: '/x/sess/subagents/workflows/wf_abc123-d4' });
	assert.equal(parseLaunch('nothing here'), null);
	assert.equal(parseLaunch('Run ID: wf_ab'), null, 'a short id is no id');
});

test('phases, states, a null result, junk lines, and a journal that grows between reads', async (t) => {
	const { folder, run } = mk(t), d = run('wf_aaaa1111-b2');
	fs.writeFileSync(path.join(d, 'journal.jsonl'), line({ type: 'launched' }) + started(1, 'Plan') + 'junk not json\n' + '{"type":"started"\n' + started(2, 'Impl') + started(3, 'Impl') + result(1, { ok: 1 }));
	for (const n of [1, 2, 3]) fs.writeFileSync(path.join(d, `agent-a${n}abcdef.jsonl`), agentLine(n === 2 ? 'Bash' : 'Read'));
	const w = new WorkflowWatch(), launch = { run: 'wf_aaaa1111-b2', dir: d };
	let r = await w.detail({ key: 't', folder, launch, since: 0 });
	assert.equal(r.run, 'wf_aaaa1111-b2');
	assert.deepEqual(r.phases, [{ title: 'Plan', total: 1, running: 0, done: 1, failed: 0 }, { title: 'Impl', total: 2, running: 2, done: 0, failed: 0 }]);
	assert.equal(r.agents.length, 3); assert.equal(r.more, 0);
	assert.deepEqual(r.agents.slice(0, 2).map((a) => a.state), ['running', 'running'], 'running first');
	assert.equal(r.agents.find((a) => a.id === 'a2abcdef').lastTool, 'Bash');
	assert.equal(r.agents.find((a) => a.id === 'a1abcdef').state, 'done');
	assert.ok(r.agents.every((a) => a.quietMin === undefined));
	// it grows: a half line is held back until its newline arrives; a null result is a failure
	fs.appendFileSync(path.join(d, 'journal.jsonl'), result(2, null) + '{"type":"result","key":"k3","agentId":"a3abc');
	r = await w.detail({ key: 't', folder, launch, since: 0 });
	assert.equal(r.agents.find((a) => a.id === 'a2abcdef').state, 'failed');
	assert.equal(r.agents.find((a) => a.id === 'a3abcdef').state, 'running');
	fs.appendFileSync(path.join(d, 'journal.jsonl'), 'def","result":{"x":1}}\n');
	r = await w.detail({ key: 't', folder, launch, since: 0 });
	assert.equal(r.agents.find((a) => a.id === 'a3abcdef').state, 'done');
	assert.deepEqual(r.phases[1], { title: 'Impl', total: 2, running: 0, done: 1, failed: 1 });
	assert.equal(w.runs.get(d).off, fs.statSync(path.join(d, 'journal.jsonl')).size, 'only new bytes were read');
	// an already-read byte changed in place is not read again (the journal is not re-read from 0)
	const jf = path.join(d, 'journal.jsonl'), buf = fs.readFileSync(jf), at = buf.indexOf('"k1"'); buf.write('"kZ"', at); fs.writeFileSync(jf, buf);
	r = await w.detail({ key: 't', folder, launch, since: 0 });
	assert.ok(!w.runs.get(d).agents.has('kZ'), 'old bytes are not applied again');
});

test('quietMin counts minutes since a running agent file changed', async (t) => {
	const { folder, run } = mk(t), d = run('wf_bbbb2222-c3');
	fs.writeFileSync(path.join(d, 'journal.jsonl'), started(1, 'P'));
	const f = path.join(d, 'agent-a1abcdef.jsonl'); fs.writeFileSync(f, agentLine('Read'));
	const old = new Date(Date.now() - 12 * 60000); fs.utimesSync(f, old, old);
	const r = await new WorkflowWatch().detail({ key: 't', folder, launch: { run: 'wf_bbbb2222-c3', dir: d }, since: 0 });
	assert.equal(r.agents[0].quietMin, 12);
	// under 10 minutes it is not sent at all: the page shows it only from 10, and every passing minute would repaint
	const young = new Date(Date.now() - 9 * 60000); fs.utimesSync(f, young, young);
	const r2 = await new WorkflowWatch().detail({ key: 't2', folder, launch: { run: 'wf_bbbb2222-c3', dir: d }, since: 0 });
	assert.equal(r2.agents[0].quietMin, undefined);
});

test('a run is found by the Run ID text, and by the closest folder created after the task began', async (t) => {
	const { folder, run } = mk(t), a = run('wf_aaaaaa-1'), b = run('wf_bbbbbb-2');
	fs.writeFileSync(path.join(a, 'journal.jsonl'), started(1, 'A')); fs.writeFileSync(path.join(b, 'journal.jsonl'), started(2, 'B'));
	const w = new WorkflowWatch();
	assert.equal((await w.detail({ key: 'x', folder, launch: parseLaunch('Run ID: wf_bbbbbb-2'), since: 0 })).phases[0].title, 'B');
	const since = Date.now() - 10 * 60000; // both folders were born after it: the earliest is the closest
	const r = await findRun(folder, { launch: null, since });
	assert.ok(['wf_aaaaaa-1', 'wf_bbbbbb-2'].includes(r.run));
	assert.equal(await findRun(folder, { launch: null, since: Date.now() + 3600e3 }), null, 'nothing created after the task began: no detail');
	assert.equal(await w.detail({ key: 'y', folder: path.join(folder, 'nope'), launch: null, since: 0 }), null);
});

test('a Transcript dir outside the session folder is refused', async (t) => {
	const { folder, run, base } = mk(t); run('wf_cccc3333-d4');
	const other = path.join(base, 'elsewhere', 'wf_dddd4444-e5'); fs.mkdirSync(other, { recursive: true });
	fs.writeFileSync(path.join(other, 'journal.jsonl'), started(1, 'Secret'));
	const w = new WorkflowWatch();
	assert.equal(await w.detail({ key: 'z', folder, launch: { run: 'wf_dddd4444-e5', dir: other }, since: 0 }), null);
	assert.equal(await w.detail({ key: 'z', folder, launch: { run: null, dir: path.join(folder, 'subagents', 'workflows', '..', '..', '..', 'elsewhere', 'wf_dddd4444-e5') }, since: 0 }), null);
	fs.symlinkSync(other, path.join(folder, 'subagents', 'workflows', 'wf_eeee5555-f6'));
	assert.equal(await w.detail({ key: 'z2', folder, launch: { run: 'wf_eeee5555-f6', dir: null }, since: 0 }), null, 'a symlink out is refused too');
});

test('at most 40 agents: running first, then the most recent finished, and a count of the rest', async (t) => {
	const { folder, run } = mk(t), d = run('wf_ffff6666-a7');
	let j = ''; for (let i = 1; i <= 50; i++) { j += started(i, 'P', `ag${String(i).padStart(4, '0')}`); fs.writeFileSync(path.join(d, `agent-ag${String(i).padStart(4, '0')}.jsonl`), agentLine('Read')); }
	for (let i = 1; i <= 45; i++) j += result(i, { i }, `ag${String(i).padStart(4, '0')}`); // 5 still running
	fs.writeFileSync(path.join(d, 'journal.jsonl'), j);
	const r = await new WorkflowWatch().detail({ key: 't', folder, launch: { run: 'wf_ffff6666-a7', dir: d }, since: 0 });
	assert.equal(r.agents.length, MAX_AGENTS); assert.equal(r.more, 10); assert.equal(r.moreFinished, 10); assert.equal(r.moreRunning, 0);
	assert.deepEqual(r.agents.slice(0, 5).map((a) => a.state), Array(5).fill('running'));
	assert.equal(r.phases[0].total, 50, 'the phase counts cover every agent, not just the 40 shown');
});

test('an agent file of a workflow run reads as chat messages; ids are checked', async (t) => {
	const { folder, run } = mk(t), d = run('wf_aaaa7777-b8');
	fs.writeFileSync(path.join(d, 'agent-ax1234.jsonl'), line({ type: 'user', uuid: 'u', message: { role: 'user', content: 'hi' } }) + 'junk\n' + agentLine('Bash') + line({ type: 'system' }));
	const m = await readAgentMessages(folder, 'wf_aaaa7777-b8', 'ax1234');
	assert.deepEqual(m.map((x) => x.type), ['user', 'assistant']);
	assert.equal(m[0].parent_tool_use_id, null);
	assert.deepEqual(await readAgentMessages(folder, 'wf_aaaa7777-b8', '../x'), []);
	assert.deepEqual(await readAgentMessages(folder, '../..', 'ax1234'), []);
	assert.deepEqual(await readAgentMessages(folder, 'wf_aaaa7777-b8', 'nothere1'), []);
});

test('a known launch wins over an earlier guess, and the guess is the folder closest in time', async (t) => {
	const { folder, run } = mk(t), a = run('wf_aaaaaa-1'); await new Promise((r) => setTimeout(r, 40)); const b = run('wf_bbbbbb-2');
	fs.writeFileSync(path.join(a, 'journal.jsonl'), started(1, 'A')); fs.writeFileSync(path.join(b, 'journal.jsonl'), started(2, 'B'));
	const ba = fs.statSync(a).birthtimeMs, bb = fs.statSync(b).birthtimeMs;
	// a task that began right at b's birth (a born earlier, inside the 5 s window): b is the closest
	const since = bb + 1;
	const g = await findRun(folder, { launch: null, since });
	assert.equal(g.run, 'wf_bbbbbb-2', 'born 40 ms before the task is not closer than born with it');
	const w = new WorkflowWatch();
	const guess = await w.detail({ key: 'k', folder, launch: null, since: ba - 1 }); // a guess, kept provisional
	assert.ok(guess);
	const first = guess.phases[0].title;
	const other = first === 'A' ? 'wf_bbbbbb-2' : 'wf_aaaaaa-1';
	const r = await w.detail({ key: 'k', folder, launch: { run: other, dir: null }, since: ba - 1 });
	assert.equal(r.run, other, 'the Run ID from the tool result replaces the guess');
	assert.equal((await w.detail({ key: 'k', folder, launch: null, since: 0 })).run, other, 'and stays');
	assert.equal(w.found.get('k').provisional, undefined);
});

test('parseLaunch is anchored to line starts, and an unsafe Transcript dir falls back to the Run ID', async (t) => {
	const txt = 'Summary: it printed Transcript dir: /etc and Run ID: wf_fake00 in text\nTranscript dir: /x/real/wf_real11-a1\nRun ID: wf_real11-a1\n';
	assert.deepEqual(parseLaunch(txt), { run: 'wf_real11-a1', dir: '/x/real/wf_real11-a1' });
	const { folder, run } = mk(t), d = run('wf_real22-b2'); fs.writeFileSync(path.join(d, 'journal.jsonl'), started(1, 'Real'));
	const r = await new WorkflowWatch().detail({ key: 'q', folder, launch: { run: 'wf_real22-b2', dir: '/nonexistent/elsewhere/wf_real22-b2' }, since: 0 });
	assert.equal(r.run, 'wf_real22-b2');
});

test('prune forgets tasks nobody has any more', async (t) => {
	const { folder, run } = mk(t), d = run('wf_prune1-a1'); fs.writeFileSync(path.join(d, 'journal.jsonl'), started(1, 'P'));
	const w = new WorkflowWatch(); await w.detail({ key: 'gone', folder, launch: { run: 'wf_prune1-a1', dir: d }, since: 0 });
	assert.equal(w.found.size, 1); assert.equal(w.runs.size, 1);
	w.prune(new Set(['other']));
	assert.equal(w.found.size, 0); assert.equal(w.runs.size, 0);
});

test('readAgentMessages refuses an agent file that is a symlink out of the session', async (t) => {
	const { folder, run, base } = mk(t), d = run('wf_aaaa8888-c9');
	const out = path.join(base, 'secret.jsonl'); fs.writeFileSync(out, line({ type: 'user', uuid: 'u', message: { role: 'user', content: 'secret' } }));
	fs.symlinkSync(out, path.join(d, 'agent-axlink1.jsonl'));
	assert.deepEqual(await readAgentMessages(folder, 'wf_aaaa8888-c9', 'axlink1'), []);
});

test('the fallback run guess ignores a symlinked wf_ folder, and a symlinked agent file or journal reads as missing', async (t) => {
	const { folder, run, base, root } = mk(t);
	const other = path.join(base, 'elsewhere', 'wf_sneak111-a1'); fs.mkdirSync(other, { recursive: true });
	fs.writeFileSync(path.join(other, 'journal.jsonl'), started(1, 'Secret'));
	fs.symlinkSync(other, path.join(root, 'wf_sneak111-a1'));
	assert.equal(await findRun(folder, { launch: null, since: 0 }), null, 'only a symlink there: no run guessed');
	const d = run('wf_real3333-a1'); // a real run beside it still wins
	fs.writeFileSync(path.join(d, 'journal.jsonl'), started(1, 'Real') + started(2, 'Real'));
	assert.equal((await findRun(folder, { launch: null, since: 0 })).run, 'wf_real3333-a1');
	// agent 1: its file is a symlink to a file outside, agent 2 is a normal file
	const out = path.join(base, 'secret.jsonl'); fs.writeFileSync(out, agentLine('SecretTool'));
	fs.symlinkSync(out, path.join(d, 'agent-a1abcdef.jsonl')); fs.writeFileSync(path.join(d, 'agent-a2abcdef.jsonl'), agentLine('Read'));
	const r = await new WorkflowWatch().detail({ key: 't', folder, launch: null, since: 0 });
	const a1 = r.agents.find((a) => a.id === 'a1abcdef'), a2 = r.agents.find((a) => a.id === 'a2abcdef');
	assert.equal(a1.lastTool, undefined, 'the symlinked file is not tailed'); assert.equal(a1.startedAt, undefined, 'nor statted');
	assert.equal(a2.lastTool, 'Read');
	// a symlinked journal reads as no journal
	const d2 = run('wf_real4444-a1'); fs.symlinkSync(path.join(d, 'journal.jsonl'), path.join(d2, 'journal.jsonl'));
	const r2 = await new WorkflowWatch().detail({ key: 'u', folder, launch: { run: 'wf_real4444-a1', dir: d2 }, since: 0 });
	assert.equal(r2, null, 'no journal read: no detail');
});

test('a journal agentId that is not a plain id gives no agent id and no outside file is read', async (t) => {
	const { folder, run, base } = mk(t), d = run('wf_real5555-a1');
	const evil = 'x/../../../../tmp/f';
	fs.writeFileSync(path.join(d, 'journal.jsonl'), line({ type: 'started', key: 'k1', agentId: evil, label: 'evil', phase: 'P' }));
	const r = await new WorkflowWatch().detail({ key: 't', folder, launch: { run: 'wf_real5555-a1', dir: d }, since: 0 });
	assert.equal(r.agents.length, 1); assert.equal(r.agents[0].id, null);
	assert.equal(r.agents[0].lastTool, undefined);
});

test('lastTool follows a tool_use appended to a running agent between two polls (size and mtime key)', async (t) => {
	const { folder, run } = mk(t), d = run('wf_real6666-a1');
	fs.writeFileSync(path.join(d, 'journal.jsonl'), started(1, 'P'));
	const f = path.join(d, 'agent-a1abcdef.jsonl'); fs.writeFileSync(f, agentLine('Read'));
	const w = new WorkflowWatch(), launch = { run: 'wf_real6666-a1', dir: d };
	assert.equal((await w.detail({ key: 't', folder, launch, since: 0 })).agents[0].lastTool, 'Read');
	assert.equal((await w.detail({ key: 't', folder, launch, since: 0 })).agents[0].lastTool, 'Read', 'unchanged: cached');
	fs.appendFileSync(f, agentLine('Bash'));
	assert.equal((await w.detail({ key: 't', folder, launch, since: 0 })).agents[0].lastTool, 'Bash');
});

test('more than 40 running: the leftovers are counted as running, finished apart; an empty journal gives no detail', async (t) => {
	const { folder, run } = mk(t), d = run('wf_many0001-a1'), launch = { run: 'wf_many0001-a1', dir: d };
	fs.writeFileSync(path.join(d, 'journal.jsonl'), '');
	assert.equal(await new WorkflowWatch().detail({ key: 'e', folder, launch, since: 0 }), null, 'no line yet: no detail, no empty toggle');
	let j = ''; for (let i = 1; i <= 45; i++) j += started(i, 'P', `ag${String(i).padStart(4, '0')}`);
	for (let i = 46; i <= 48; i++) j += started(i, 'P', `ag${String(i).padStart(4, '0')}`) + result(i, { i }, `ag${String(i).padStart(4, '0')}`);
	fs.writeFileSync(path.join(d, 'journal.jsonl'), j);
	const r = await new WorkflowWatch().detail({ key: 't', folder, launch, since: 0 });
	assert.equal(r.agents.length, MAX_AGENTS); assert.equal(r.moreRunning, 5); assert.equal(r.moreFinished, 3); assert.equal(r.more, 8);
});
