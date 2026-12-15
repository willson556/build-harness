// Lane 3 of the cjob migration: `build-job exec` for type = "claude" jobs (a fake claude, never the real one), and the archived job chats
// (lib/job-chats.mjs): the control-socket mark, the start-up catch-up, failed runs left visible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, chmodSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { execJob } from '../tools/build-job.mjs';
import { accountList, accountSpec } from '../lib/job-exec.mjs';
import { markJobChat, catchUpJobChats, pruneJobChats } from '../lib/job-chats.mjs';
import { accountOf } from '../lib/jobs-builtin.mjs';
import { parseAccounts } from '../lib/config.mjs';
import { claudeRun } from '../lib/runner.mjs';

const ACCTS = [{ name: 'personal', dir: null }, { name: 'work', dir: '/h/.claude-work' }];
function setup(toml, extra = '') {
	const root = mkdtempSync(path.join(os.tmpdir(), 'build-job-claude-test-'));
	const home = path.join(root, 'home'), jobsDir = path.join(root, 'jobs'), stateDir = path.join(root, 'state'), cwd = path.join(root, 'work');
	mkdirSync(home, { recursive: true }); mkdirSync(cwd); mkdirSync(path.join(jobsDir, 'cj'), { recursive: true });
	writeFileSync(path.join(jobsDir, 'cj/job.toml'), `type = "claude"\nrunner = "build"\nneeds_nas = false\ncwd = "${cwd}"\nprompt = "say hi"\n${toml}\n${extra}`);
	const calls = [], marks = [], msgs = [];
	// a fake claude: records its argv/env, answers with whatever reply(args, env) gives
	const claude = (reply) => async (args, o) => { calls.push({ args, env: o.env, cwd: o.cwd }); return reply(args, o); };
	const ok = (over = {}) => (args) => ({ code: 0, signal: null, stderr: '', timedOut: false, stdout: JSON.stringify({ result: 'all done\nline two', total_cost_usd: 0.12, num_turns: 3, session_id: args[args.indexOf('--session-id') + 1], is_error: false, ...over }) });
	const opts = (fake) => ({ home, paths: { jobsDir, stateDir, dataDir: root }, accounts: ACCTS, out: (m) => msgs.push(m), push: async () => {}, pokeFn: async () => {}, markFn: async (m) => { marks.push(m); }, claude: claude(fake) });
	const runs = () => { const d = path.join(stateDir, 'cj/runs'); return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(path.join(d, f), 'utf8'))) : []; };
	return { root, cwd, stateDir, calls, marks, msgs, opts, ok, runs, done: () => rmSync(root, { recursive: true, force: true }) };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('an ok claude run: cjob\'s flags, a fresh --session-id, the record, and its chat is marked', async () => {
	const t = setup('model = "opus"\nmax_turns = 7\nallowed_tools = ["Read", "Bash(git:*)"]\npermission_mode = "acceptEdits"');
	try {
		assert.equal(await execJob('cj', t.opts(t.ok())), 0);
		const [c] = t.calls, a = c.args;
		assert.deepEqual(a.slice(0, 5), ['-p', 'say hi', '--output-format', 'json', '--session-id']); assert.match(a[5], UUID);
		assert.deepEqual(a.slice(6), ['--model', 'opus', '--permission-mode', 'acceptEdits', '--max-turns', '7', '--settings', '{"autoCompactWindow":433000}', '--allowedTools', 'Read', 'Bash(git:*)']);
		assert.equal(c.cwd, t.cwd); assert.equal(c.env.BUILD_JOB, 'cj'); assert.equal('CLAUDE_CONFIG_DIR' in c.env, false);
		const [r] = t.runs();
		assert.deepEqual([r.ok, r.rc, r.summary, r.cost_usd, r.turns, r.session_id, r.account, r.cwd], [true, 0, 'all done\nline two', 0.12, 3, a[5], 'personal', t.cwd]);
		assert.match(readFileSync(r.log, 'utf8'), /# \$ claude -p "say hi" --output-format json --session-id/);
		assert.deepEqual(t.marks.map((m) => ({ ...m, at: typeof m.at })), [{ session: a[5], account: 'personal', cwd: t.cwd, job: 'cj', at: 'number' }]);
	} finally { t.done(); }
});

test('defaults: sonnet, bypassPermissions, no --max-turns/--allowedTools', async () => {
	const t = setup('');
	try {
		await execJob('cj', t.opts(t.ok()));
		assert.deepEqual(t.calls[0].args.slice(6), ['--model', 'sonnet', '--permission-mode', 'bypassPermissions', '--settings', '{"autoCompactWindow":433000}']); // the default auto-compact point, 400k (lib/compaction.mjs)
	} finally { t.done(); }
});

test('the work account: env.CLAUDE_CONFIG_DIR maps to the profile, account = overrides, the folder is passed on', async () => {
	let t = setup('env = { CLAUDE_CONFIG_DIR = "/h/.claude-work", FOO = "bar" }');
	try {
		await execJob('cj', t.opts(t.ok()));
		assert.equal(t.calls[0].env.CLAUDE_CONFIG_DIR, '/h/.claude-work'); assert.equal(t.calls[0].env.FOO, 'bar');
		assert.equal(t.runs()[0].account, 'work'); assert.equal(t.marks[0].account, 'work');
	} finally { t.done(); }
	t = setup('account = "work"');
	try { await execJob('cj', t.opts(t.ok())); assert.equal(t.calls[0].env.CLAUDE_CONFIG_DIR, '/h/.claude-work'); } finally { t.done(); }
	t = setup('account = "personal"\nenv = { CLAUDE_CONFIG_DIR = "/h/.claude-work" }');
	try { await execJob('cj', t.opts(t.ok())); assert.equal('CLAUDE_CONFIG_DIR' in t.calls[0].env, false); assert.equal(t.runs()[0].account, 'personal'); } finally { t.done(); }
	t = setup('env = { CLAUDE_CONFIG_DIR = "/elsewhere" }');
	try { assert.equal(await execJob('cj', t.opts(t.ok())), 2); assert.equal(t.calls.length, 0); assert.match(t.runs()[0].summary, /not the folder of any build profile/); assert.deepEqual(t.marks, []); } finally { t.done(); }
});

test('accountOf and parseAccounts: the same mapping the server uses', () => {
	const home = '/home/u', ac = parseAccounts('personal:,work:~/.claude-work', home);
	assert.deepEqual(ac, [{ name: 'personal', dir: null }, { name: 'work', dir: '/home/u/.claude-work' }]);
	const from = { accounts: ['personal', 'work'], accountDirs: { personal: null, work: '/home/u/.claude-work' }, home };
	assert.equal(accountOf({ env: { CLAUDE_CONFIG_DIR: '~/.claude-work/' } }, from), 'work');
	assert.equal(accountOf({ env: { CLAUDE_CONFIG_DIR: '/home/u/.claude' } }, from), 'personal');
	assert.equal(accountOf({}, from), 'personal');
});

test('a failed run (is_error, or exit 1) is recorded with its session and is NOT marked', async () => {
	let t = setup('');
	try {
		assert.equal(await execJob('cj', t.opts(t.ok({ is_error: true, result: 'hit the turn limit' }))), 1);
		const [r] = t.runs(); assert.deepEqual([r.ok, r.rc, r.summary, r.account], [false, 1, 'hit the turn limit', 'personal']); assert.match(r.session_id, UUID);
		assert.deepEqual(t.marks, []);
	} finally { t.done(); }
	t = setup('');
	try {
		assert.equal(await execJob('cj', t.opts(() => ({ code: 2, stdout: 'not json\nboom', stderr: 'bad flag\n', timedOut: false }))), 2);
		assert.equal(t.runs()[0].summary, 'boom'); assert.deepEqual(t.marks, []);
	} finally { t.done(); }
});

test('a timeout is a failed "timed out" run, not marked; a missing claude is a failed run too', async () => {
	let t = setup('timeout = "1s"');
	try {
		assert.equal(await execJob('cj', t.opts(() => ({ code: null, signal: 'SIGTERM', stdout: '', stderr: '', timedOut: true }))), 124);
		const [r] = t.runs(); assert.deepEqual([r.ok, r.rc, r.summary], [false, 124, 'timed out after 1s']); assert.deepEqual(t.marks, []);
	} finally { t.done(); }
	t = setup('');
	try { await execJob('cj', t.opts(() => ({ code: null, stdout: '', stderr: '', error: new Error('spawn claude ENOENT') }))); assert.equal(t.runs()[0].summary, 'spawn claude ENOENT'); assert.deepEqual(t.marks, []); } finally { t.done(); }
});

test('claudeRun with a real fake `claude` on PATH: output, and a timeout ends the whole process group', async () => {
	const t = setup('');
	const bin = path.join(t.root, 'bin'); mkdirSync(bin);
	const fake = path.join(bin, 'claude');
	writeFileSync(fake, `#!/bin/sh\ncase "$2" in\n  hang) sleep 30 & echo $! > ${t.root}/child.pid; wait;;\n  *) echo '{"result":"hi","session_id":"x"}'; echo "$CLAUDE_CONFIG_DIR" >&2;;\nesac\n`); chmodSync(fake, 0o755);
	const env = { PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: '/cfg' };
	try {
		const ok = await claudeRun(['-p', 'go'], { cwd: t.root, env });
		assert.deepEqual([ok.code, ok.timedOut, ok.stdout.trim(), ok.stderr.trim()], [0, false, '{"result":"hi","session_id":"x"}', '/cfg']);
		const t0 = Date.now(), bad = await claudeRun(['-p', 'hang'], { cwd: t.root, env, timeout: 600, killGraceMs: 300 });
		assert.equal(bad.timedOut, true); assert.ok(Date.now() - t0 < 8000);
		const pid = Number(readFileSync(path.join(t.root, 'child.pid'), 'utf8'));
		await new Promise((r) => setTimeout(r, 300));
		assert.throws(() => process.kill(pid, 0), /ESRCH/); // the grandchild died with the group
		const miss = await claudeRun(['-p', 'x'], { cwd: t.root, env: { PATH: '/nonexistent' } });
		assert.equal(miss.error.code, 'ENOENT'); assert.equal(miss.code, null);
	} finally { t.done(); }
});

test('a wake job (session = ...) is refused with a clear message', async () => {
	const t = setup('session = "0b1c2d3e-0000-4000-8000-000000000000"');
	try {
		assert.equal(await execJob('cj', t.opts(t.ok())), 2); assert.equal(t.calls.length, 0);
		assert.match(t.runs()[0].summary, /session \(waking an existing chat\) is cjob-only/); assert.deepEqual(t.marks, []);
	} finally { t.done(); }
});

/* ---- archive marking ---- */
const fakeChat = () => { const sessions = {}, c = { sessions, invalid: 0, pings: 0, listCache: 1, listing: null, pingFeed() { c.pings++; }, store: { session: (id) => sessions[id], data: { sessions }, saveSoon() {}, upsertSession(id, p) { sessions[id] = Object.assign(sessions[id] || { createdAt: 1 }, p); return sessions[id]; } } }; return c; };
const SID = '11111111-2222-4333-8444-555555555555';

const found = async () => '/some/transcript.jsonl', none = async () => null;
const rej = (p, re) => assert.rejects(p, re);

test('markJobChat archives and tags origin job; idempotent; validates', async () => {
	const chat = fakeChat(), W = ['personal', 'work'];
	assert.equal(await markJobChat(chat, W, { session: SID, account: 'work', cwd: '/w', job: 'cj', at: 1234 }, { find: found }), true);
	assert.deepEqual(chat.sessions[SID], { createdAt: 1, origin: 'job', archived: true, account: 'work', cwd: '/w', jobName: 'cj', lastUserAt: 1234 });
	assert.equal(chat.listCache, null); assert.equal(chat.pings, 1);
	assert.equal(await markJobChat(chat, W, { session: SID, account: 'work' }, { find: found }), false);
	await rej(markJobChat(chat, W, { session: 'nope', account: 'work' }, { find: found }), /session id/);
	await rej(markJobChat(chat, W, { session: SID.replace('1', '2'), account: 'x' }, { find: found }), /unknown account/);
});

test('markJobChat never touches a chat in use, and needs the transcript under that account', async () => {
	const chat = fakeChat(), W = ['personal', 'work'], other = (n) => `99999999-2222-4333-8444-55555555555${n}`;
	for (const [n, meta] of [[1, { origin: 'build' }], [2, { title: 'mine' }], [3, { pinned: true }], [4, { lastUserAt: 5 }], [5, { account: 'personal', model: 'x' }]]) {
		chat.sessions[other(n)] = { ...meta };
		await rej(markJobChat(chat, W, { session: other(n), account: 'work' }, { find: found }), (e) => e.status === 409);
		assert.deepEqual(chat.sessions[other(n)], meta);
	}
	const bare = other(6); chat.sessions[bare] = { createdAt: 3, seenAt: 4 }; // a bare entry is taken
	assert.equal(await markJobChat(chat, W, { session: bare, account: 'work' }, { find: found }), true);
	const ghost = other(7);
	await rej(markJobChat(chat, W, { session: ghost, account: 'work' }, { find: none }), (e) => e.status === 404); assert.equal(chat.sessions[ghost], undefined);
	const seen = []; await markJobChat(chat, W, { session: other(8), account: 'work', cwd: '/w' }, { find: async (...a) => { seen.push(a); return '/t'; } }); assert.deepEqual(seen, [[other(8), '/w', 'work']]);
	await rej(markJobChat(chat, W, { session: other(9), account: 'work' }, { find: () => new Promise(() => {}), timeoutMs: 20 }), /no transcript/); // a stalled lookup is bounded
});

test('job chat store entries are pruned beyond the newest N per job, and only origin job of that job', async () => {
	const chat = fakeChat(), id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
	for (let i = 0; i < 6; i++) chat.sessions[id(i)] = { origin: 'job', jobName: 'cj', archived: true, lastUserAt: i };
	chat.sessions[id(50)] = { origin: 'job', jobName: 'other', lastUserAt: 0 }; chat.sessions[id(51)] = { origin: 'build', jobName: 'cj', lastUserAt: 0 }; chat.sessions[id(52)] = { title: 'x' }; chat.sessions[id(60)] = { origin: 'job', jobName: 'cj', lastUserAt: -1, title: 'renamed' }; chat.sessions[id(61)] = { origin: 'job', jobName: 'cj', lastUserAt: -2, pinned: true }; // his: kept
		assert.equal(await pruneJobChats(chat, 'cj', 4), 2);
	assert.deepEqual(Object.keys(chat.sessions).sort(), [2, 3, 4, 5, 50, 51, 52, 60, 61].map(id));
});

test('the default mark goes over the control socket (POST /api/jobs/chat-mark); build down is not an error', async () => {
	const t = setup(''); const sock = path.join(t.root, 'ctl.sock'); const got = [];
	const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { got.push([req.method, req.url, b ? JSON.parse(b) : null]); res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); }); });
	await new Promise((r) => srv.listen(sock, r));
	try {
		const o = { ...t.opts(t.ok()), ctlSocket: sock }; delete o.markFn;
		assert.equal(await execJob('cj', o), 0);
		const mark = got.find((g) => g[1] === '/api/jobs/chat-mark');
		assert.equal(mark?.[0], 'POST'); assert.deepEqual([mark[2].session, mark[2].account, mark[2].job], [t.runs()[0].session_id, 'personal', 'cj']);
		srv.close(); rmSync(sock, { force: true }); // build down: the run still ends ok
		assert.equal(await execJob('cj', o), 0);
	} finally { srv.close(); t.done(); }
});

