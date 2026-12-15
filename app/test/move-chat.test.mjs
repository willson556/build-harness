// move_chat (Ben, 2026-11-19, task board: "Chats should be able to move their build project via a tool call"):
// 1) ChatManager.moveSoon/settleMove with a stand-in view and process (no server, no Claude): a busy chat (the caller itself)
//    moves when its work ends, never under a running process; an idle one at once; cancel; a failed move clears the plan;
//    the next message goes out after the move, in the new folder.
// 2) A throwaway instance and the MCP tool end to end: an idle chat's transcript moves to the new project with its "cwd" lines
//    rewritten, the side folder goes with it, and no memory folder is created or touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChatManager } from '../lib/chat.mjs';
import { pendingOf } from '../lib/pending-move.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

function setup({ working = true, bg = 0 } = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'movechat-'));
	const meta = {};
	const store = { data: { sessions: {}, unpinnedAt: 1 }, session: () => meta, upsertSession(_id, p) { Object.assign(meta, p); }, saveSoon() {} };
	const mgr = new ChatManager({ store, dataDir: dir });
	const notes = [], errors = [], moves = [], order = [];
	const v = { id: 'aaaaaaaa-1111-4222-8333-444444444444', cwd: path.join(dir, 'a'), account: 'personal', queued: [], starting: false,
		saveQueue() {}, pushStatus() {}, emit(e) { if (e.t === 'note') notes.push(e.text); if (e.t === 'error') errors.push(e.text); } };
	const live = { working, pending: new Map(), bgTasks: Array.from({ length: bg }, (_, i) => ({ id: String(i) })) };
	v.live = live; mgr.views.set(v.id, v);
	mgr.guard = () => {};
	// the real move() is covered by the instance test below; here: what it was asked, and that nothing ran under it
	mgr.move = async (_v, o) => { order.push('move'); assert.ok(mgr.movable(v), 'never moved under a busy process'); moves.push(o); store.upsertSession(v.id, { pendingMove: null, movedNote: 'moved' }); v.cwd = o.cwd; v.live = null; return { id: v.id, cwd: o.cwd, account: o.account, moved: true }; };
	let drained = 0; mgr.drain = () => { drained++; };
	return { mgr, v, live, meta, notes, errors, moves, order, dir, drained: () => drained, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a working chat (moving itself) is not moved during its turn; it moves once the turn ends, then the queue drains', async () => {
	const t = setup();
	const to = path.join(t.dir, 'b');
	const r = await t.mgr.moveSoon(t.v, { cwd: to, by: 'self' });
	assert.equal(r.pending, true); assert.equal(r.moved, false);
	assert.equal(t.moves.length, 0);
	assert.equal(t.meta.pendingMove.cwd, to); assert.equal(t.meta.pendingMove.by, 'self');
	assert.match(t.notes.at(-1), /moves to .*b when its current work ends/);
	assert.equal(t.mgr.settleMove(t.v), null, 'still working: nothing happens');
	t.live.working = false; // the turn's result
	const m = await t.mgr.settleMove(t.v);
	assert.equal(m.moved, true);
	assert.deepEqual(t.moves, [{ cwd: to, account: 'personal', by: 'self', queued: true }]);
	assert.equal(t.meta.pendingMove, null);
	assert.equal(t.drained(), 1);
	assert.match(t.notes.at(-1), /^Moved this chat from .*a to .*b\.$/);
	t.done();
});

test('background work holds a planned move until it ends', async () => {
	const t = setup({ working: false, bg: 1 });
	assert.equal((await t.mgr.moveSoon(t.v, { cwd: path.join(t.dir, 'b') })).pending, true);
	assert.equal(t.mgr.settleMove(t.v), null);
	t.live.bgTasks = [];
	assert.equal((await t.mgr.settleMove(t.v)).moved, true);
	t.done();
});

test('an idle chat moves at once; the same place is no move', async () => {
	const t = setup({ working: false });
	const same = await t.mgr.moveSoon(t.v, { cwd: t.v.cwd });
	assert.equal(same.moved, false); assert.ok(!same.pending); assert.equal(t.moves.length, 0);
	const r = await t.mgr.moveSoon(t.v, { cwd: path.join(t.dir, 'b'), by: 'chat' });
	assert.equal(r.moved, true); assert.equal(t.moves[0].by, 'chat');
	t.done();
});

