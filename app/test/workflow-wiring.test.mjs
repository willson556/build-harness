// The server side of the per-agent workflow detail (lib/chat.mjs against test/fake-query.mjs): the launch is captured from the Workflow
// tool's result, the poll runs only for a view with a subscriber, one status push carries status.tasks[i].workflow, the subagent route
// reads the run's agent file, and the watcher forgets the task when it ends. lib/workflow-watch.mjs itself is in workflow-watch.test.mjs.
process.env.CHAT_SCOPE = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';
import { fakeQuery } from './fake-query.mjs';

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 5000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) assert.fail(`timed out waiting for ${what}`); await tick(10); } };
const RUN = 'wf_wire0001-a1', AGENT = 'agwire01';
const line = (o) => JSON.stringify(o) + '\n';

async function setup() {
	const dir = mkdtempSync(path.join(tmpdir(), 'wfwire-'));
	const sessions = {};
	const store = { data: { sessions, unpinnedAt: 1 }, session: (id) => sessions[id] || null, upsertSession(id, p) { sessions[id] = { ...(sessions[id] || {}), ...p }; }, saveSoon() {}, flush() {} };
	const fake = fakeQuery();
	const mgr = new ChatManager({ store, dataDir: dir, query: fake.query, startup: fake.startup });
	const v = await mgr.create({ cwd: dir });
	const events = []; v.taps.add((e) => events.push(e));
	const live = await mgr.wake(v);
	// a run under the session's own folder, found through the path memo (the poll never scans directories)
	const file = path.join(dir, `${v.id}.jsonl`), runDir = path.join(dir, v.id, 'subagents', 'workflows', RUN);
	mkdirSync(runDir, { recursive: true }); writeFileSync(file, '');
	writeFileSync(path.join(runDir, 'journal.jsonl'), line({ type: 'started', key: 'k1', agentId: AGENT, label: 'impl', phase: 'Plan' }));
	writeFileSync(path.join(runDir, `agent-${AGENT}.jsonl`), line({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'do it' } }) + line({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }] } }));
	mgr.pathMemo = new Map([[v.id, file]]);
	const res = { writableEnded: false, destroyed: false, writableLength: 0, write() {}, end() {} };
	return { mgr, v, live, q: fake.last, events, res, runDir, done: () => { live.ended = true; live.wake?.(); fake.last.end(); rmSync(dir, { recursive: true, force: true }); } };
}
const wfTask = { type: 'system', subtype: 'task_started', task_id: 'wf1', task_type: 'local_workflow', workflow_name: 'spec', description: 'spec', tool_use_id: 'tu1' };
const launched = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: `Workflow launched. Task ID: wf1\nTranscript dir: /nowhere\nRun ID: ${RUN}\n` }] } };
const statuses = (t) => t.events.filter((e) => e.t === 'status');

test('detail needs a subscriber; with one a single status push carries it; the subagent route reads the run; the task ending forgets it', async () => {
	const t = await setup();
	t.live.send('go', 'u1'); await tick();
	t.q.push(wfTask, launched); await tick();
	assert.equal(t.live.wfLaunch.get('tu1')?.run, RUN, 'the launch is captured from the tool result');

	await t.mgr.pollWorkflows();
	assert.equal(t.live.wfDetail.size, 0, 'no page subscribed: nothing is read');
	assert.equal(t.mgr.wfWatch.found.size, 0);

	t.v.subs.add(t.res);
	await until(() => !t.live.statusTimer, 'earlier status pushes to settle'); const before = statuses(t).length;
	await t.mgr.pollWorkflows();
	assert.equal(t.live.wfDetail.get('wf1')?.run, RUN);
	assert.equal(t.live.taskList()[0].workflow.agents[0].id, AGENT, 'status.tasks[0].workflow is the detail');
	assert.ok(t.live.statusTimer, 'a changed detail arms the status timer');
	await until(() => statuses(t).length > before, 'the status push');
	await until(() => !t.live.statusTimer, 'the timer to clear');
	assert.equal(statuses(t).length - before, 1, 'exactly one status push');
	await t.mgr.pollWorkflows();
	assert.equal(t.live.statusTimer, null, 'an unchanged poll arms no status timer');
	assert.equal(statuses(t).length - before, 1, 'an unchanged poll pushes nothing');

	const sub = await t.mgr.subagent(t.v, AGENT, RUN);
	assert.ok(sub.events.length >= 1, 'the run agent file is read'); assert.equal(sub.running, true);
	assert.equal((await t.mgr.subagent(t.v, AGENT, 'wf_nothere1-a1')).events.length, 0);

	t.q.push({ type: 'system', subtype: 'task_notification', task_id: 'wf1', status: 'completed', summary: 'done' }); await tick();
	await t.mgr.pollWorkflows();
	assert.equal(t.live.wfDetail.size, 0); assert.equal(t.mgr.wfWatch.found.size, 0); assert.equal(t.mgr.wfWatch.runs.size, 0);
	assert.equal(t.live.wfLaunch.size, 0, 'the captured launch goes with the task');
	t.done();
});

test('a workflow that ends with no page open is forgotten on the next poll', async () => {
	const t = await setup();
	t.live.send('go', 'u1'); await tick();
	t.q.push(wfTask, launched); await tick();
	t.v.subs.add(t.res); await t.mgr.pollWorkflows(); assert.equal(t.mgr.wfWatch.found.size, 1);
	t.v.subs.clear();
	t.q.push({ type: 'system', subtype: 'task_notification', task_id: 'wf1', status: 'completed', summary: 'done' }); await tick();
	await t.mgr.pollWorkflows();
	assert.equal(t.mgr.wfWatch.found.size, 0); assert.equal(t.mgr.wfWatch.runs.size, 0);
	t.done();
});
