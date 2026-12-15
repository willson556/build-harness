// A message from another chat (control socket, the buildctl default) that arrives while the target chat works: it must not
// wait behind the whole turn, and must not cut it either (Ben, 2026-11-19: "it should send it so
// that it sees it on next convenient running turn"). One real Haiku chat on a THROWAWAY instance.
// node app/test/e2e-midturn.mjs <base> <ctl socket> <scratch dir>
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const [base, sock, scratch] = process.argv.slice(2);
if (!base || !sock || !scratch) { console.error('usage: e2e-midturn.mjs <base> <ctl socket> <scratch dir>'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(M, p, b) {
	const r = await fetch(base + p, { method: M, headers: { 'content-type': 'application/json', origin: base }, body: b ? JSON.stringify(b) : undefined });
	const t = await r.text(); if (!r.ok) throw new Error(`${M} ${p}: ${r.status} ${t}`); return t ? JSON.parse(t) : {};
}
const ctl = (M, p, b) => new Promise((ok, no) => {
	const req = http.request({ socketPath: sock, path: p, method: M, headers: { 'content-type': 'application/json' } }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => (res.statusCode < 300 ? ok(JSON.parse(d || '{}')) : no(new Error(`${res.statusCode} ${d}`)))); });
	req.on('error', no); req.end(b ? JSON.stringify(b) : undefined);
});
const until = async (what, fn, ms = 120_000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + what); await sleep(300); } };
const transcript = (id) => { const dir = path.join(os.homedir(), '.claude/projects', scratch.replace(/[^A-Za-z0-9]/g, '-')); const f = path.join(dir, id + '.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };

let fail = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail++; };

const { id } = await api('POST', '/api/sessions', { cwd: scratch });
const W = (n) => `python3 -c "import time; time.sleep(${n})"`;
await api('POST', `/api/sessions/${id}/messages`, { text: `Run the shell command \`${W(20)}\` with the Bash tool (foreground, exactly that), then write one short sentence, then run \`${W(25)}\` the same way, then say "finished".` });
const usesOf = (ls) => ls.flatMap((m) => (Array.isArray(m.message?.content) ? m.message.content : [])).filter((b) => b.type === 'tool_use' && b.name === 'Bash');
await until('the first wait to start', async () => usesOf(transcript(id)).some((b) => /sleep\(20\)/.test(b.input?.command || '')), 90_000);
// a bare `when: interrupt` is what tool processes started before this change send: it must not cut either
const r = await ctl('POST', `/api/sessions/${id}/messages`, { when: 'interrupt', text: '[Message sent from another build chat via build tools]\nPREEMPT-PROBE: reply with the single word PROBED.' });
check(r.queued === false && !r.preempted, `went into the running turn, not queued: ${JSON.stringify(r)}`);
// a mid-turn message lands as a `queued_command` attachment next to the next tool result (or as a user line)
const seen = (m) => (m.type === 'user' || m.type === 'attachment') && JSON.stringify(m.message?.content || m.attachment || '').includes('PREEMPT-PROBE');
await until('the probe message', async () => transcript(id).some(seen), 40_000).catch(() => null);
await until('the turn to end', async () => { const s = (await api('GET', `/api/sessions/${id}`)).status; await sleep(3000); return s && s.state !== 'running' && !s.queued?.length; }, 150_000).catch(() => null);
const all = transcript(id); const flat = JSON.stringify(all.map((m) => m.message?.content || ''));
check(all.some(seen), 'the chat took it in');
check(!flat.includes('[Request interrupted'), 'the turn was not cut');
check(usesOf(all).some((b) => /sleep\(25\)/.test(b.input?.command || '')), 'the chat still did the rest of its own work (the second wait)');
const probedAt = all.findIndex((m) => m.type === 'assistant' && JSON.stringify(m.message?.content || '').includes('PROBED'));
const secondAt = all.findIndex((m) => m.type === 'assistant' && JSON.stringify(m.message?.content || '').includes('sleep(25)'));
check(probedAt >= 0 && (secondAt < 0 || probedAt <= secondAt), 'answered the probe at the next step, before its second wait');

// an ASK (send_message_with_reply) into a running turn: its reply is what the chat wrote after taking it in, not before
await api('POST', `/api/sessions/${id}/messages`, { text: 'Write the sentence "Starting the wait now." first, then run `python3 -c "import time; time.sleep(20)"` with the Bash tool, then write "Wait over."' });
await until('the wait to start', async () => { const ls = transcript(id); return ls.some((m) => Array.isArray(m.message?.content) && m.message.content.some((b) => b.type === 'tool_use' && /sleep\(20\)/.test(b.input?.command || ''))); }, 60_000);
const a = await ctl('POST', `/api/sessions/${id}/ask`, { text: 'What is 6 times 7? Answer with ASKANSWER followed by the number.' });
check(a.queued === false && a.ask, `ask went into the running turn: ${JSON.stringify(a)}`);
const early = await ctl('GET', `/api/sessions/${id}/reply?ask=${a.ask}&wait=0`);
check(early.status === 'working' && !early.reply, `before the CLI takes it in: working, no reply (${early.status})`);
let rep = early; for (let i = 0; i < 8 && !['replied', 'failed'].includes(rep.status); i++) rep = await ctl('GET', `/api/sessions/${id}/reply?ask=${a.ask}&wait=25`);
check(rep.status === 'replied' && /ASKANSWER\s*42/.test(rep.reply) && !/Starting the wait now/.test(rep.reply), `replied with the answer only: ${rep.status} ${JSON.stringify(rep.reply).slice(0, 200)}`);
console.log(fail ? `${fail} FAILED` : 'all ok', id);
process.exit(fail ? 1 : 0);
