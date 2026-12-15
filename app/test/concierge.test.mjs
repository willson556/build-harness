// Concierge: dispatch route + MCP tools + concierge chat setup, against a THROWAWAY instance (no Claude turn, no tokens),
// plus Board.submit/updates against a fake chat for the "started" path: `node app/test/concierge.test.mjs`
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };

/* ---- unit: Board with a fake chat ---- */
process.env.ACCOUNTS = 'personal:'; process.env.APP_LINKS = '0'; process.env.BOARD_TRIAGE = 'rules'; process.env.BOARD_NOTIFY = '0';
const { Board } = await import('../lib/board.mjs');
const { updateNote, findConcierge, CONCIERGE_NOTE } = await import('../lib/concierge.mjs');
const U = mkdtempSync((process.env.TMPDIR || '/tmp') + '/concierge-unit-');
const metas = {}, views = new Map(); let sent = [];
const chat = { views, working: () => 0, usage: async () => null, list: async () => [], mayRun: null, store: { upsertSession(id, m) { Object.assign(metas[id] ||= {}, m); }, session: (id) => metas[id] },
	view: async () => null, create: async ({ cwd }) => { const v = { id: 'aaaaaaaa-0000-4000-8000-000000000001', status: () => ({ state: 'idle', title: 't' }), live: null }; views.set(v.id, v); return v; },
	message: async (v, m) => { sent.push(m.text); } };
