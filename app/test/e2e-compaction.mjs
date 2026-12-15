// Where a chat auto-compacts (lib/compaction.mjs; task board 2026-12-13), end to end on a THROWAWAY instance with real turns (the instance's models):
// a Concierge chat starts on the one default (400k, which Haiku's 200k window caps at 167k), a change to 100k says "from the next turn" and the
// next message's process reports a 100k threshold; a wake-up and a follow are set, "Compact and keep a summary note" runs /compact after
// the turn with a note naming them, the row has its sizes and the compaction log a line; after it the wake-up still fires into the chat and
// Claude answers it, and the followed chat's update still reaches it.
// Usage: eval "$(app/test/instance.sh start)"; node app/test/e2e-compaction.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
const [base, D] = process.argv.slice(2);
if (!base || !D) { console.error('usage: e2e-compaction.mjs <base> <instance dir>'); process.exitCode = 2; throw new Error('usage'); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); const j = await r.json().catch(() => null); return { code: r.status, ...(j || {}) }; };
const ctl = (m, p, b) => new Promise((res, rej) => { const q = http.request({ socketPath: path.join(D, 'ctl.sock'), path: p, method: m, headers: { 'content-type': 'application/json' } }, (r) => { let s = ''; r.on('data', (d) => (s += d)); r.on('end', () => { try { res({ code: r.statusCode, ...JSON.parse(s || '{}') }); } catch { res({ code: r.statusCode }); } }); }); q.on('error', rej); q.end(b ? JSON.stringify(b) : undefined); });
async function events(id) {
	const ac = new AbortController(); const r = await fetch(`${base}/api/sessions/${id}/events`, { signal: ac.signal });
	const rd = r.body.getReader(); let buf = ''; const out = []; const end = Date.now() + 8000;
	while (Date.now() < end) {
		const { value, done } = await Promise.race([rd.read(), sleep(3000).then(() => ({ done: true }))]); if (done) break;
		buf += new TextDecoder().decode(value);
		let i; while ((i = buf.indexOf('\n\n')) >= 0) { const d = buf.slice(0, i).split('\n').find((l) => l.startsWith('data: ')); buf = buf.slice(i + 2); if (d) { try { out.push(JSON.parse(d.slice(6))); } catch {} } }
		if (out.some((e) => e.t === 'caughtup')) break;
	}
	ac.abort(); return out;
}
const status = async (id) => (await req('GET', `/api/sessions/${id}`)).status || {};
// a chat's turns: done when it is idle again with at least n results (and `also` holds)
async function turns(id, n, { also = () => true, ms = 240_000 } = {}) {
	const end = Date.now() + ms;
	for (;;) {
		await sleep(2000);
		const st = await status(id);
		if ((st.state === 'idle' || st.state === 'asleep') && !(st.queued || []).length) { const ev = await events(id); if (ev.filter((e) => e.t === 'result').length >= n && also(ev)) return ev; }
		if (Date.now() > end) { check(`chat ${id.slice(0, 8)} reached ${n} results`, false, st.state); return events(id); }
	}
}
const said = (ev) => ev.filter((e) => e.t === 'assistant').flatMap((e) => e.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

const C = (await req('POST', '/api/concierge')).id;
const cwd = (await req('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch')?.path;
const W = (await req('POST', '/api/sessions', { cwd })).id;
check('a concierge and a worker chat', Boolean(C && W));
let st = await status(C);
check('the Concierge starts on the one default, 400k', st.compact?.value === 400_000 && st.compact.source === 'default' && st.compact.dflt === 400_000 && st.compact.at === null, JSON.stringify(st.compact));
check('a worker chat on the same 400k', (await status(W)).compact?.value === 400_000);

await req('POST', `/api/sessions/${C}/messages`, { text: 'Automated test. Reply with exactly: ready' });
let ev = await turns(C, 1);
for (let i = 0; i < 15 && !(st = await status(C)).context?.threshold; i++) await sleep(1000); // the context figures follow the turn's end (Live.syncAfterTurn)
check('after a reply the context carries the CLI\'s own threshold: 400k compacts at 400k (167k on a model whose window is 200k)', [400_000, 167_000].includes(st.context?.threshold) && st.context.auto === true, JSON.stringify({ t: st.context?.threshold, max: st.context?.max }));
check('the running process is on 400k, nothing pending', st.compact?.running === 400_000 && st.compact.pending === false);

const bad = await req('PATCH', `/api/sessions/${C}`, { compactAt: '50k' });
check('a point under the floor is refused', bad.code === 400 && /At least 70k/.test(bad.error || ''), JSON.stringify(bad));
const p = await req('PATCH', `/api/sessions/${C}`, { compactAt: '100k' });
check('100k is stored and applies from the next turn', p.code === 200 && p.status?.compact?.at === 100_000 && p.status.compact.pending === true, JSON.stringify(p.status?.compact));

// what build keeps for the chat across a compaction: a wake-up and a follow
const wk = await req('POST', `/api/sessions/${C}/wakes`, { message: 'Automated test wake-up: reply with exactly: woke', when: { in_s: 3600 } });
check('a wake-up is set', wk.code === 201 && /^[0-9a-f]{8}$/.test(wk.id || ''), JSON.stringify(wk));
const fl = await ctl('POST', '/api/follows', { from: C, target: W, tool: 'manual', title: 'compaction test follow', follow: true, until: 'done' });
check('a follow on the worker chat', fl.code === 201 && fl.id, JSON.stringify(fl));

const cn = await req('POST', `/api/sessions/${C}/compact`, { note: true });
check('Compact and keep a summary note is accepted', cn.code === 202 && cn.note === true, JSON.stringify(cn));
ev = await turns(C, 2, { also: (e) => e.some((x) => x.t === 'compact' && x.text) });
const cmd = ev.filter((e) => e.t === 'user').map((e) => e.text || '').find((t) => t.startsWith('/compact'));
check('the /compact message carries the handoff instructions, the followed chat and the wake-up', Boolean(cmd) && /handoff note/.test(cmd) && cmd.includes(W) && cmd.includes(wk.id), (cmd || '').slice(0, 300));
const rows = ev.filter((e) => e.t === 'compact');
const sized = rows.find((e) => e.preTokens);
check('the compaction row has its sizes and the point', Boolean(sized) && sized.postTokens > 0 && sized.postTokens < sized.preTokens && sized.trigger === 'manual' && sized.point === 100_000, JSON.stringify(sized));
check('and the summary', rows.some((e) => e.text && e.text.length > 50));
st = await status(C);
check('the new process runs on 100k (the restart at that message): threshold 100k', st.compact?.running === 100_000 && st.compact.pending === false, JSON.stringify(st.compact));
const log = (await fs.readFile(path.join(D, 'data', 'compactions.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const lr = log.find((r) => r.id === C);
check('the compaction log has the line, with before/after and the kind', Boolean(lr) && lr.pre > 0 && lr.post > 0 && lr.kind === 'concierge' && lr.point === 100_000 && lr.trigger === 'manual', JSON.stringify(lr));
check('the wake-up and the follow are still there', (st.wakes || []).some((w) => w.id === wk.id) && (st.follows || []).some((f) => f.target === W && f.on), JSON.stringify({ w: st.wakes, f: (st.follows || []).map((f) => f.target) }));

// the wake-up still reaches the chat after the compaction, and Claude answers it
const fire = await req('POST', `/api/sessions/${C}/wakes/${wk.id}/fire`, { note: 'test' });
check('the wake-up fires', fire.code === 200, JSON.stringify(fire));
ev = await turns(C, 3);
check('after compaction the wake-up message arrives and Claude answers it', ev.some((e) => e.t === 'user' && /Wake-up/.test(e.text || '')) && /woke/i.test(said(ev.slice(ev.findLastIndex((e) => e.t === 'user')))), said(ev).slice(-200));
st = await status(C);
check('the context threshold after the restart is 100k', st.context?.threshold === 100_000, String(st.context?.threshold));

// the follow still works: the worker finishes a turn and its update reaches the concierge
await req('POST', `/api/sessions/${W}/messages`, { text: 'Automated test. Reply with exactly: done' });
await turns(W, 1);
const end = Date.now() + 90_000; let got = false;
while (!got && Date.now() < end) { await sleep(3000); const e2 = await events(C); got = e2.some((e) => e.t === 'follow' || (e.t === 'user' && (e.src === 'follow' || e.src === 'status'))) || ((await status(C)).follows || []).some((f) => f.target === W && f.last); }
check('the followed chat\'s update still reaches the Concierge after the compaction', got);

console.log(failed ? `${failed} FAILED` : 'all ok');
process.exitCode = failed ? 1 : 0;
