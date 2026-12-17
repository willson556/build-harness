// Stubbed-page check of the activity panel and the subagent sheet, no server: node test/activity-stub.mjs
// A status carries tasks (a background command, a subagent, a workflow, a foreground command), progress bars (with and without a
// total, done and failed) and wake rows; the header fold, the stop and wake-cancel buttons, the subagent sheet (its transcript, the
// message box), a task output sheet and the /context breakdown in the session sheet are driven and the requests recorded. Written on
// the single-file app.js and kept as the characterisation test while the panel moves out into public/js/activity.js.
import { launch, ctx, check, summary, waitFor, sleep } from './lib/browser.mjs';
import { installStub } from './page-stub.mjs';

const A = '11111111-2222-4333-8444-aaaaaaaaaaaa';
const now = Date.now();
const tasks = [
	{ id: 'bash1', type: 'local_bash', background: true, description: 'sleep 100', since: now - 5000, hasOutput: true },
	{ id: 'agent0001', type: 'local_agent', agent: 'Explore', background: true, description: 'Look around', since: now - 70000, toolUses: 3, tokens: 12345, lastTool: 'Read' },
	{ id: 'wf1', type: 'local_workflow', background: true, description: 'A workflow', since: now - 3990e3, summary: 'step two' },
	{ id: 'fg1', type: 'local_bash', background: false, description: 'foreground only', since: now },
];
const context = { percent: 42, used: 84000, max: 200000, categories: [{ id: 'system_prompt', name: 'System prompt', tokens: 3000 }, { id: 'messages', name: 'Messages', tokens: 81000 }, { id: 'mcp_tools_deferred', name: 'Deferred', tokens: 900, kind: 'deferred' }], memory: [{ path: '/home/x/CLAUDE.md', tokens: 500 }], mcp: [{ server: 'srv', name: 'tool', tokens: 70 }] };
const status = { id: A, cwd: '/tmp/smoke', epoch: 'ep1', awake: true, state: 'idle', bgTasks: tasks.slice(0, 3).map((t) => ({ ...t })), tasks: [], pending: [], queued: [], askIds: [], model: 'claude-haiku-4-5-20251001', chosen: null, mode: 'bypassPermissions', context, title: 'Act chat', since: null, activity: null };
const row = { id: A, cwd: '/tmp/smoke', account: 'personal', project: 'smoke', title: 'Act chat', firstPrompt: 'x', last: now, createdAt: now, state: 'asleep', bg: 0, asks: [], queued: 0, unread: false, pinned: false, origin: 'terminal', preview: '' };
const HELLO = { t: 'hello', version: 'test', epoch: 'ep1', reset: true, older: 0, status, partial: null, project: 'smoke', models: [] };
const EV = `/api/sessions/${A}/events`;
const bars = [
	{ id: 'main', label: 'Copying', n: 3, total: 10, frac: 0.3, eta: 40 },
	{ id: 'two', label: 'Nototal', n: 12345 },
	{ id: 'three', label: 'Fin', frac: 1, done: true, ok: true },
	{ id: 'four', label: 'Broke', frac: 0.5, done: true, ok: false },
	{ id: 'five', frac: 0.2, eta: 4000 },
];
const wakes = [{ id: 'aaaaaaaa', label: 'after the next restart', due: now + 3600e3 }, { id: 'bbbbbbbb', label: 'later', due: now + 3 * 86400e3 }];
const subEvents = { events: [
	{ t: 'user', text: 'Please explore the tree' },
	{ t: 'assistant', blocks: [{ type: 'thinking', text: 'hmm let me think' }, { type: 'text', text: 'Looking now' }, { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls /tmp' } }, { type: 'tool_use', id: 'tu2', name: 'Read', input: { file_path: '/tmp/a' } }] },
	{ t: 'tool_result', id: 'tu1', text: 'file-one\nfile-two' },
	{ t: 'user', text: 'a follow-up message' },
], running: true };

const OUT_RUNNING = { text: 'line one\nline two', running: true }, SUM_WAITING = { summary: { state: 'waiting', doing: 'Sleeping for 300 seconds', waitingOn: 'the timer', eta: 'about 4 min' }, at: now, model: 'haiku', running: true };
let base = now, outNow = OUT_RUNNING, sumNow = SUM_WAITING; // the output sheet's answers, changed mid-test (a task that ends)
const browser = await launch();
try {
	for (const kind of ['desktop', 'phone']) {
		{ const d = Date.now() - base; base += d; for (const t of [...tasks, ...status.bgTasks]) t.since += d; } // ages as the test expects them, however long the layout before took
		const page = await (await ctx(browser, kind, { serviceWorkers: 'block' })).newPage();
		const stub = await installStub(page, {
			api: { 'GET /api/sessions': { sessions: [row] }, [`/api/sessions/${A}`]: { status }, [`/api/sessions/${A}/older`]: { events: [], older: 0 }, 'GET /api/board': { now, mode: 'ask', accounts: ['personal'], cards: [] }, 'GET /api/jobs': { jobs: [], week: {} }, '/api/accounts': { accounts: ['personal'], default: 'personal' }, 'GET /api/share': { enabled: false, links: [] }, 'GET /api/prompts': { max: { name: 80, segment: 20000 }, onLead: 'on', segments: [{ id: 's1', name: 'Be brief', text: 'Short.' }], kinds: [{ id: 'chat', name: 'Normal chats', desc: 'x', segments: ['s1'], lead: 'Hi' }] },
				[`/api/sessions/${A}/subagent`]: subEvents, [`/api/sessions/${A}/task-output`]: () => outNow, [`/api/sessions/${A}/task-summary`]: () => sumNow },
			streams: { '/api/feed': [{ t: 'version', version: 'test' }], [EV]: [HELLO, { t: 'user', uuid: 'u1', text: 'run it in the background' }, { t: 'assistant', uuid: 'a1', blocks: [{ type: 'tool_use', id: 'tuX', name: 'Bash', input: { command: 'sleep 300', description: 'a long sleep', run_in_background: true } }] }, { t: 'tool_result', id: 'tuX', text: 'Command running in background with ID: bX' }, { t: 'caughtup' }] },
		});
		const sent = (from) => stub.calls.slice(from).filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path} ${c.body || ''}`.trim());
		const mark = () => stub.calls.length;
		const n = (sel) => page.locator(sel).count();
		const text = (sel) => page.locator(sel).first().innerText().catch(() => '');
		const same = (name, from, want) => { const got = sent(from); check(`${kind}: ${name} sends ${JSON.stringify(want)}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got)); };
		let seq = 0;
		const paint = async (st) => { await stub.push(EV, { t: 'status', status: { ...status, ...st, id: A, since: ++seq } }); await sleep(200); };
		await page.goto(stub.url(`#/s/${A}`));
		await page.evaluate(() => localStorage.setItem('tasks-folded', '0'));
		await waitFor(async () => (await stub.streams()).some((u) => u.includes(EV)), { timeout: 8000 });
		await sleep(400);

		// ---- nothing running: the panel stays hidden
		await paint({ tasks: [], progress: [], wakes: [] });
		check(`${kind}: no tasks, bars or wakes: the panel is hidden and empty`, await page.evaluate(() => document.getElementById('bgbar').hidden && !document.getElementById('bgbar').children.length));

		// ---- tasks: foreground commands get no row; kinds, stats and ages show
		await paint({ tasks, progress: [], wakes: [] });
		check(`${kind}: three rows (the foreground command has none)`, (await n('#bgbar .trow')) === 3, String(await n('#bgbar .trow')));
		check(`${kind}: header counts and says the chat stays awake`, /3 running/.test(await text('#bgbar .thead')) && /3 background tasks finish/.test(await text('#bgbar .thead')), await text('#bgbar .thead'));
		const rows = await page.evaluate(() => [...document.querySelectorAll('#bgbar .trow')].map((r) => r.innerText.replace(/\s+/g, ' ')));
		check(`${kind}: kinds, agent name, stats`, /Command.*sleep 100/i.test(rows[0]) && /Explore.*Look around.*1m \d\ds/i.test(rows[1]) && /using Read · 3 tool uses · 12\.3k tokens/.test(rows[1]) && /Workflow.*A workflow.*1h 6m/i.test(rows[2]) && /step two/.test(rows[2]), JSON.stringify(rows));
		const tel0 = await text('#bgbar .trow:nth-child(2) .tel');
		/* wait for the next tick instead of a fixed sleep: a fixed 1.3 s spans only one tick when the paint lands late in a period */
		const tel1 = (await waitFor(async () => { const t = await text('#bgbar .trow:nth-child(2) .tel'); return t !== tel0 ? t : null; }, { timeout: 3000, every: 100 })) || tel0;
		check(`${kind}: the age ticks by itself`, /1m \d\ds/.test(tel1) && tel0 !== tel1, `${tel0} -> ${tel1}`);

		// ---- fold and unfold
		await page.locator('#bgbar .thead').click(); await sleep(150);
		check(`${kind}: the header folds the panel to one line`, (await n('#bgbar .trow')) === 0 && (await page.evaluate(() => localStorage.getItem('tasks-folded'))) === '1' && (await n('#bgbar.folded')) === 1);
		await page.locator('#bgbar .thead').click(); await sleep(150);
		check(`${kind}: and unfolds it`, (await n('#bgbar .trow')) === 3 && (await page.evaluate(() => localStorage.getItem('tasks-folded'))) === '0');

		// ---- stop
		let m = mark(); await page.locator('#bgbar .trow').nth(0).locator('.tstop').click(); await sleep(250);
		same('stopping a task', m, [`POST /api/sessions/${A}/stop-task {"taskId":"bash1"}`]);

		// ---- a task output sheet
		m = mark(); await page.locator('#bgbar .trow').nth(0).locator('.tmain').click(); await sleep(400);
		same('opening a task output', m, [`POST /api/sessions/${A}/task-output {"taskId":"bash1"}`, `POST /api/sessions/${A}/task-summary {"taskId":"bash1"}`]);
		check(`${kind}: the output sheet shows the text and title`, /line one/.test(await text('#sheet .outpre')) && /sleep 100/.test(await text('#sheet h2')));
		const sumText = await text('#sheet .tsum');
		check(`${kind}: an AI summary above the output: label, state, doing, waiting on, time left, who wrote it`, /AI summary/.test(sumText) && /Waiting/.test(await text('#sheet .tsum .ana-risk')) && /Sleeping for 300 seconds/.test(sumText) && /Waiting on: the timer/.test(sumText) && /Time left: about 4 min/.test(sumText) && /Written by Haiku[\s\S]*It can be wrong/.test(sumText), sumText);
		check(`${kind}: the summary sits above the raw output`, await page.evaluate(() => { const s = document.querySelector('#sheet .tsum'), p = document.querySelector('#sheet .outpre'); return Boolean(s && p && s.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING); }));
		m = mark(); await page.locator('#sheet .btn', { hasText: 'Refresh' }).click(); await sleep(250);
		same('Refresh', m, [`POST /api/sessions/${A}/task-output {"taskId":"bash1"}`, `POST /api/sessions/${A}/task-summary {"taskId":"bash1"}`]);
		m = mark(); await sleep(4400);
		same('the open sheet re-reads the output of a running task; the same output asks no new summary', m, [`POST /api/sessions/${A}/task-output {"taskId":"bash1"}`]);
		// the task ends within the 15 s hold after the last answer: the re-read sees it, holds, and asks once the hold ends
		outNow = { text: 'line one\nline two\nall done', running: false }; sumNow = { summary: { state: 'finished', doing: 'Slept and exited cleanly', waitingOn: '', eta: '' }, at: Date.now(), model: 'haiku', running: false };
		m = mark();
		const asked = await waitFor(() => stub.calls.slice(m).some((c) => c.path.endsWith('/task-summary')), { timeout: 16000, every: 200 });
		await sleep(300);
		check(`${kind}: a task that ends during the hold still gets its last summary`, asked && /Finished/.test(await text('#sheet .tsum .ana-risk')) && /Slept and exited cleanly/.test(await text('#sheet .tsum')) && !/Time left/.test(await text('#sheet .tsum')), await text('#sheet .tsum'));
		m = mark(); await sleep(4400);
		same('an ended task is not re-read', m, []);
		outNow = OUT_RUNNING; sumNow = { ...SUM_WAITING, at: Date.now() };
		await page.locator('#sheet .btn', { hasText: 'Close' }).click(); await sleep(250);
		check(`${kind}: Close hides the sheet`, await page.evaluate(() => document.getElementById('sheet').hidden));
		m = mark(); await sleep(4400);
		same('a closed sheet reads nothing more', m, []);

		// ---- the subagent sheet
		m = mark(); await page.locator('#bgbar .trow').nth(1).locator('.tmain').click(); await sleep(500);
		same('opening a subagent', m, [`POST /api/sessions/${A}/subagent {"agentId":"agent0001"}`]);
		check(`${kind}: its title, state, pinned task and transcript`, /Look around/.test(await text('#sheet h2')) && /Running/.test(await text('#sheet .subview > .sub')) && /Please explore/.test(await text('#sheet .subtask')) && /Looking now/.test(await text('#sheet .sublog')) && /hmm let me think/.test(await text('#sheet .subthink')) && /follow-up/.test(await text('#sheet .subu')), await text('#sheet'));
		check(`${kind}: the pinned task is visible`, await page.locator('#sheet .subtask').first().isVisible());
		check(`${kind}: two steps, one finished with its output, one running`, (await n('#sheet .substep')) === 2 && (await n('#sheet .substep.running')) === 1);
		await page.locator('#sheet .substep').first().locator('summary').click(); await sleep(100);
		check(`${kind}: a step opens to its command and result`, /ls \/tmp[\s\S]*file-two/.test(await text('#sheet .substep pre')));
		check(`${kind}: the message box shows while it runs`, await page.locator('#sheet .subsaybox').isVisible());
		m = mark(); await page.locator('#sheet .subsay').fill('Hello agent'); await page.locator('#sheet .subsaybox .btn').click(); await sleep(300);
		const got = sent(m);
		check(`${kind}: Send passes the words to the parent session`, got.length === 1 && got[0].startsWith(`POST /api/sessions/${A}/messages `) && /agent id agent0001/.test(got[0]) && /Hello agent/.test(got[0]) && /"when":"now"/.test(got[0]), JSON.stringify(got));
		check(`${kind}: the box empties and says it went`, (await page.locator('#sheet .subsay').inputValue()) === '' && /Sent to the main chat/.test(await text('#sheet .subsaybox .fontnote')));
		m = mark(); await page.locator('#sheet .subsay').fill('via keys'); await page.locator('#sheet .subsay').press('Control+Enter'); await sleep(300);
		check(`${kind}: Ctrl+Enter sends too`, sent(m).length === 1 && /via keys/.test(sent(m)[0]), JSON.stringify(sent(m)));
		await sleep(3400);
		check(`${kind}: the sheet refreshes every few seconds while it runs`, stub.calls.filter((c) => c.path.endsWith('/subagent')).length >= 2);
		await page.locator('.sheet-close').click(); await sleep(300);
		m = mark(); await sleep(3500);
		check(`${kind}: closing the sheet stops the refresh`, stub.calls.slice(m).filter((c) => c.path.endsWith('/subagent')).length === 0);

		// ---- the session sheet: context breakdown and the running-in-the-background list
		await page.locator('#titlebox').click(); await sleep(400);
		check(`${kind}: the context bar and its summary`, (await n('#sheet .ctxbar i')) === 2 && /42% used \(84k of 200k tokens\)/.test(await text('#sheet')), await text('#sheet'));
		await page.locator('#sheet .ctxd summary').click(); await sleep(100);
		const ctxt = await text('#sheet .ctxd');
		check(`${kind}: its details list categories, memory files, MCP tools`, /System prompt\s+3\.0k\s+1\.5%/.test(ctxt) && /Deferred\s+900\s+on use/.test(ctxt) && /~\/CLAUDE\.md/.test(ctxt) && /srv · tool/.test(ctxt), ctxt);
		check(`${kind}: the sheet lists the background tasks`, /Running in the background/i.test(await text('#sheet')) && (await n('#sheet .opt .pill-btn')) >= 5);
		m = mark(); await page.locator('#sheet .opt', { hasText: 'Look around' }).locator('.pill-btn', { hasText: 'Open' }).click(); await sleep(400);
		same('Open on a subagent in the session sheet', m, [`POST /api/sessions/${A}/subagent {"agentId":"agent0001"}`]);
		check(`${kind}: it opens the subagent sheet`, (await n('#sheet .subview')) === 1);
		await page.locator('.sheet-close').click(); await sleep(300);
		await page.locator('#titlebox').click(); await sleep(300);
		m = mark(); await page.locator('#sheet .opt', { hasText: 'sleep 100' }).locator('.pill-btn', { hasText: 'Output' }).click(); await sleep(400);
		same('Output on a command in the session sheet', m, [`POST /api/sessions/${A}/task-output {"taskId":"bash1"}`, `POST /api/sessions/${A}/task-summary {"taskId":"bash1"}`]);
		await page.locator('#sheet .btn', { hasText: 'Close' }).click(); await sleep(250);

		// ---- progress bars in every shape
		await paint({ tasks: [], progress: bars, wakes: [] });
		const pr = await page.evaluate(() => [...document.querySelectorAll('#bgbar .prow')].map((r) => ({ cls: r.className, now: r.getAttribute('aria-valuenow'), t: r.innerText.replace(/\s+/g, ' '), w: r.querySelector('.ptrack i').style.width })));
		check(`${kind}: five bars; the header counts them`, pr.length === 5 && /5 progress bars/.test(await text('#bgbar .thead')), JSON.stringify(pr));
		check(`${kind}: a bar with a total shows n / total, percent, eta`, /Copying 3 \/ 10 · 30% · 40 s left/.test(pr[0].t) && pr[0].now === '30' && pr[0].w === '30%', pr[0].t);
		check(`${kind}: a bar with no total shows the count (12.3k) and no width`, /Nototal 12\.3k$/.test(pr[1].t) && /unknown/.test(pr[1].cls) && pr[1].now === null && pr[1].w === '', JSON.stringify(pr[1]));
		check(`${kind}: done and failed bars`, /ok/.test(pr[2].cls) && /100% · done/.test(pr[2].t) && /bad/.test(pr[3].cls) && /50% · failed/.test(pr[3].t), JSON.stringify([pr[2], pr[3]]));
		check(`${kind}: no label falls back to the id, a long eta to minutes`, /^five 20% · 1 h 7 min left/.test(pr[4].t), pr[4].t);
		await paint({ tasks: [], progress: [bars[0]], wakes: [] });
		check(`${kind}: one bar: the header says Progress`, /Progress/.test(await text('#bgbar .thead')));
		await page.locator('#bgbar .thead').click(); await sleep(150);
		check(`${kind}: folded, the header keeps the bar's note and a mini bar`, /Copying 30%/.test(await text('#bgbar .thead')) && (await n('#bgbar .tmini')) === 1);
		await page.locator('#bgbar .thead').click(); await sleep(150);
		await paint({ tasks, progress: bars.slice(0, 2), wakes: [] });
		await page.locator('#bgbar .thead').click(); await sleep(150);
		check(`${kind}: folded with tasks: bar note with a count of the rest`, /Copying 30% \(\+1\)/.test(await text('#bgbar .thead')), await text('#bgbar .thead'));
		await page.locator('#bgbar .thead').click(); await sleep(150);

		// ---- wake rows
		await paint({ tasks: [], progress: [], wakes });
		check(`${kind}: wake rows alone: header, two rows, a clock`, /2 wake-ups/.test(await text('#bgbar .thead')) && (await n('#bgbar .wrow')) === 2 && (await n('#bgbar .tclock')) === 1);
		const dues = await page.evaluate(() => [...document.querySelectorAll('#bgbar .wdue')].map((e) => e.textContent));
		const sameDay0 = await page.evaluate((d) => new Date(d).toDateString() === new Date().toDateString(), wakes[0].due);
		check(`${kind}: "by HH:MM", with a date on a later day`, (sameDay0 ? /^by \d{1,2}[:.]\d\d/ : /^by \D+ \d+ /).test(dues[0]) && /^by \D+ \d+ /.test(dues[1]), JSON.stringify(dues));
		m = mark(); await page.locator('#bgbar .wrow').first().locator('.wx').click(); await sleep(300);
		same('cancelling a wake-up', m, [`DELETE /api/sessions/${A}/wakes/aaaaaaaa`]);
		await paint({ tasks, progress: bars.slice(0, 1), wakes });
		// ---- a background command whose step is in the chat: the row opens that step (app.R, setDetail)
		await paint({ tasks: [{ id: 'bX', type: 'local_bash', background: true, description: 'a long sleep', since: now - 2000, toolUseId: 'tuX' }], progress: [], wakes: [] });
		const srow = page.locator('#bgbar .trow').first();
		check(`${kind}: a command with a step in the chat has a tappable row`, /\btap\b/.test((await srow.getAttribute('class')) || '') && !(await srow.locator('.tmain').isDisabled()), String(await srow.getAttribute('class')));
		const expanded = () => page.evaluate(() => [...document.querySelectorAll('#log [aria-expanded]')].map((e) => e.getAttribute('aria-expanded')).join(','));
		const exp0 = await expanded();
		await srow.locator('.tmain').click(); await sleep(700);
		const exp1 = await expanded();
		check(`${kind}: tapping it opens the step in the chat`, /true/.test(exp1) && !/true/.test(exp0), `${exp0} -> ${exp1}`);
		await paint({ tasks, progress: bars.slice(0, 1), wakes });
		check(`${kind}: tasks, bars and wakes together`, (await n('#bgbar .trow')) === 3 && (await n('#bgbar .prow')) === 1 && (await n('#bgbar .wrow')) === 2 && !/null|undefined|NaN/.test(await text('#bgbar')));
		check(`${kind}: no console or page errors`, stub.errors.length === 0, stub.errors.slice(0, 3).join(' | '));
		await page.context().close();
	}
} catch (e) { check('threw', false, String(e.stack || e)); }
await browser.close();
summary();