const board = new Board({ chat, dataDir: U, projects: () => [{ name: 'Home', path: '/h' }, { name: 'Scratch', path: '/s' }, { name: 'widget', path: '/w' }], origin: 'https://b' });
await board.load(); board.save = () => {};
let r = await board.submit({ text: 'fix the typo in widget' });
check('submit: a plain task starts a new chat', r.outcome === 'started' && r.newChat && r.chat === 'aaaaaaaa-0000-4000-8000-000000000001', JSON.stringify(r));
check('submit: the chat was told the new-branch/no-deploy rules', /new branch or worktree/.test(sent[0] || '') && /Do not push, deploy/.test(sent[0] || ''));
r = await board.submit({ text: 'buy 10 shares of NVDA' });
// every thought of his starts a conversation (Ben, 2026-11-17): a risky one starts too, and its chat asks him before that step
check('submit: risky words still start a chat', r.outcome === 'started', JSON.stringify(r));
check('submit: the risky chat is told to ask with a question card before that step', sent.length === 2 && /"buy"/.test(sent[1]) && /question card/.test(sent[1]), sent[1]);
const ups = board.updates(0);
check('updates: both cards listed and working', ups.length === 2 && ups.every((u) => u.state === 'working'), JSON.stringify(ups.map((u) => u.state)));
check('updates: since filters', board.updates(Date.now() + 1000).length === 0);
let fired = []; board.onUpdate = (c, k) => fired.push(k);
const card = board.data.cards.find((c) => c.session); metas[card.session] = { lastResultAt: Date.now() + 5, preview: 'All done' };
views.get(card.session).live = { state: () => 'idle', tasks: new Map() }; views.get(card.session).queued = [];
board.sync();
check('sync: a finished dispatched chat fires onUpdate and moves to review', fired.includes('finished') && card.col === 'review');
check('updateNote mentions title and result', /All done/.test(updateNote(board.updates(0).filter((u) => u.result))) );
// the result comes back to the concierge (Ben, 2026-12-08): the chat's closing message, not only the last line the board keeps
{
	const { finalAnswer, ANSWER_MAX } = await import('../lib/concierge.mjs');
	const A = (text, extra = {}) => ({ t: 'assistant', parent: null, blocks: [{ type: 'text', text }], ...extra });
	const tool = { t: 'assistant', parent: null, blocks: [{ type: 'text', text: 'Let me look at the file.' }, { type: 'tool_use', id: 'x' }] };
	const body = 'The report is saved in the CSB folder: it shows 2104 units passed BMS monitor communication tests, 98.7% first pass. '.repeat(3);
	const ev = [{ t: 'user', text: 'old ask' }, A('old answer'), { t: 'result' }, { t: 'user', text: 'make the report' }, A('Starting.'), tool, { t: 'tool_result', id: 'x', text: 'file text' }, A(body, { parent: 'sub' }), A(body), A('Done: wrote the CSB report'), { t: 'result' }];
	const ans = finalAnswer(ev);
	check('finalAnswer: the closing message, with its status line', ans.startsWith('The report is saved') && ans.endsWith('Done: wrote the CSB report'), ans.slice(0, 80));
	check('finalAnswer: no narration before the last tool step, no subagent text, no earlier turn', !/Let me look|Starting|old answer/.test(ans) && ans.split('The report is saved').length === 4);
	const short = finalAnswer([{ t: 'user', text: 'go' }, A('I read the logs and the cause is the NFS mount timing out at boot; fixed in fstab.'), tool, { t: 'tool_result', id: 'x' }, A('Done: fixed it'), { t: 'result' }]);
	check('finalAnswer: a bare status line reaches back past the tool step for the substance', /NFS mount/.test(short) && /Let me look/.test(short) && short.endsWith('Done: fixed it'), short);
	const long = finalAnswer([{ t: 'user', text: 'go' }, A('x'.repeat(5000) + ' END')]);
	check('finalAnswer: a long one keeps its end, capped', long.length === ANSWER_MAX && long.startsWith('…') && long.endsWith(' END'));
	check('finalAnswer: a failed or cut turn has no answer', finalAnswer([{ t: 'user', text: 'go' }, A('Looking into it.'), { t: 'result', isError: true }]) === '' && finalAnswer([{ t: 'user', text: 'go' }, A('Halfway.'), { t: 'result', preempted: true }]) === '');
	check('finalAnswer: a silent turn with no user event does not borrow the turn before', finalAnswer([{ t: 'user', text: 'go' }, A('Old answer.'), { t: 'result' }, tool, { t: 'tool_result', id: 'x' }, { t: 'result' }]) === 'Let me look at the file.');
	check('finalAnswer: nothing loaded, nothing said', finalAnswer(undefined) === '' && finalAnswer([{ t: 'user', text: 'hi' }]) === '');
	views.get(card.session).events = ev; metas[card.session].lastResultAt = card.finishedAt - 1; // the turn's result came before the board saw it end
	let row = board.updates(0).find((u) => u.card === card.id);
	check('updates: a finished card brings its chat\'s closing message', row?.answer === ans, JSON.stringify(row?.answer)?.slice(0, 80));
	const note = updateNote([row]);
	check('updateNote: carries the final answer, indented, and asks for the result itself', note.includes('Its final answer:\n    The report is saved') && /the result itself/.test(note) && !/Its reply began/.test(note));
	const st0 = views.get(card.session).status; views.get(card.session).status = () => ({ state: 'running' });
	check('updates: no answer while Ben carries on in the chat (a new turn running)', !board.updates(0).find((u) => u.card === card.id).answer);
	views.get(card.session).status = st0;
	metas[card.session].lastResultAt = card.finishedAt + 1000; // the chat has had a turn since: that answer is no longer this card's
	row = board.updates(0).find((u) => u.card === card.id);
	check('updates: no answer once the chat has moved on; the stored last line stays', !row.answer && row.result === 'All done' && /The last line of its reply: All done/.test(updateNote([row])));
	metas[card.session].lastResultAt = card.finishedAt - 1; delete views.get(card.session).events;
}
r = await board.submit({ text: 'typo' });
check('submit: a scrap with no actionable reading starts a chat that asks him first', r.outcome === 'started' && /could not tell exactly/.test(sent.at(-1)) && /question card/.test(sent.at(-1)), JSON.stringify(r));
chat.working = () => 99; chat.restartHeld = () => true; // no free slot: it waits in the Inbox and starts by itself
r = await board.submit({ text: 'update widget docs' });
check('submit: no free slot is waiting, not parked for a tap', r.outcome === 'waiting' && board.data.cards.find((c) => c.id === r.card).waiting === true, JSON.stringify(r));
chat.working = () => 0; chat.restartHeld = () => false; board.sync(); await new Promise((r) => setTimeout(r, 50));
check('a freed slot starts the waiting card by itself', board.data.cards.find((c) => c.id === r.card).col === 'doing', board.data.cards.find((c) => c.id === r.card).col);
/* ---- unit: the concierge is a prompt, not a tool set (Ben, 2026-11-19) ---- */
{
	const mod = await import('../lib/concierge.mjs');
	check('no concierge-only tool limits are left', !('CONCIERGE_DISALLOWED' in mod) && !('memoryWriteVerdict' in mod));
	check('its prompt does not assume voice', !/everything you say is read aloud/.test(CONCIERGE_NOTE) && /may be typing or talking/.test(CONCIERGE_NOTE));
	check('its prompt says to save memories itself', /saving something to memory/.test(CONCIERGE_NOTE) && /claude-shared/.test(CONCIERGE_NOTE));
}
/* ---- unit: the memory log ---- */
{
	const { MemLog, isMemoryPath } = await import('../lib/memlog.mjs');
	const { readFileSync, existsSync } = await import('node:fs');
	check('memory paths: notes, nested notes and the shared notes; not transcripts or other files', isMemoryPath('/h/.claude/projects/-h/memory/MEMORY.md') && isMemoryPath('/h/.claude-work/projects/-x/memory/sub/n.md') && isMemoryPath('/h/.config/claude-shared/CLAUDE.md') && !isMemoryPath('/h/.claude/projects/-h/abc.jsonl') && !isMemoryPath('/etc/passwd') && !isMemoryPath('memory/x.md') && !isMemoryPath(undefined));
	const L = mkdtempSync((process.env.TMPDIR || '/tmp') + '/memlog-'), f = `${L}/memory-log.jsonl`, ml = new MemLog(f, { max: 200 });
	ml.add({ kind: 'read', paths: ['/a'] }); ml.add({ kind: 'write', paths: ['/b'] });
	const rows = readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
	check('memory log appends one JSON line per event, timestamped', rows.length === 2 && rows[0].kind === 'read' && typeof rows[1].at === 'number');
	for (let i = 0; i < 5; i++) ml.add({ kind: 'read', paths: ['/x'.repeat(20)] });
	check('memory log rotates past its size cap', existsSync(`${f}.1`) && readFileSync(f, 'utf8').length < 400);
	new MemLog(null).add({ kind: 'read' }); // no file: a no-op, no throw
	rmSync(L, { recursive: true, force: true });
}
check('concierge prompt covers routing rules', /recent_updates/.test(CONCIERGE_NOTE) && /- send: every hand-off/.test(CONCIERGE_NOTE) && /to "auto"/.test(CONCIERGE_NOTE) && /track: true/.test(CONCIERGE_NOTE) && /reply: true/.test(CONCIERGE_NOTE) && /Real work/.test(CONCIERGE_NOTE));
check('concierge prompt names no removed tool', !/\b(dispatch|send_message|send_message_with_reply|new_chat):/.test(CONCIERGE_NOTE) && !/send_message|new_chat/.test(CONCIERGE_NOTE));
rmSync(U, { recursive: true, force: true });

