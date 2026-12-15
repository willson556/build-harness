// node test/script-api.mjs <base> first|replay — run_script through the real chat API on a THROWAWAY instance (Haiku).
// `first`: Claude is asked to use run_script; checks the tool step, its nested calls and the answer, and saves the session id.
// `replay` (after restarting the instance): the history read back from disk carries the nested calls again (side file).
import { writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
const [BASE = 'http://127.0.0.1:3999', phase = 'first'] = process.argv.slice(2);
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${p} ${r.status} ${JSON.stringify(j)}`); return j; };
async function events(id, until, timeout = 180_000) {
	const ctrl = new AbortController(); const out = []; const t = setTimeout(() => ctrl.abort(), timeout);
	const r = await fetch(`${BASE}/api/sessions/${id}/events?after=0`, { signal: ctrl.signal }); const dec = new TextDecoder(); let buf = '';
	try { for await (const c of r.body) { buf += dec.decode(c, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const d = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n'); buf = buf.slice(i + 2); if (!d) continue; out.push(JSON.parse(d)); if (until(out)) { ctrl.abort(); break; } } } } catch {}
	clearTimeout(t); return out;
}
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const SAVE = '/tmp/script-api-session';
const nested = (evs, id) => evs.filter((e) => e.t === 'assistant' && e.parent === id);
const scriptUse = (evs) => evs.flatMap((e) => (e.t === 'assistant' && !e.parent ? e.blocks : [])).find((b) => b.type === 'tool_use' && b.name === 'mcp__build__run_script');

if (phase === 'first') {
	const scratch = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path;
	const { id } = await api('POST', '/api/sessions', { cwd: scratch });
	const dir = path.join(scratch); for (const [n, k] of [['one.txt', 3], ['two.txt', 5], ['three.txt', 7]]) writeFileSync(path.join(dir, n), Array.from({ length: k }, (_, i) => `line ${i}`).join('\n') + '\n');
	await api('POST', `/api/sessions/${id}/messages`, { text: 'Use the mcp__build__run_script tool exactly once (no other tools): in the script, glob *.txt, read each file, count its lines, and print the total. Then reply with just the total as a number.' });
	const evs = await events(id, (es) => es.some((e) => e.t === 'result'));
	const use = scriptUse(evs);
	check('Claude called run_script', Boolean(use), use ? use.input.code.split('\n').length + ' lines of code' : '');
	const inner = use ? nested(evs, use.id) : [];
	check('nested calls were emitted live', inner.length >= 2, inner.map((e) => e.blocks[0].name).join(','));
	const res = evs.find((e) => e.t === 'tool_result' && e.id === use?.id);
	check('script result came back', res && !res.isError, res?.text?.slice(0, 120));
	const reply = evs.filter((e) => e.t === 'assistant' && !e.parent).flatMap((e) => e.blocks).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
	const printed = /^(\d+)/m.exec(res?.text || '')?.[1];
	check('answer matches what the script printed', printed && reply.includes(printed), `${printed} / ${reply.slice(0, 80)}`);
	writeFileSync(SAVE, JSON.stringify({ id, use: use?.id, n: inner.length }));
} else {
	const { id, use, n } = JSON.parse(readFileSync(SAVE, 'utf8'));
	const evs = await events(id, (es) => es.some((e) => e.t === 'hello') && es.filter((e) => e.t === 'result').length >= 1, 30_000);
	check('history has the script step', Boolean(scriptUse(evs)));
	check('nested calls replayed from the side file', nested(evs, use).length === n, `${nested(evs, use).length}/${n}`);
	console.log('session', id);
}
process.exit(failed ? 1 : 0);
