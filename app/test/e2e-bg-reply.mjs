// send with reply: true (send_message_with_reply before 2026-12-11) in the background (the default inside a build chat) end to end against a THROWAWAY instance started with BUILD_CTL_SOCKET (Haiku):
// chat A (the caller) sends chat B a question in the background; the tool returns at once; B answers; build posts B's reply into
// A as a new message, which starts a turn there. Then get_reply {background: true} on a finished ask returns the reply directly.
// node app/test/e2e-bg-reply.mjs <ctl socket> app/tools/build-mcp.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
const [sock, tool] = process.argv.slice(2);
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const api = (method, p, body) => new Promise((res, rej) => { const d = body ? JSON.stringify(body) : null; const r = http.request({ socketPath: sock, path: p, method, headers: d ? { 'content-type': 'application/json' } : {} }, (x) => { let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => res(JSON.parse(s || '{}'))); }); r.on('error', rej); r.end(d); });
function mcpAs(session) {
	const mcp = spawn('node', [tool], { env: { ...process.env, BUILD_CTL_SOCKET: sock, CLAUDE_CODE_SESSION_ID: session, BUILD_PROGRESS: session ? `/tmp/e2e-bg-reply-${session}.jsonl` : '' }, stdio: ['pipe', 'pipe', 'inherit'] });
	let buf = ''; const w = new Map(); let n = 0;
	mcp.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); w.get(m.id)?.(m); } });
	const rpc = (method, params) => new Promise((r) => { const id = ++n; w.set(id, r); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
	return { rpc, kill: () => mcp.kill(), call: async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); const t = r.result.content[0].text; return r.result.isError ? { err: t } : JSON.parse(t); } };
}
// events of a chat over its SSE stream until `until(events)` or the deadline
const events = (id, until, ms) => new Promise((resolve) => {
	const ev = []; const r = http.request({ socketPath: sock, path: `/api/sessions/${id}/events`, method: 'GET' }, (x) => {
		let buf = ''; x.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2); const line = blk.split('\n').find((l) => l.startsWith('data: ')); if (line) { try { ev.push(JSON.parse(line.slice(6))); } catch {} } if (until(ev)) { r.destroy(); resolve(ev); } } });
	}); r.on('error', () => resolve(ev)); r.end(); setTimeout(() => { r.destroy(); resolve(ev); }, ms);
});
const plain = mcpAs('');
await plain.rpc('initialize', {});
// two empty chats straight over the socket (send, which replaced new_chat on 2026-12-11, always sends a first message)
const scratch = (await api('GET', '/api/projects')).projects.find((p) => p.name === 'Scratch').path;
const A = (await api('POST', '/api/sessions', { cwd: scratch })).id, B = (await api('POST', '/api/sessions', { cwd: scratch })).id;
console.log('A', A, 'B', B);
// A needs a first turn so it exists as a transcript
await api('POST', `/api/sessions/${A}/messages`, { text: 'Say only: ready. No tools.' });
await events(A, (ev) => ev.some((e) => e.t === 'result'), 90_000);
const asA = mcpAs(A); await asA.rpc('initialize', {});
const t0 = Date.now();
const r = await asA.call('send', { to: B, reply: true, text: 'What is 17 times 3? Answer with the number and the word PINEAPPLE. No tools.' }); // no background flag: the default
check('a send with no flag runs in the background: returns at once with status sent', r.status === 'sent' && r.background && /^[a-z0-9]{10}$/.test(r.ask) && Date.now() - t0 < 5000, JSON.stringify(r));
const evA = await events(A, (ev) => ev.some((e) => e.t === 'user' && /Background reply from build chat/.test(e.text || '')) && ev.filter((e) => e.t === 'result').length >= 2, 180_000);
const note = evA.find((e) => e.t === 'user' && /Background reply from build chat/.test(e.text || ''));
check('B\'s reply arrived in A as a new message', Boolean(note), note ? note.text.slice(0, 300) : 'none');
check('it carries B\'s whole answer', note && /51/.test(note.text) && /PINEAPPLE/i.test(note.text));
check('it names the ask and status replied', note && note.text.includes(`ask id ${r.ask}`) && /status: replied/.test(note.text));
check('A took it as a turn of its own', evA.filter((e) => e.t === 'result').length >= 2);
const g = await asA.call('get_reply', { chat: B, ask: r.ask, background: true });
check('get_reply background on a finished ask returns the reply directly', g.status === 'replied' && /51/.test(g.reply || ''), JSON.stringify(g).slice(0, 200));
// a caller that waits for the reply itself after all (plain get_reply) does not get it posted as well
const r2 = await asA.call('send', { to: B, reply: true, text: 'Say only the word MANGO. No tools.', background: true });
const g2 = await asA.call('get_reply', { chat: B, ask: r2.ask, timeout_s: 120 });
check('plain get_reply after a background send gets the reply', g2.status === 'replied' && /MANGO/i.test(g2.reply || ''), JSON.stringify(g2).slice(0, 160));
const later = await events(A, () => false, 12_000);
check('…and it is not posted into A as well', !later.some((e) => e.t === 'user' && (e.text || '').includes(`ask id ${r2.ask}`)));
// background: false keeps the old behaviour: the call waits and returns the reply itself
const w3 = await asA.call('send', { to: B, reply: true, text: 'Say only the word KIWI. No tools.', background: false, timeout_s: 120 });
check('background: false waits and returns the reply', w3.status === 'replied' && /KIWI/i.test(w3.reply || ''), JSON.stringify(w3).slice(0, 160));
const later3 = await events(A, () => false, 8_000);
check('…and nothing is posted into A for it', !later3.some((e) => e.t === 'user' && (e.text || '').includes(`ask id ${w3.ask}`)));
// a reply that narrates while it works (Ben, 2026-11-30: the card showed "I'll start from the newest master" as the reply): the note
// carries the narration and the final answer under their own markers, so the page shows only the final answer (lib/bgreply.mjs)
const r4 = await asA.call('send', { to: B, reply: true, text: 'Do exactly this, in order. 1) Write the sentence "NARRATE: I will check the year now." as text. 2) Run the Bash command `date +%Y`. 3) After the tool result, reply with one line: "FINAL: the year is <year>".' });
const evA4 = await events(A, (ev) => ev.some((e) => e.t === 'user' && (e.text || '').includes(`ask id ${r4.ask}`)), 240_000);
const n4 = evA4.find((e) => e.t === 'user' && (e.text || '').includes(`ask id ${r4.ask}`))?.text || '';
const split = /\n\[What it wrote while it worked, before its final answer \(\d+ characters\):\]\n([\s\S]*?)\n\[Its final answer:\]\n([\s\S]*)$/.exec(n4);
check('a narrated reply arrives with the narration and the final answer marked apart', Boolean(split), n4.slice(0, 400));
check('…the narration holds what it wrote before its tool call', split && /NARRATE/.test(split[1]) && !/FINAL:/.test(split[1]), split?.[1]);
check('…the final answer is only what it wrote after it', split && /FINAL: the year is 20\d\d/.test(split[2]) && !/NARRATE/.test(split[2]), split?.[2]);
plain.kill(); asA.kill();
console.log(failed ? `${failed} FAILED` : 'all ok'); process.exit(failed ? 1 : 0);