/* ---- integration: throwaway server ---- */
/* ---- unit: quick thoughts straight to the concierge (Ben, 2026-11-19, task board) ---- */
{
	const { sendThought, THOUGHT_LEAD } = await import('../lib/concierge.mjs'); const { qtWrap } = await import('../public/js/injected.js');
	const sm = {}, sv = new Map(), got = [];
	const fc = { listCache: null, pingFeed() {}, store: { data: { sessions: sm }, upsertSession(id, m) { Object.assign(sm[id] ||= {}, m); } },
		create: async ({ cwd }) => { const v = { id: 'bbbbbbbb-0000-4000-8000-000000000001', cwd }; sv.set(v.id, v); sm[v.id] = { createdAt: Date.now() }; return v; },
		view: async (id) => sv.get(id) || null, message: async (v, m) => { got.push({ id: v.id, ...m }); return { queued: got.length > 1 }; } };
	let t = await sendThought(fc, { cwd: '/s', text: '  what time is it in Tokyo  ', account: 'work' });
	check('thought: creates the concierge chat and goes there', t.to === 'concierge' && t.created && t.session === 'bbbbbbbb-0000-4000-8000-000000000001' && t.url === '/#/s/bbbbbbbb-0000-4000-8000-000000000001' && sm[t.session].concierge && sv.get(t.session).cwd === '/s', JSON.stringify(t));
	check('thought: one message, lead line with the profile, then his words; its own turn', got.length === 1 && got[0].text === 'what time is it in Tokyo' && got[0].qt?.lead?.startsWith(THOUGHT_LEAD) && /profile work\]\nwhat time is it in Tokyo$/.test(qtWrap(got[0].qt, got[0].text)) && got[0].when === 'after', JSON.stringify(got[0]));
	t = await sendThought(fc, { cwd: '/s', text: 'remember the gate code is new' });
	check('thought: a second one reuses the chat, says when it is queued, no profile named', !t.created && t.queued && t.session === got[0].id && !/profile/.test(got[1].text.split('\n')[0]), JSON.stringify(t));
	let threw = null; try { await sendThought(fc, { cwd: '/s', text: '   ' }); } catch (e) { threw = e; }
	check('thought: empty text is a 400', threw?.status === 400 && got.length === 2);
	t = await sendThought(fc, { cwd: '/s', text: '', images: [{ mediaType: 'image/png', data: 'AA' }], files: [{ name: 'a.txt', mediaType: 'text/plain', data: 'QQ' }] });
	check('thought: files and pictures travel with it, and may stand without words', got.length === 3 && got[2].images.length === 1 && got[2].files[0].name === 'a.txt' && /\(attached\)$/.test(got[2].text));
	check('concierge note explains typed quick thoughts', CONCIERGE_NOTE.includes(THOUGHT_LEAD) && /send their words as they are to "auto"/.test(CONCIERGE_NOTE));
}

