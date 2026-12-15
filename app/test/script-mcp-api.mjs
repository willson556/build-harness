// node test/script-mcp-api.mjs <base> — tools.mcp through the real CLI, on a THROWAWAY instance (Haiku).
// Puts a stdio echo MCP server in the scratch folder's .mcp.json (enabled by its .claude/settings.local.json), switches
// the session to "ask first" (default), and has Claude call it from run_script: the call must come up as an Approve card
// in the middle of the script, run once approved, and its result must reach the script.
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const [BASE = 'http://127.0.0.1:3999'] = process.argv.slice(2);
const ECHO = fileURLToPath(new URL('./fixtures/echo-mcp.mjs', import.meta.url));
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${p} ${r.status} ${JSON.stringify(j)}`); return j; };
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const scratch = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path;
writeFileSync(path.join(scratch, '.mcp.json'), JSON.stringify({ mcpServers: { echo: { type: 'stdio', command: 'node', args: [ECHO] } } }));
mkdirSync(path.join(scratch, '.claude'), { recursive: true }); writeFileSync(path.join(scratch, '.claude/settings.local.json'), JSON.stringify({ enableAllProjectMcpServers: true }));
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { mode: 'default' });
const ctrl = new AbortController(); const evs = []; let approved = 0;
const r = await fetch(`${BASE}/api/sessions/${id}/events?after=0`, { signal: ctrl.signal });
const done = (async () => { const dec = new TextDecoder(); let buf = ''; try { for await (const c of r.body) { buf += dec.decode(c, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const d = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n'); buf = buf.slice(i + 2); if (!d) continue; const ev = JSON.parse(d); evs.push(ev);
	if (ev.t === 'permission') { console.log('card:', ev.tool, JSON.stringify(ev.input).slice(0, 80)); approved++; await api('POST', `/api/sessions/${id}/respond`, { reqId: ev.reqId, decision: 'allow' }); }
	if (ev.t === 'result') { ctrl.abort(); return; } } } } catch {} })();
await api('POST', `/api/sessions/${id}/messages`, { text: 'Call the mcp__build__run_script tool once. The script must do: const a = await tools.mcp("mcp__echo__shout", { text: "kestrel" }); print(a); — and nothing else. Then tell me exactly what it printed.' });
await Promise.race([done, new Promise((r) => setTimeout(r, 180_000))]); ctrl.abort();
const use = evs.flatMap((e) => (e.t === 'assistant' && !e.parent ? e.blocks : [])).find((b) => b.type === 'tool_use' && b.name === 'mcp__build__run_script');
check('Claude called run_script', Boolean(use));
const cards = evs.filter((e) => e.t === 'permission').map((e) => e.tool);
check('the MCP call asked first (card for mcp__echo__shout)', cards.includes('mcp__echo__shout'), cards.join(','));
const inner = evs.filter((e) => e.t === 'assistant' && e.parent === use?.id).map((e) => e.blocks[0].name);
check('nested step for the MCP call', inner.includes('mcp__echo__shout'), inner.join(','));
const res = evs.find((e) => e.t === 'tool_result' && e.id === use?.id);
check('script printed the tool result', /KESTREL/.test(res?.text || ''), res?.text?.slice(0, 100));
process.exit(failed ? 1 : 0);
