// The real-claude check for a Claude Code / Agent SDK bump (docs/research/2026-12-15-claude-version-currency.md; scripts/claude-bump.mjs
// runs it): the SDK's bundled claude through every path build starts it by, each with one real Haiku turn (well under a cent in all).
//   1. a build chat on a THROWAWAY instance: a Bash tool call through the permission hook, the reply, the transcript on disk, and the
//      SDK's getSessionMessages reading it back
//   2. query() straight from the SDK: the init message names the claude this SDK bundles, and the turn succeeds
//   3. query() through the Linux host runner (runner/build-runner on a temporary socket, --no-scope), as host mode does
// eval "$(app/test/instance.sh start)"; node app/test/e2e-claude-real.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query, getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { sdkClaudeVersion } from '../lib/claude-version.mjs';
import { runnerSpawner } from '../lib/runner.mjs';
import { claudeBin } from '../lib/login.mjs';

const [BASE, D] = process.argv.slice(2);
if (!BASE || !D) { console.error('usage: node e2e-claude-real.mjs BASE D (from app/test/instance.sh start)'); process.exitCode = 2; }
const HERE = path.dirname(fileURLToPath(import.meta.url));
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); return { status: r.status, ...j }; };
const state = async (id) => (await api('GET', `/api/sessions/${id}`)).status?.state;
const until = async (f, ms = 120_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 300)); } return false; };
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) process.exitCode = 1; };
const HAIKU = 'claude-haiku-4-5-20251001';

async function oneTurn(label, extra = {}) {
	const msgs = []; let init = null, result = null;
	try {
		for await (const m of query({ prompt: 'Reply with exactly: ok', options: { model: HAIKU, maxTurns: 1, cwd: os.tmpdir(), persistSession: false, settingSources: [], strictMcpConfig: true, ...extra } })) {
			msgs.push(m.type); if (m.type === 'system' && m.subtype === 'init') init = m; if (m.type === 'result') result = m;
		}
	} catch (e) { ok(false, `${label}: query() threw: ${e.message}`); return null; }
	ok(init, `${label}: init message`);
	ok(result && result.subtype === 'success' && /ok/i.test(result.result || ''), `${label}: turn succeeded (${result?.subtype}: ${JSON.stringify(String(result?.result || '').slice(0, 60))})`);
	return init;
}

const want = BASE && D ? await sdkClaudeVersion() : {};
if (BASE && D && !want.claude) ok(false, 'the SDK names its claude version');
else if (BASE && D) {
	console.log(`SDK ${want.sdk}, bundled claude ${want.claude}`);
	ok(true, 'the SDK names its claude version');

	// 1. a build chat
	const tag = `bump-${Math.random().toString(36).slice(2, 8)}`;
	const s = await api('POST', '/api/sessions', { cwd: path.join(D, 'scratch') });
	ok(s.id, `chat ${s.id}`);
	await api('POST', `/api/sessions/${s.id}/messages`, { text: `Run the bash command \`echo ${tag}\` and reply with only its output.` });
	await until(async () => (await state(s.id)) === 'running', 15_000);
	ok(await until(async () => (await state(s.id)) === 'idle'), 'chat turn finished');
	const proj = path.join(os.homedir(), '.claude/projects', path.join(D, 'scratch').replace(/[^A-Za-z0-9]/g, '-'));
	const file = path.join(proj, `${s.id}.jsonl`);
	const tr = existsSync(file) ? readFileSync(file, 'utf8') : '';
	ok(/"name":"Bash"/.test(tr) && tr.includes(tag), 'transcript has the Bash call and its output');
	ok(new RegExp(`"version":"${want.claude.replace(/\./g, '\\.')}"`).test(tr), `transcript written by claude ${want.claude}`);
	const replied = tr.split('\n').some((l) => { try { const j = JSON.parse(l); return j.type === 'assistant' && (j.message?.content || []).some((c) => c.type === 'text' && c.text.includes(tag)); } catch { return false; } });
	ok(replied, 'the reply after the tool call has the output');
	const back = await getSessionMessages(s.id, { dir: path.join(D, 'scratch') }).catch((e) => ({ error: e.message }));
	ok(Array.isArray(back) && back.length >= 2, `getSessionMessages reads it back (${Array.isArray(back) ? back.length : back.error} messages)`);

	// 2. query() directly
	const init = await oneTurn('query()');
	if (init) ok(!init.claude_code_version || init.claude_code_version === want.claude, `init names claude ${init.claude_code_version || '(no field)'}`);

	// 3. query() through the Linux host runner
	const T = mkdtempSync(path.join(os.tmpdir(), 'bump-runner-')), sock = path.join(T, 'sock');
	const r = spawn('python3', [path.join(HERE, '../../runner/build-runner'), '--socket', sock, '--claude-bin', claudeBin(), '--no-scope'], { stdio: ['ignore', 'ignore', 'pipe'] });
	let rlog = ''; r.stderr.on('data', (b) => { rlog += b; });
	if (await until(async () => existsSync(sock), 10_000)) {
		process.env.CLAUDE_RUNNER = sock;
		await oneTurn('runner', { spawnClaudeCodeProcess: runnerSpawner(null, { socket: sock }) });
		delete process.env.CLAUDE_RUNNER;
	} else ok(false, `runner did not start: ${rlog.slice(-300)}`);
	r.kill('SIGTERM'); await new Promise((res) => r.once('close', res)); rmSync(T, { recursive: true, force: true });
}