test('start-up catch-up marks the ok claude runs build missed: newest few per job, recent only, never failed, skipped or cmd runs', async () => {
	const root = mkdtempSync(path.join(os.tmpdir(), 'build-catchup-test-')), chat = fakeChat(), now = Date.now();
	const put = (job, id, rec) => { const d = path.join(root, job, 'runs'); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, `${id}.json`), JSON.stringify(rec)); };
	const sid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, run = (n, over = {}) => ({ ok: true, rc: 0, start: (now - n * 3600_000) / 1000, session_id: sid(n), account: 'work', cwd: '/w', ...over });
	try {
		for (let i = 1; i <= 8; i++) put('cj', `2026120${i}-000000`, run(100 - i)); // 8 runs: only the newest 5 are read
		put('bad', '20261201-000000', run(1, { ok: false, rc: 1, session_id: sid(201) }));
		put('cmd', '20261201-000000', { ok: true, rc: 0, start: now / 1000, summary: 'x' }); // a cmd run: no session or account
		put('skip', '20261201-000000', run(3, { skipped: true, session_id: sid(202) }));
		put('old', '20261201-000000', run(30 * 24, { session_id: sid(203) }));
		put('known', '20261201-000000', run(2, { session_id: sid(204) })); chat.sessions[sid(204)] = { origin: 'build' };
		const find = async (i) => (i === sid(300) ? null : '/t'); put('ghost', '20261201-000000', run(3, { session_id: sid(300) })); // a record whose transcript is gone
		const n = await catchUpJobChats(chat, { stateDir: root, accounts: ['personal', 'work'], now, log: () => {}, find });
		assert.equal(n, 5); const ids = Object.keys(chat.sessions).filter((k) => chat.sessions[k].origin === 'job').sort();
		assert.deepEqual(ids, [92, 93, 94, 95, 96].map(sid)); assert.equal(chat.sessions[sid(96)].jobName, 'cj');
		assert.equal(await catchUpJobChats(chat, { stateDir: root, accounts: ['personal', 'work'], now, log: () => {}, find }), 0); // nothing twice
		assert.equal(chat.sessions[sid(300)], undefined); // no ghost row
		assert.equal(await catchUpJobChats(chat, { stateDir: path.join(root, 'nope'), accounts: ['work'] }), 0); // no folder
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test('accounts: ACCOUNTS plus the ones added in Settings (DATA_DIR/accounts.json), for the CLI and the unit', async () => {
	const root = mkdtempSync(path.join(os.tmpdir(), 'build-acct-test-'));
	try {
		assert.deepEqual(await accountList(root, { spec: 'personal:,work:~/.claude-work', home: '/h' }), [{ name: 'personal', dir: null }, { name: 'work', dir: '/h/.claude-work' }]); // no accounts.json
		writeFileSync(path.join(root, 'accounts.json'), JSON.stringify([{ name: 'play', dir: '/h/.claude-play' }, { name: 'work', dir: '/x' }, { nope: 1 }]));
		const l = await accountList(root, { spec: 'personal:,work:/h/.claude-work', home: '/h' });
		assert.deepEqual(l, [{ name: 'personal', dir: null }, { name: 'work', dir: '/h/.claude-work' }, { name: 'play', dir: '/h/.claude-play' }]);
		assert.equal(accountSpec(l), 'personal:,work:/h/.claude-work,play:/h/.claude-play');
		// a claude job on an account added in Settings runs in its folder (no opts.accounts: read from DATA_DIR like the CLI does)
		const t = setup('account = "play"'); const o = t.opts(t.ok()); delete o.accounts; o.paths = { ...o.paths, dataDir: root };
		try { assert.equal(await execJob('cj', o), 0); assert.equal(t.calls[0].env.CLAUDE_CONFIG_DIR, '/h/.claude-play'); assert.equal(t.runs()[0].account, 'play'); } finally { t.done(); }
	} finally { rmSync(root, { recursive: true, force: true }); }
});