test('cancel drops a planned move; an unknown account is refused before anything is planned', async () => {
	const t = setup();
	await t.mgr.moveSoon(t.v, { cwd: path.join(t.dir, 'b') });
	const c = await t.mgr.moveSoon(t.v, { cancel: true });
	assert.equal(c.cancelled, true); assert.equal(t.meta.pendingMove, null);
	t.live.working = false;
	assert.equal(t.mgr.settleMove(t.v), null);
	assert.equal((await t.mgr.moveSoon(t.v, { cancel: true })).cancelled, false);
	await assert.rejects(t.mgr.moveSoon(t.v, { account: 'nobody' }), /unknown account/);
	assert.ok(!t.meta.pendingMove);
	t.done();
});

test('a move that fails clears the plan, says so in the chat, and the chat stays where it was', async () => {
	const t = setup();
	const from = t.v.cwd;
	await t.mgr.moveSoon(t.v, { cwd: path.join(t.dir, 'b') });
	t.mgr.move = async () => { throw new Error('A conversation with this id is already there.'); };
	t.live.working = false;
	const r = await t.mgr.settleMove(t.v);
	assert.equal(r.moved, false);
	assert.equal(t.meta.pendingMove, null);
	assert.match(t.errors.at(-1), /planned move to .*b failed: A conversation/);
	assert.equal(t.v.cwd, from);
	assert.equal(t.v.moving, null);
	t.done();
});

test('the next message waits for a planned move and starts the process in the new folder', async () => {
	const t = setup({ working: false, bg: 1 });
	await t.mgr.moveSoon(t.v, { cwd: path.join(t.dir, 'b') }); // held by background work
	t.live.bgTasks = [];
	const sent = [];
	t.mgr.ensureLive = async (v) => { t.order.push(`live:${path.basename(v.cwd)}`); return { working: false, spoke: true, send: (c) => sent.push(c) }; };
	t.mgr.payerStale = () => false; t.mgr.promptStale = () => false;
	await t.mgr.deliver(t.v, { text: 'next', images: [] });
	assert.deepEqual(t.order, ['move', 'live:b']);
	// the move's note to Claude rides on that message
	assert.ok(sent[0].some((b) => b.text === 'moved'));
	t.done();
});

test('the page route queues too (2026-12-02): by user, replaced by a second move, dropped by a move to where it is, cancelled; the row and status drop the cache', async () => {
	const t = setup();
	const b = path.join(t.dir, 'b'), c = path.join(t.dir, 'c');
	t.mgr.listCache = { at: Date.now(), list: [] };
	const r = await t.mgr.moveSoon(t.v, { cwd: b, by: 'user' });
	assert.equal(r.pending, true); assert.equal(t.meta.pendingMove.by, 'user');
	assert.equal(t.mgr.listCache, null, 'the sidebar list is rebuilt with the plan');
	assert.deepEqual(pendingOf(t.meta.pendingMove), { project: 'b', cwd: b, account: 'personal' });
	assert.equal(pendingOf(null), null);
	assert.equal((await t.mgr.moveSoon(t.v, { cwd: c, by: 'user' })).pending, true);
	assert.equal(t.meta.pendingMove.cwd, c, 'a second move replaces the first');
	const same = await t.mgr.moveSoon(t.v, { cwd: t.v.cwd, by: 'user' });
	assert.equal(same.moved, false); assert.equal(same.cancelled, true); assert.equal(t.meta.pendingMove, null, 'back to where it is drops the plan');
	await t.mgr.moveSoon(t.v, { cwd: b, by: 'user' });
	assert.equal((await t.mgr.moveSoon(t.v, { cancel: true })).cancelled, true); assert.equal(t.meta.pendingMove, null);
	// waiting messages do not stop an idle chat's move any more
	t.live.working = false; t.v.queued = [{ text: 'later', images: [], files: [] }];
	assert.equal((await t.mgr.moveSoon(t.v, { cwd: b, by: 'user' })).moved, true);
	assert.equal(t.v.queued.length, 1, 'the queue is kept');
	t.done();
});

