// /btw end to end against a THROWAWAY instance (real claude, Haiku): a chat learns a word, a side question idle and one mid-turn
// both see it, the turn is not cut short, and nothing of the side questions reaches the transcript or the chat's event log.
// eval "$(app/test/instance.sh start)"; node app/test/e2e-btw.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const [BASE, D] = process.argv.slice(2);
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); return { status: r.status, ...j }; };
const state = async (id) => (await api('GET', `/api/sessions/${id}`)).status?.state;
const until = async (f, ms = 90_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 300)); } return false; };
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) process.exitCode = 1; };
const s = await api('POST', '/api/sessions', { cwd: path.join(D, 'scratch') });
ok(s.id, `chat ${s.id}`);
ok((await api('POST', `/api/sessions/${s.id}/btw`, { question: 'anything?' })).status === 409, 'a chat with nothing said yet: 409');
await api('POST', `/api/sessions/${s.id}/messages`, { text: 'My secret word is PAPAYA. Reply with just OK.' });
await until(async () => (await state(s.id)) === 'running', 10_000); ok(await until(async () => (await state(s.id)) === 'idle'), 'first turn done');
let t = Date.now(); const a = await api('POST', `/api/sessions/${s.id}/btw`, { question: 'What is my secret word? One word.' });
ok(a.status === 200 && /papaya/i.test(a.answer || ''), `idle side answer in ${Date.now() - t} ms: ${JSON.stringify(a.answer)}`);
await api('POST', `/api/sessions/${s.id}/messages`, { text: 'Run the bash command `sleep 8; echo done` and then tell me its output in one line.' });
ok(await until(async () => (await state(s.id)) === 'running', 10_000), 'second turn running');
await new Promise((r) => setTimeout(r, 2500));
t = Date.now(); const b = await api('POST', `/api/sessions/${s.id}/btw`, { question: 'And the secret word again, plus what you are doing right now?', history: [{ question: 'What is my secret word? One word.', response: a.answer }] });
const midState = await state(s.id);
ok(b.status === 200 && /papaya/i.test(b.answer || ''), `mid-turn side answer in ${Date.now() - t} ms: ${JSON.stringify((b.answer || b.error || '').slice(0, 160))}`);
ok(midState === 'running', `the turn still running after the side answer (${midState})`);
ok(await until(async () => (await state(s.id)) === 'idle'), 'second turn finished by itself');
const log = await api('GET', `/api/sessions/${s.id}/history?tail=1`).catch(() => ({}));
const proj = path.join(os.homedir(), '.claude/projects', path.join(D, 'scratch').replace(/[^A-Za-z0-9]/g, '-'));
const tr = readFileSync(path.join(proj, `${s.id}.jsonl`), 'utf8');
ok(/done/.test(tr) && !/what you are doing right now/i.test(tr) && !/One word\./.test(tr), 'transcript has the turn but no side question');
ok(!/One word\./.test(JSON.stringify(log)), 'event log has no side question');
console.log(readdirSync(proj).length, 'transcript file(s)');
