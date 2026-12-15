// A Windows host's Claude Code history in build (lib/host-history.mjs): a fake host .claude\projects with a chat whose cwd is
// C:\Users\you\code\app, mapped to <tmp>/ws. Starts its own throwaway instance (test/instance.sh) with HOST_PATH_MAP and
// HOST_CLAUDE_PROJECTS_MOUNT and checks: the chat is listed with the mapped folder and project; opening it gives a view in that folder;
// a new chat in a mapped folder the host has no folder for gets the host folder named by the Windows key, linked, on its first start.
//   node test/e2e-host-history.mjs
import { spawnSync } from 'node:child_process';
import { promises as fsp, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const APP = path.resolve(import.meta.dirname, '..');
const X = mkdtempSync(path.join(os.tmpdir(), 'build-test-hosthist-'));
const ID = '11111111-2222-4333-8444-5555555555aa';
const host = path.join(X, 'host'), ws = path.join(X, 'ws'), cfg = path.join(X, 'claude');
const line = (o) => JSON.stringify(o) + '\n';
await fsp.mkdir(path.join(host, 'C--Users-you-code-app'), { recursive: true });
await fsp.mkdir(path.join(ws, 'app'), { recursive: true }); await fsp.mkdir(path.join(ws, 'newproj'), { recursive: true }); await fsp.mkdir(cfg, { recursive: true });
const cwd = 'C:\\Users\\you\\code\\app';
await fsp.writeFile(path.join(host, 'C--Users-you-code-app', `${ID}.jsonl`),
	'{broken\n' +
	line({ type: 'user', message: { role: 'user', content: 'hello from the windows terminal' }, uuid: 'aaaaaaaa-0000-4000-8000-000000000001', parentUuid: null, sessionId: ID, cwd, timestamp: '2026-12-01T10:00:00.000Z', version: '2.1.0', entrypoint: 'cli', isSidechain: false, userType: 'external' }) +
	line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', model: 'x', id: 'm1', type: 'message', usage: { input_tokens: 1, output_tokens: 1 } }, uuid: 'aaaaaaaa-0000-4000-8000-000000000002', parentUuid: 'aaaaaaaa-0000-4000-8000-000000000001', sessionId: ID, cwd, timestamp: '2026-12-01T10:00:01.000Z', isSidechain: false, userType: 'external' }));

const start = spawnSync(path.join(APP, 'test/instance.sh'), ['start', `ACCOUNTS=personal:${cfg}`, `PROJECTS_DIR=${ws}`, `RESTRICT_CWD=${X}`, `HOST_PATH_MAP=C:\\Users\\you\\code=${ws}`, `HOST_CLAUDE_PROJECTS_MOUNT=${host}`, 'HOST_HISTORY_SCAN_MS=1000'], { encoding: 'utf8' });
if (start.status !== 0) { console.error(start.stderr); process.exitCode = 1; await fsp.rm(X, { recursive: true, force: true }); throw new Error('instance did not start'); }
const env = Object.fromEntries(start.stdout.trim().split('\n').map((l) => l.split('=')));
const BASE = env.BASE;
const api = async (p, opts = {}) => { const r = await fetch(BASE + p, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } }); const t = await r.text(); try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t }; } };
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 150)); } };

let ok = false;
try {
	const row = await until(async () => (await api('/api/sessions')).body.sessions?.find((s) => s.id === ID));
	assert.ok(row, 'the Windows chat is listed');
	assert.equal(row.cwd, path.join(ws, 'app'), 'shown in its mapped container folder');
	assert.equal(row.project, 'app');
	assert.match(row.title, /hello from the windows terminal/);
	assert.equal(await fsp.readlink(path.join(cfg, 'projects', path.join(ws, 'app').replace(/[^a-zA-Z0-9]/g, '-'))), path.join(host, 'C--Users-you-code-app'));
	const one = await api(`/api/sessions/${ID}`);
	assert.equal(one.status, 200); assert.equal((one.body.status || one.body).cwd, path.join(ws, 'app'), 'opened in the mapped folder');
	console.log('ok: Windows chat listed and opened in', row.cwd);

	const made = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd: path.join(ws, 'newproj') }) });
	assert.equal(made.status, 201, JSON.stringify(made.body));
	await api(`/api/sessions/${made.body.id}`, { method: 'PATCH', body: JSON.stringify({ convo: true }) }); // warm is for conversation mode
	const w = await api(`/api/voice/warm?session=${made.body.id}`, { method: 'POST', body: '{}' }); // starts its process (no turn): ensure() runs first
	assert.ok(w.status < 500, `warm: ${w.status} ${JSON.stringify(w.body)}`);
	const hostDir = path.join(host, 'C--Users-you-code-newproj');
	assert.ok(await until(() => fsp.stat(hostDir).then(() => true, () => false)), 'host folder named by the Windows key');
	assert.equal(await fsp.readlink(path.join(cfg, 'projects', path.join(ws, 'newproj').replace(/[^a-zA-Z0-9]/g, '-'))), hostDir);
	console.log('ok: a new chat in a mapped folder files under', path.basename(hostDir));
	ok = true;
} finally {
	spawnSync(path.join(APP, 'test/instance.sh'), ['stop', env.D], { stdio: 'inherit' });
	await fsp.rm(X, { recursive: true, force: true });
	if (!ok) process.exitCode = 1;
}