const D = mkdtempSync((process.env.TMPDIR || '/tmp') + '/build-test-conc-'); mkdirSync(`${D}/data`); mkdirSync(`${D}/scratch`); mkdirSync(`${D}/widget`); mkdirSync(`${D}/claude`);
// a deploy waiting to restart: the board's thoughts wait for a slot, so no real chat (and no Claude turn) starts here
writeFileSync(`${D}/data/restart-pending.json`, JSON.stringify({ until: Date.now() + 3600_000, by: 'test' }));
writeFileSync(`${D}/data/auth.json`, JSON.stringify({ passkeys: [{ id: 'fake', publicKey: '', counter: 0, transports: [], deviceName: 'x', createdAt: 1 }] }));
// a port the OS says is free now (a random pick from 9 collided when several worktrees ran the suite at once)
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const SOCK = `${D}/ctl.sock`, PORT = await freePort();
const env = { ...process.env }; for (const k of ['HOST', 'TRUSTED_PROXY', 'ALLOW_IPS', 'ORIGINS', 'PUSH_SUBJECT']) delete env[k];
const srv = spawn('node', [path.join(here, '../server.mjs')], { env: { ...env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: `${D}/data`, SCRATCH_DIR: `${D}/scratch`, PROJECTS_DIR: D, RESTRICT_CWD: D, BUILD_CTL_SOCKET: SOCK, LOCK_LOCAL: '1', VOICE_NOTIFY: '0', BOARD_TRIAGE: 'rules', BOARD_NOTIFY: '0', THOUGHT_CONCIERGE: '0', ACCOUNTS: `personal:${D}/claude` }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
// detached, so a Ctrl-C on the test no longer reaches the instance: kill its whole group however this process ends
const group = (sig) => { try { process.kill(-srv.pid, sig); } catch {} };
process.on('exit', () => group('SIGKILL'));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { group('SIGKILL'); process.exit(130); });
let log = ''; srv.stdout.on('data', (c) => (log += c)); srv.stderr.on('data', (c) => (log += c));
// ready as soon as both lines are out (event-driven, not a 100 ms poll); 10 s at most
await new Promise((r) => { const t = setTimeout(r, 10000); const f = () => { if (/control socket/.test(log) && /build on /.test(log)) { clearTimeout(t); srv.stdout.off('data', f); srv.stderr.off('data', f); r(); } }; srv.stdout.on('data', f); srv.stderr.on('data', f); srv.once('exit', r); f(); });
const raw = (opts, body) => new Promise((resolve) => { const q = http.request(opts, (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode, body: s })); }); q.on('error', (e) => resolve({ status: 0, body: e.code })); q.end(body); });
const sock = (p, method = 'GET', b) => raw({ socketPath: SOCK, path: p, method, headers: b ? { 'content-type': 'application/json' } : {} }, b && JSON.stringify(b));
try {
	console.log('-- dispatch route');
	check('dispatch not reachable over TCP', (await raw({ host: '127.0.0.1', port: PORT, path: '/api/board/dispatch', method: 'POST' }, '{}')).status === 401);
	check('empty text is a 400', (await sock('/api/board/dispatch', 'POST', { text: ' ' })).status === 400);
	// every thought would start a real chat, so the instance is held by a pending restart: each one waits for a slot
	let d = await sock('/api/board/dispatch', 'POST', { text: 'typo' }); let j = JSON.parse(d.body);
	check('unclear: waits to start (never parked for an answer), nothing started yet', d.status === 200 && j.outcome === 'waiting' && !j.chat, d.body.slice(0, 200));
	d = await sock('/api/board/dispatch', 'POST', { text: 'send an email to mom', hint: 'personal' }); j = JSON.parse(d.body);
	check('risky: waits to start too, not needs_ok', j.outcome === 'waiting', d.body.slice(0, 200));
	const up = JSON.parse((await sock('/api/board/updates?since=0')).body);
	check('updates route lists the dispatched cards', up.updates.length === 2 && up.now > 0);
	check('quick thought route: empty text is a 400', (await sock('/api/concierge/thought', 'POST', { text: '  ' })).status === 400);
	console.log('-- concierge chat');
	check('no concierge yet', JSON.parse((await sock('/api/concierge')).body).id === null);
	const c1 = await sock('/api/concierge', 'POST'); const a = JSON.parse(c1.body);
	check('created (201)', c1.status === 201 && a.created && /^[0-9a-f-]{36}$/.test(a.id), c1.body);
	const c2 = JSON.parse((await sock('/api/concierge', 'POST')).body);
	check('second open returns the same chat', !c2.created && c2.id === a.id);
	const row = JSON.parse((await sock('/api/sessions?scope=main')).body).sessions.find((s) => s.id === a.id);
	check('listed: pinned, concierge, titled, not in conversation mode', row && row.pinned && !row.convo && row.concierge && row.title === 'Concierge', JSON.stringify(row && { p: row.pinned, c: row.convo, t: row.title }));
	check('Sonnet by default (Ben, 2026-12-08)', row?.model === 'sonnet', row?.model);
	const st = JSON.parse((await sock(`/api/sessions/${a.id}`)).body).status;
	check('low effort by default', st.effort === 'low');
	console.log('-- MCP tools');
	const mcp = spawn('node', [path.join(here, '../tools/build-mcp.mjs')], { env: { ...env, BUILD_CTL_SOCKET: SOCK, CLAUDE_CODE_SESSION_ID: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
	let buf = ''; const waiting = new Map(); let nid = 0;
	mcp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); } });
	const rpc = (method, params) => new Promise((res) => { const id = ++nid; waiting.set(id, res); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
	const call = async (name, args) => { const r2 = await rpc('tools/call', { name, arguments: args }); const t = r2.result.content[0].text; return { err: Boolean(r2.result.isError), v: r2.result.isError ? t : JSON.parse(t) }; };
	await rpc('initialize', { protocolVersion: '2025-06-18' });
	const names = (await rpc('tools/list')).result.tools.map((t) => t.name);
	check('send + recent_updates listed, dispatch gone', names.includes('send') && names.includes('recent_updates') && !names.includes('dispatch'));
	const md = await call('send', { to: 'auto', text: 'delete my gmail account' });
	check('send to "auto": risky waits to start like any thought, tracked', md.v.outcome === 'waiting' && md.v.tracked === true && md.v.to === 'auto', JSON.stringify(md.v).slice(0, 200));
	check('send to "auto": empty text errors', (await call('send', { to: 'auto', text: '' })).err);
	const ru = await call('recent_updates', {});
	check('recent_updates tool', !ru.err && ru.v.updates.length === 3);
	check('recent_updates since=now is empty', (await call('recent_updates', { since: ru.v.now + 1 })).v.updates.length === 0);
	mcp.kill();
} finally {
	// the instance runs in its own process group, so its children (the model warm-up's claude, which writes into $D/claude)
	// go with it before $D is removed; signalCode: a server killed by a signal has exitCode null too
	if (srv.exitCode === null && srv.signalCode === null) await new Promise((r) => { srv.once('exit', r); group('SIGTERM'); setTimeout(r, 3000); });
	group('SIGKILL'); await new Promise((r) => setTimeout(r, 50));
	rmSync(D, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
