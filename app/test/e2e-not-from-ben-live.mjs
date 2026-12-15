// build's own messages are tagged by the server, end to end on a throwaway instance with a real Haiku chat (Ben, 2026-12-11, task board:
// "for status update from build, show 'not from ben'"; public/js/injected.js, lib/injected-tag.mjs).
//   eval "$(app/test/instance.sh start)"; node app/test/e2e-not-from-ben-live.mjs "$BASE" "$D"
// 1. His typed message: no tag, the sidebar preview reads "You: …" while it is the last thing said.
// 2. A scheduled job's message through the control socket (cjob's wake jobs): the live event carries src "job", the session's meta records
//    it by the message's uuid, the transcript keeps the exact text Claude was sent, and the preview reads "Scheduled job: <name>".
// 3. A wake-up (lib/wakes.mjs, queued as build's own): the same with src "wake", through the queue.
import { readFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const [BASE, D] = process.argv.slice(2);
if (!BASE || !D) throw new Error('usage: e2e-not-from-ben-live.mjs BASE D');
const SOCK = path.join(D, 'ctl.sock');
let fails = 0;
const ok = (c, msg, detail = '') => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}${detail && !c ? '  · ' + detail : ''}`); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body) {
	const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
	const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${j.error || ''}`); return j;
}
// the control socket (what chats' build tools and cjob use): who.ctl on the server
const ctl = (method, p, body) => new Promise((resolve, reject) => {
	const data = body ? JSON.stringify(body) : '';
	const req = http.request({ socketPath: SOCK, path: p, method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
		let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch {} if (res.statusCode >= 400) reject(new Error(`${method} ${p}: ${res.statusCode} ${j.error || s}`)); else resolve(j); });
	}); req.on('error', reject); req.end(data);
});
const status = async (id) => (await api('GET', `/api/sessions/${id}`)).status;
async function until(what, fn, ms = 120_000) { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) { ok(false, `timed out: ${what}`); return null; } await sleep(700); } }
const metaOf = (id) => { try { const j = JSON.parse(readFileSync(path.join(D, 'data', 'meta.json'), 'utf8')); return (j.sessions || j)[id] || {}; } catch { return {}; } };
const transcript = (id, cwd) => { const f = path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
const idle = (id, after = 0) => until(`${id.slice(0, 8)} finished`, async () => { const s = await status(id); return s.state === 'idle' && !(s.queued || []).length && (metaOf(id).lastResultAt || 0) > after && s; });
// the chat's events as the page gets them (the SSE replay), up to "caughtup"
async function events(id) {
	const r = await fetch(`${BASE}/api/sessions/${id}/events`), rd = r.body.getReader(), dec = new TextDecoder(), out = []; let buf = '';
	try {
		for (;;) {
			const { value, done } = await rd.read(); if (done) return out;
			buf += dec.decode(value, { stream: true }); let i;
			while ((i = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2); const line = block.split('\n').find((l) => l.startsWith('data: ')); if (!line) continue; const ev = JSON.parse(line.slice(6)); if (ev.t === 'caughtup') return out; out.push(ev); }
		}
	} finally { rd.cancel().catch(() => {}); }
}
const preview = async (id) => (await api('POST', '/api/previews', { ids: [id] })).previews?.[id] ?? (await api('POST', '/api/previews', { ids: [id] }))[id];

const cwd = path.join(D, 'scratch');
const X = (await api('POST', '/api/sessions', { cwd })).id;
// 1. his own message
let before = 0;
await api('POST', `/api/sessions/${X}/messages`, { text: 'Reply with one word: ready' });
await idle(X); before = metaOf(X).lastResultAt || 0;
let evs = await events(X);
const mine = evs.find((e) => e.t === 'user');
ok(mine && !mine.src, 'his typed message carries no tag', JSON.stringify(mine));
// 2. a scheduled job through the control socket
const JOBTEXT = 'Reply with one word: noted';
await ctl('POST', `/api/sessions/${X}/ask`, { text: JOBTEXT, job: 'nightly-check' });
await idle(X, before); before = metaOf(X).lastResultAt || 0;
evs = await events(X);
const job = evs.filter((e) => e.t === 'user').at(-1);
ok(job?.src === 'job' && job.text.startsWith('[Scheduled job "nightly-check" (cjob) via build tools;'), 'the job\'s message: live event tagged "job", text as Claude got it', JSON.stringify(job));
const inj = metaOf(X).inj || {};
ok(job?.uuid && JSON.stringify(inj[job.uuid]) === '["job"]', 'the session\'s meta records it by uuid', JSON.stringify(inj));
const tr = transcript(X, cwd);
ok(tr.includes(JSON.stringify(job?.text || '-').slice(1, -1)), 'the transcript keeps the exact text Claude was sent (unchanged)');
// the preview: the job message is the last USER message; Claude replied after it, so check the server's preview of the user event directly too
const { userPreview } = await import('../lib/injected-tag.mjs');
ok(userPreview(job || {}) === 'Scheduled job: nightly-check', 'its preview line is "Scheduled job: nightly-check", not "You: …"', userPreview(job || {}));
// 3. a wake-up, queued as build's own message, fired now
const w = await ctl('POST', `/api/sessions/${X}/wakes`, { message: 'Reply with one word: awake', in_s: 3600 });
await ctl('POST', `/api/sessions/${X}/wakes/${w.id}/fire`, { note: 'the test fired it' });
await idle(X, before);
evs = await events(X);
const wk = evs.filter((e) => e.t === 'user').at(-1);
ok(wk?.src === 'wake' && wk.text.startsWith(`[Wake-up ${w.id} from build: the test fired it]`), 'the wake-up: live event tagged "wake"', JSON.stringify(wk));
ok(JSON.stringify((metaOf(X).inj || {})[wk?.uuid]) === '["wake"]', 'and recorded by uuid', JSON.stringify(metaOf(X).inj));
const p = await preview(X).catch((e) => String(e));
ok(typeof p === 'string' && !/^You: /.test(p), 'the sidebar preview never says "You" for it (Claude\'s reply or build\'s label)', p);
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails ? 1 : 0;