/* ---------- 2) end to end over the control socket ---------- */
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('move_chat over the socket: transcript and side folder move, cwd lines rewritten, memory untouched', async () => {
	const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-move-'); for (const d of ['data', 'scratch', 'claude', 'ws/alpha']) mkdirSync(`${D}/${d}`, { recursive: true });
	const SOCK = `${D}/ctl.sock`, PORT = await freePort();
	const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT']) delete env[k];
	env.ACCOUNTS = `personal:${D}/claude`;
	const srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: `${D}/ws`, RESTRICT_CWD: D, BUILD_CTL_SOCKET: SOCK, VOICE_NOTIFY: '0', BOARD_NOTIFY: '0', BOARD_TRIAGE: 'rules' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	const group = (sig) => { try { process.kill(-srv.pid, sig); } catch {} };
	let log = ''; srv.stdout.on('data', (c) => (log += c)); srv.stderr.on('data', (c) => (log += c));
	let mcp;
	try {
		await new Promise((r) => { const t = setTimeout(r, 10000); const f = () => { if (/control socket/.test(log) && /build on /.test(log)) { clearTimeout(t); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); f(); });
		const start = (sid) => {
			const p = spawn('node', [path.join(here, '../tools/build-mcp.mjs')], { env: { ...env, BUILD_CTL_SOCKET: SOCK, CLAUDE_CODE_SESSION_ID: sid, BUILD_PROGRESS: sid ? `${D}/p.jsonl` : '' }, stdio: ['pipe', 'pipe', 'inherit'] });
			let buf = ''; const waiting = new Map(); let nid = 0;
			p.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); } });
			const rpc = (method, params) => new Promise((res) => { const id = ++nid; waiting.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
			const call = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); const t = r.result.content[0].text; return { err: Boolean(r.result.isError), v: r.result.isError ? t : JSON.parse(t) }; };
			return { p, rpc, call };
		};
		mcp = start('');
		await mcp.rpc('initialize', {});
		assert.ok((await mcp.rpc('tools/list')).result.tools.some((t) => t.name === 'move_chat'));
		// an empty chat, straight over the socket (send, which replaced new_chat on 2026-12-11, always sends a first message)
		const nc = await new Promise((res, rej) => { const r = http.request({ socketPath: SOCK, path: '/api/sessions', method: 'POST', headers: { 'content-type': 'application/json' } }, (x) => { let t = ''; x.on('data', (c) => (t += c)); x.on('end', () => res(JSON.parse(t))); }); r.on('error', rej); r.end(JSON.stringify({ cwd: `${D}/scratch` })); });
		assert.ok(nc.id, JSON.stringify(nc));
		const id = nc.id, scratch = `${D}/scratch`, alpha = `${D}/ws/alpha`;
		const slug = (c) => c.replace(/[^a-zA-Z0-9]/g, '-');
		const srcDir = `${D}/claude/projects/${slug(scratch)}`; mkdirSync(`${srcDir}/${id}/subagents`, { recursive: true });
		writeFileSync(`${srcDir}/${id}.jsonl`, [{ type: 'user', cwd: scratch, sessionId: id, message: { role: 'user', content: 'hi' } }, { type: 'assistant', cwd: scratch, sessionId: id, message: { role: 'assistant', content: [{ type: 'text', text: `in ${scratch}` }] } }].map((l) => JSON.stringify(l)).join('\n') + '\n');
		writeFileSync(`${srcDir}/${id}/subagents/a.jsonl`, '{}\n');

		assert.match((await mcp.call('move_chat', { chat: id, project: 'nope' })).v, /no project "nope"/);
		assert.match((await mcp.call('move_chat', { chat: id })).v, /say where to/);
		assert.equal((await mcp.call('move_chat', { chat: id, cancel: true })).v.cancelled, undefined);
		const same = await mcp.call('move_chat', { chat: id, project: 'Scratch' });
		assert.ok(!same.err && !same.v.moved, JSON.stringify(same.v));

		const me = start(id); await me.rpc('initialize', {}); // the chat moving ITSELF (idle here, so at once)
		const r = await me.call('move_chat', { project: 'alpha' });
		me.p.kill();
		assert.ok(!r.err, r.v);
		assert.equal(r.v.moved, true); assert.equal(r.v.project, 'alpha');
		const dest = `${D}/claude/projects/${slug(alpha)}`;
		assert.ok(!existsSync(`${srcDir}/${id}.jsonl`));
		const lines = readFileSync(`${dest}/${id}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
		assert.deepEqual(lines.map((l) => l.cwd), [alpha, alpha]);
		assert.equal(lines[1].message.content[0].text, `in ${scratch}`, 'message text is history: left as it was');
		assert.ok(existsSync(`${dest}/${id}/subagents/a.jsonl`));
		for (const d of [srcDir, dest]) assert.ok(!readdirSync(d).includes('memory'), 'no memory folder made or moved');
		const st = await new Promise((res) => http.get({ socketPath: SOCK, path: `/api/sessions/${id}` }, (x) => { let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => res(JSON.parse(s))); }));
		assert.equal(st.project, 'alpha');

		// any folder (2026-11-30): a new name founds a workspace project, made on the way; it shows in the picker at once
		assert.match((await mcp.call('move_chat', { chat: id, project: 'alpha', folder: 'x' })).v, /not both/);
		assert.match((await mcp.call('move_chat', { chat: id, folder: '../out' })).v, /inside the workspace/);
		// a move that is refused makes no folder: an unknown account (checked after the folder was resolved), a place this instance may not run
		assert.ok((await mcp.call('move_chat', { chat: id, folder: 'ghost', account: 'nosuch' })).err);
		assert.ok(!existsSync(`${D}/ws/ghost`), 'refused move: no folder left behind');
		const outside = `${D}-outside-${process.pid}`;
		assert.match((await mcp.call('move_chat', { chat: id, folder: `${outside}/x` })).v, /only run sessions inside/);
		assert.ok(!existsSync(outside), 'a test instance makes nothing outside its folder');
		const nw = await mcp.call('move_chat', { chat: id, folder: 'newproj' });
		assert.ok(!nw.err, nw.v);
		assert.equal(nw.v.moved, true); assert.equal(nw.v.created, true); assert.equal(nw.v.project, 'newproj'); assert.equal(nw.v.folder, `${D}/ws/newproj`);
		assert.ok(existsSync(`${D}/claude/projects/${slug(`${D}/ws/newproj`)}/${id}.jsonl`));
		const pj = await new Promise((res) => http.get({ socketPath: SOCK, path: '/api/projects' }, (x) => { let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => res(JSON.parse(s))); }));
		assert.ok(pj.projects.some((p) => p.name === 'newproj' && p.path === `${D}/ws/newproj`), 'the new project is in the picker');
		assert.equal(pj.root, `${D}/ws`);
		// a full path anywhere (inside this instance's RESTRICT_CWD), nested and new
		const deep = `${D}/scratch/deep/sub`;
		const fp = await mcp.call('move_chat', { chat: id, folder: deep });
		assert.ok(!fp.err, fp.v); assert.equal(fp.v.folder, deep); assert.equal(fp.v.project, 'sub');
		assert.deepEqual(readFileSync(`${D}/claude/projects/${slug(deep)}/${id}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l).cwd), [deep, deep]);
		// the page's request (no `soon`): an idle chat moves at once, by the user; cancel with nothing planned is not an error
		const post = (body) => new Promise((res) => { const rq = http.request({ socketPath: SOCK, path: `/api/sessions/${id}/move`, method: 'POST', headers: { 'content-type': 'application/json' } }, (x) => { let o = ''; x.on('data', (c) => (o += c)); x.on('end', () => res({ status: x.statusCode, b: JSON.parse(o) })); }); rq.end(JSON.stringify(body)); });
		const pg = await post({ cwd: 'alpha' });
		assert.equal(pg.status, 200); assert.equal(pg.b.moved, true); assert.ok(!pg.b.pending); assert.equal(pg.b.project, 'alpha');
		assert.deepEqual(await post({ cancel: true }).then((x) => [x.status, x.b.cancelled]), [200, false]);
	} finally {
		mcp?.p.kill();
		if (srv.exitCode === null && srv.signalCode === null) await new Promise((r) => { srv.once('exit', r); group('SIGTERM'); setTimeout(r, 3000); });
		group('SIGKILL'); await new Promise((r) => setTimeout(r, 50));
		rmSync(D, { recursive: true, force: true });
	}
});
