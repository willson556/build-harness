// Every chat has build's control tools and the concierge is only a prompt (Ben, 2026-11-19: "build control tools should be
// accessible from all chats. can we make the concierge just a prompt based difference?", "it should not assume that i'm on voice"),
// end to end with real (Haiku) turns against a THROWAWAY instance:
//  - the concierge starts out of conversation mode, with the Normal + Concierge prompt kinds, saves a memory note and reads it back;
//  - a normal chat calls a buildctl tool (list_chats) and its own memory use lands in the memory log (lib/memlog.mjs).
// Usage: eval "$(app/test/instance.sh start)"; node app/test/e2e-buildctl-memory.mjs "$D"; app/test/instance.sh stop "$D"
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { memoryDirOf } from '../lib/concierge.mjs';
const D = process.argv[2]; if (!D) { console.error('usage: e2e-buildctl-memory.mjs <instance dir>'); process.exit(2); }
const sock = `${D}/ctl.sock`;
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const api = (method, p, body) => new Promise((res, rej) => { const d = body ? JSON.stringify(body) : null; const r = http.request({ socketPath: sock, path: p, method, headers: d ? { 'content-type': 'application/json' } : {} }, (x) => { let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => { try { res(JSON.parse(s)); } catch { res(s); } }); }); r.on('error', rej); if (d) r.write(d); r.end(); });
const events = (id, until, ms) => new Promise((resolve) => {
	const ev = []; const r = http.request({ socketPath: sock, path: `/api/sessions/${id}/events`, method: 'GET' }, (x) => {
		let buf = ''; x.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2); const line = blk.split('\n').find((l) => l.startsWith('data: ')); if (line) { try { ev.push(JSON.parse(line.slice(6))); } catch {} } if (until(ev)) { r.destroy(); resolve(ev); return; } } });
	}); r.on('error', () => resolve(ev)); r.end(); setTimeout(() => { r.destroy(); resolve(ev); }, ms);
});
const toolsOf = (ev) => ev.filter((e) => e.t === 'assistant').flatMap((e) => (e.blocks || []).filter((b) => b.type === 'tool_use').map((b) => b.name));
const textOf = (ev) => ev.filter((e) => e.t === 'assistant').flatMap((e) => (e.blocks || []).filter((b) => b.type === 'text').map((b) => b.text)).join('\n');
const memlog = () => { try { return readFileSync(`${D}/data/memory-log.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
const mem = memoryDirOf(path.join(os.homedir(), '.claude'), `${D}/scratch`);

// the concierge
const c = await api('POST', '/api/concierge');
const st = await api('GET', `/api/sessions/${c.id}`);
check('the concierge opens out of conversation mode', typeof c?.id === 'string' && !(st.convo || st.status?.convo), JSON.stringify({ convo: st.convo ?? st.status?.convo }));
const note = `${mem}/test_concierge_note.md`, marker = `KIWI-${Math.random().toString(36).slice(2, 8)}`;
let seen = events(c.id, (ev) => ev.some((e) => e.t === 'result'), 240_000);
await api('POST', `/api/sessions/${c.id}/messages`, { text: `Automated test, do not dispatch anything. Save a memory note: use the Write tool to create ${note} containing exactly the line: ${marker}. Then use the Read tool to read it back and reply with the text you read.` });
let ev = await seen;
console.log('concierge tools:', toolsOf(ev).join(', ') || 'none');
const s2 = await api('GET', `/api/sessions/${c.id}`), kinds = s2.promptKinds || s2.status?.promptKinds;
check('its prompt is the Normal one plus Concierge', JSON.stringify(kinds) === '["chat","concierge"]', JSON.stringify(kinds));
check('it saved the note and read it back', existsSync(note) && readFileSync(note, 'utf8').includes(marker) && toolsOf(ev).includes('Read') && textOf(ev).includes(marker));
check('the memory log has its write and read, tagged concierge', memlog().some((r) => r.session === c.id && r.kind === 'write' && r.chat === 'concierge') && memlog().some((r) => r.session === c.id && r.kind === 'read'));

// a normal chat: build's control tools, and its memory use logged
const n = await api('POST', '/api/sessions', { cwd: `${D}/scratch` }), nNote = `${mem}/test_normal_note.md`;
seen = events(n.id, (ev) => ev.some((e) => e.t === 'result'), 240_000);
await api('POST', `/api/sessions/${n.id}/messages`, { text: `Automated test. 1) Call the buildctl list_chats tool (mcp__buildctl__list_chats; find it with ToolSearch if needed) and count the chats it returns. 2) Use the Write tool to create ${nNote} containing the line: hello. 3) Use the Read tool to read it back. Reply with the count only.` });
ev = await seen;
console.log('normal chat tools:', toolsOf(ev).join(', ') || 'none', '| reply:', textOf(ev).slice(0, 120).replace(/\n/g, ' / '));
check('a normal chat can call a buildctl tool', toolsOf(ev).includes('mcp__buildctl__list_chats'));
check('its memory write and read are logged, tagged chat', memlog().some((r) => r.session === n.id && r.kind === 'write' && r.paths[0] === nNote && r.chat === 'chat') && memlog().some((r) => r.session === n.id && r.kind === 'read'));
process.exit(failed ? 1 : 0);
