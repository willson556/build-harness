// get_chat_summary end to end against a THROWAWAY instance started with BUILD_CTL_SOCKET: one Haiku turn, then real summaries.
// node app/test/e2e-chat-summary.mjs <ctl socket> app/tools/build-mcp.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
const [sock, tool] = process.argv.slice(2);
const mcp = spawn('node', [tool], { env: { ...process.env, BUILD_CTL_SOCKET: sock, CLAUDE_CODE_SESSION_ID: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
let buf = ''; const w = new Map(); let n = 0;
mcp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); w.get(m.id)?.(m); } });
const rpc = (method, params) => new Promise((r) => { const id = ++n; w.set(id, r); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const call = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); return r.result.content[0].text; };
await rpc('initialize', {});
// an empty chat straight over the socket (send, which replaced new_chat on 2026-12-11, always sends a first message)
const api = (method, p, body) => new Promise((res, rej) => { const d = body ? JSON.stringify(body) : null; const r = http.request({ socketPath: sock, path: p, method, headers: d ? { 'content-type': 'application/json' } : {} }, (x) => { let t = ''; x.on('data', (c) => (t += c)); x.on('end', () => res(JSON.parse(t))); }); r.on('error', rej); r.end(d); });
const nc = await api('POST', '/api/sessions', { cwd: (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path });
console.log('chat', nc.id);
const rep = JSON.parse(await call('send', { to: nc.id, reply: true, background: false, text: 'We are planning a picnic. Pick three foods for it and say which one to buy first. No tools, answer in two lines.', timeout_s: 120 }));
console.log('reply:', rep.status, rep.reply);
let t = Date.now(); console.log('summary 1:', await call('get_chat_summary', { chat: nc.id }), Date.now() - t, 'ms');
t = Date.now(); console.log('summary 2 (cache):', JSON.parse(await call('get_chat_summary', { chat: nc.id })).cached, Date.now() - t, 'ms');
console.log('focused:', JSON.parse(await call('get_chat_summary', { chat: nc.id, focus: 'what to buy first' })).summary);
mcp.kill(); process.exit(0);
