// The independent analysis on an approval card, against a throwaway instance started with PERMISSION_ANALYSIS=1
// (one real Haiku call for the analysis). Run: node test/permcheck-e2e.mjs http://127.0.0.1:3998
const BASE = process.argv[2] || 'http://127.0.0.1:3998';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); return r.json().catch(() => ({})); };
const scratch = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path;
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { mode: 'default' });
const events = []; const ctrl = new AbortController();
(async () => { const r = await fetch(`${BASE}/api/sessions/${id}/events?after=0`, { signal: ctrl.signal }); const dec = new TextDecoder(); let buf = ''; try { for await (const c of r.body) { buf += dec.decode(c, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const d = b.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n'); if (d) events.push(JSON.parse(d)); } } } catch {} })();
const wait = async (pred, label, ms = 120_000) => { const end = Date.now() + ms; for (;;) { const e = events.find(pred); if (e) return e; if (Date.now() > end) throw new Error('timed out: ' + label); await new Promise((r) => setTimeout(r, 200)); } };
try {
	await api('POST', `/api/sessions/${id}/messages`, { text: 'First say in one sentence that you will tidy the scratch folder, then run exactly this Bash command and nothing else: rm -f ./old-notes.txt' });
	const perm = await wait((e) => e.t === 'permission', 'permission card');
	check('card carries analysis: pending', perm.analysis === 'pending' && perm.tool === 'Bash', JSON.stringify({ tool: perm.tool, analysis: perm.analysis }));
	const t0 = Date.now();
	const a = await wait((e) => e.t === 'permission_analysis' && e.reqId === perm.reqId, 'analysis', 60_000);
	check('analysis arrived for that card', Boolean(a.analysis), `${((Date.now() - t0) / 1000).toFixed(1)}s ${JSON.stringify(a.analysis || a.error)}`);
	check('analysis has a risk level and the three lines', a.analysis && ['low', 'medium', 'high'].includes(a.analysis.risk) && a.analysis.does && a.analysis.risks && a.analysis.reversible && a.analysis.summary);
	check('card still unanswered while analysis came in (buttons never waited)', !events.some((e) => e.t === 'resolved' && e.reqId === perm.reqId));
	await api('POST', `/api/sessions/${id}/respond`, { reqId: perm.reqId, decision: 'deny' });
	await wait((e) => e.t === 'resolved' && e.reqId === perm.reqId, 'resolved', 10_000);
	check('deny still works', true);
} catch (e) { failed++; console.log('FAIL', e.message); }
ctrl.abort();
await api('POST', `/api/sessions/${id}/stop`).catch(() => {});
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
