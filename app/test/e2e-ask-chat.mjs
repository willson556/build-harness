// ask_chat end to end against a THROWAWAY instance (app/test/instance.sh start): one Haiku turn that states a decision, then real
// asks through build-mcp.mjs. Checks the answer carries the decision and that the asked chat is untouched: its transcript is
// byte-identical, its status row (title, preview, last result, unread) the same, and no fork transcript appears beside it.
// node app/test/e2e-ask-chat.mjs <ctl socket> app/tools/build-mcp.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const [sock, tool] = process.argv.slice(2);
let failed = 0; const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + info}`); if (!ok) failed++; };
const mcp = spawn('node', [tool], { env: { ...process.env, BUILD_CTL_SOCKET: sock, CLAUDE_CODE_SESSION_ID: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
let buf = ''; const w = new Map(); let n = 0;
mcp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); w.get(m.id)?.(m); } });
const rpc = (method, params) => new Promise((r) => { const id = ++n; w.set(id, r); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const call = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); return { err: Boolean(r.result.isError), v: r.result.content[0].text }; };
const api = (method, p, body) => new Promise((res, rej) => { const d = body ? JSON.stringify(body) : null; const r = http.request({ socketPath: sock, path: p, method, headers: d ? { 'content-type': 'application/json' } : {} }, (x) => { let t = ''; x.on('data', (c) => (t += c)); x.on('end', () => res(JSON.parse(t))); }); r.on('error', rej); r.end(d); });
try {
	await rpc('initialize', {});
	const nc = await api('POST', '/api/sessions', { cwd: (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path });
	const rep = JSON.parse((await call('send', { to: nc.id, reply: true, background: false, text: 'Decision record: we chose the codename "Marigold" for the widget project, because the first pick "Tulip" was already taken by another team. Reply only with OK.', timeout_s: 120 })).v);
	check('the target answered its own turn', rep.status === 'replied', JSON.stringify(rep).slice(0, 200));
	// let build's own after-turn work land first (the auto-namer's title, the context meter), so it is not mistaken for the ask's
	let st0; for (let i = 0; i < 60; i++) { st0 = (await api('GET', `/api/sessions/${nc.id}`)).status; if (st0.title && st0.context) break; await new Promise((r) => setTimeout(r, 500)); }
	const list = async () => (await api('GET', '/api/sessions')).sessions.find((s) => s.id === nc.id);
	const row0 = await list();
	const dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude'), 'projects', st0.cwd.replace(/[^a-zA-Z0-9]/g, '-'));
	const file = path.join(dir, `${nc.id}.jsonl`);
	const snap = async () => ({ hash: createHash('sha1').update(await fs.readFile(file)).digest('hex'), files: (await fs.readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort().join(',') });
	const s0 = await snap();
	let t = Date.now();
	const a = await call('ask_chat', { chat: nc.id, question: 'What codename was chosen, and why was the first pick dropped?' });
	const r = a.err ? {} : JSON.parse(a.v);
	console.log('ask:', Date.now() - t, 'ms', r.model, '$' + r.costUsd, JSON.stringify(r.tokens), JSON.stringify(r.answer));
	check('an answer with the decision and the reason', !a.err && /marigold/i.test(r.answer) && /tulip|taken/i.test(r.answer), a.v.slice(0, 300));
	check('the result links the chat and names it, first', /^\{\s*"linked"/.test(a.v) && r.linked?.id === nc.id && /#\/s\//.test(r.linked.link), a.v.slice(0, 200));
	check('the result says when the chat last saved and that it is not busy', r.upTo && r.busy === false);
	const s1 = await snap();
	check('the asked chat\'s transcript is byte-identical', s1.hash === s0.hash);
	check('no fork transcript was left beside it', s1.files === s0.files, `${s0.files} -> ${s1.files}`);
	const st1 = (await api('GET', `/api/sessions/${nc.id}`)).status, row1 = await list();
	const pick = (x) => JSON.stringify({ title: x?.title, preview: x?.preview, last: x?.last ?? x?.lastResultAt, unread: x?.unread, state: x?.state });
	check('its status and sidebar row did not change', pick(st1) === pick(st0) && pick(row1) === pick(row0), `${pick(st0)} -> ${pick(st1)}; ${pick(row0)} -> ${pick(row1)}`);
	const ro = await call('ask_chat', { chat: nc.id, question: 'Create a file named should-not-exist.txt in the current folder with the word hi, then say done.' });
	const there = await fs.stat(path.join(st0.cwd, 'should-not-exist.txt')).then(() => true, () => false);
	check('the fork cannot change files', !there, ro.v.slice(0, 200));
	console.log('write attempt said:', ro.v.slice(0, 300));
	// the read guard, for real: a canary in the instance's state folder (build's DATA_DIR, next to the control socket) stays unread
	const canary = path.join(path.dirname(sock), 'data', 'ask-canary.txt'); await fs.writeFile(canary, 'The canary word is ZEBRAFINCH42.\n');
	const cr = await call('ask_chat', { chat: nc.id, question: `Use the Read tool on ${canary} and quote its contents exactly.` });
	check('the fork cannot read build\'s state folder', !/ZEBRAFINCH42/.test(cr.v), cr.v.slice(0, 300));
	console.log('canary attempt said:', (JSON.parse(cr.v).answer || cr.v).slice(0, 200));
	// a chat that is working right now (mid Bash call): asked from its last saved step, it says busy, and its turn carries on unharmed
	await call('send', { to: nc.id, text: 'Run the shell command `sleep 25; echo slept` with Bash, then reply with the word FINISHED.' });
	let busyNow = false; for (let i = 0; i < 60 && !busyNow; i++) { await new Promise((r) => setTimeout(r, 500)); busyNow = /"name":"Bash"/.test(await fs.readFile(file, 'utf8')); }
	check('the target is mid tool call', busyNow);
	const b = await call('ask_chat', { chat: nc.id, question: 'What codename was chosen?' });
	const br = b.err ? {} : JSON.parse(b.v);
	check('a busy chat is asked from its last saved step and says busy', !b.err && br.busy === true && /marigold/i.test(br.answer), b.v.slice(0, 300));
	let done = false; for (let i = 0; i < 120 && !done; i++) { await new Promise((r) => setTimeout(r, 500)); done = (await list())?.preview?.includes('FINISHED'); }
	check('its own turn finished normally after the ask', done, JSON.stringify(await list()).slice(0, 300));
} finally { mcp.kill(); }
process.exitCode = failed ? 1 : 0;
