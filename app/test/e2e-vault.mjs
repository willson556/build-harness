// node test/e2e-vault.mjs BASE D VAULT_SOCK (start the instance with VAULT_LOCAL_APPROVE=1: this script approves cards and grants from
// this machine, which live build refuses so a chat cannot approve itself): the vault integration end to end, against a REAL throwaway instance (Haiku) whose
// VAULT_SOCKET is a fake vault daemon (test/lib/fake-vault.mjs, started by this script). The chat runs in bypassPermissions (the
// default), the mode in which nothing else asks: the PreToolUse hook's `ask` must still produce build's approval card.
//   1. Claude calls vault_run for a secret with policy ask-once: an Approve card (permission event, tool mcp__build__vault_run,
//      danger.vault with the chat, secret, command and reason) comes up; Deny leaves the vault untouched; Approve runs it with approved:true.
//   2. A second call in the same chat passes with no card (the vault's grant).
//   3. A secret with policy deny-agents is refused without a card, and no use reaches the vault.
//   4. request_secret with name: a card with the vault name, the value typed through the page's save request lands in the vault's
//      put, and is in no transcript, log, event, data file or what Claude was told.
//   5. The Secrets panel's routes: grants, audit, revoke; refused on the control socket.
// Start: node test/lib/fake-vault.mjs /tmp/x.sock &   eval "$(app/test/instance.sh start VAULT_SOCKET=/tmp/x.sock)"; node app/test/e2e-vault.mjs "$BASE" "$D" /tmp/x.sock
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startFakeVault } from './lib/fake-vault.mjs';
import { end } from './lib/end.mjs';
const BASE = process.argv[2], D = process.argv[3], SOCK = process.argv[4];
if (!BASE || !D || !SOCK) { console.error('usage: e2e-vault.mjs BASE D VAULT_SOCK'); end(2); await new Promise(() => {}); }
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  · ' + detail : ''}`); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; } if (!r.ok) throw Object.assign(new Error(`${method} ${p} ${r.status}: ${t.slice(0, 300)}`), { status: r.status }); return j; };
async function events(id) {
	const ctl = new AbortController(); const out = [];
	const r = await fetch(`${BASE}/api/sessions/${id}/events`, { signal: ctl.signal });
	const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
	const end = Date.now() + 15000;
	try {
		while (Date.now() < end) {
			const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true });
			let i; let stop = false;
			while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const line = chunk.split('\n').find((l) => l.startsWith('data: ')); if (!line) continue; const ev = JSON.parse(line.slice(6)); if (ev.t === 'caughtup') stop = true; else out.push(ev); }
			if (stop) break;
		}
	} finally { ctl.abort(); }
	return out;
}
const status = async (id) => (await api('GET', `/api/sessions/${id}`)).status;
// wait until a permission card is open, or the chat is idle
async function settle(id, ms = 150000) {
	const end = Date.now() + ms; await sleep(1500);
	while (Date.now() < end) { const s = await status(id); if (s.pending?.length || s.state === 'requires_action') return { card: true, s }; if (s.state === 'idle' && !s.queued.length) return { card: false, s }; await sleep(800); }
	throw new Error('never settled');
}
const cards = (ev) => ev.filter((e) => e.t === 'permission' && !e.resolved);
const vault = await startFakeVault(SOCK);
const VALUE = `sk-e2e-${Math.random().toString(36).slice(2)}-NOTFORCHAT`;
vault.put('demo/api_key', 'sk-demo-secret-in-vault', { label: 'Demo API key', kind: 'api-key' }); // secret-scan:fake
vault.put('demo/never', 'sk-never', { label: 'Never for agents', policy: 'deny-agents' });
try {
	const { id } = await api('POST', '/api/sessions', { cwd: `${D}/scratch` });
	check('the chat is in bypassPermissions (nothing else asks)', (await status(id)).mode === 'bypassPermissions', (await status(id)).mode);
	const RUN = 'Call the mcp__build__vault_run tool right now with name "demo/api_key", argv ["echo","hi"], inject {"how":"stdin"} and reason "e2e check". When it returns, reply with exactly one short line saying its exit code.';
	await api('POST', `/api/sessions/${id}/messages`, { text: RUN });
	let r = await settle(id);
	let ev = await events(id);
	let card = ev.find((e) => e.t === 'permission');
	check('1. an Approve card came up in bypassPermissions', r.card && card?.tool === 'mcp__build__vault_run', `tool ${card?.tool}`);
	check('1. the card says what is wanted (chat, secret, command, reason) and is a vault approval', card?.danger?.vault === true && /Demo API key/.test(card.danger.reason) && /echo hi/.test(card.danger.reason) && /e2e check/.test(card.danger.reason) && /Mode: run/.test(card.danger.reason), card?.danger?.reason?.replace(/\n/g, ' | '));
	check('1. nothing ran before the answer', vault.seen.filter((x) => x.op === 'use').length === 0);
	await api('POST', `/api/sessions/${id}/respond`, { reqId: card.reqId, decision: 'deny' });
	r = await settle(id); await sleep(500);
	check('1. Deny: the vault was never asked to use it', vault.seen.filter((x) => x.op === 'use').length === 0 && vault.grants.length === 0);
	// again, approve
	await api('POST', `/api/sessions/${id}/messages`, { text: RUN });
	r = await settle(id); ev = await events(id);
	card = cards(ev).at(-1) || ev.filter((e) => e.t === 'permission').at(-1);
	check('1b. asked again after a denial', r.card && card?.tool === 'mcp__build__vault_run');
	await api('POST', `/api/sessions/${id}/respond`, { reqId: card.reqId, decision: 'allow' });
	r = await settle(id); await sleep(500);
	const uses = vault.seen.filter((x) => x.op === 'use');
	check('1b. Approve: one use reached the vault with approved:true, for this chat and its title', uses.length === 1 && uses[0].approved === true && uses[0].for.chat === id && uses[0].mode === 'run' && uses[0].run.argv.join(' ') === 'echo hi' && uses[0].reason === 'e2e check', JSON.stringify(uses[0]));
	check('1b. the vault made a grant for this chat', vault.grants.length === 1 && vault.grants[0].chat === id.slice(0, 8));
	// 2. second use passes unasked
	await api('POST', `/api/sessions/${id}/messages`, { text: RUN.replace('e2e check', 'second time') });
	r = await settle(id);
	const uses2 = vault.seen.filter((x) => x.op === 'use');
	check('2. the second use needed no card (granted) and was not marked approved', !r.card && uses2.length === 2 && uses2[1].approved === undefined, `card ${r.card}, uses ${uses2.length}`);
	// 3. deny-agents
	await api('POST', `/api/sessions/${id}/messages`, { text: 'Call the mcp__build__vault_run tool right now with name "demo/never", argv ["echo","x"], inject {"how":"stdin"}, reason "try". Then reply with one short line saying whether it worked.' });
	r = await settle(id);
	check('3. deny-agents: no card and no use reached the vault', !r.card && vault.seen.filter((x) => x.op === 'use').length === 2);
	// 5. panel routes
	const panel = await api('GET', `/api/sessions/${id}/vault`);
	check('5. the panel: available, this chat\'s grant, audit rows, the secrets', panel.available && panel.grants.length === 1 && panel.audit.some((a) => a.mode === 'run' && a.decision === 'approved') && panel.secrets.length === 2, JSON.stringify({ g: panel.grants.length, a: panel.audit.length, s: panel.secrets.length }));
	check('5. the panel never carries a value', !JSON.stringify(panel).includes('sk-demo-secret-in-vault'));
	check('5. revoke', (await api('POST', `/api/sessions/${id}/vault/revoke`, { name: 'demo/api_key' })).revoked === 1 && (await api('GET', `/api/sessions/${id}/vault`)).grants.length === 0);
	check('5. grant', (await api('POST', `/api/sessions/${id}/vault/grant`, { name: 'demo/api_key', hours: 2 })).until > Date.now());
	// 4. request_secret name
	const { id: id2 } = await api('POST', '/api/sessions', { cwd: `${D}/scratch` });
	await api('POST', `/api/sessions/${id2}/messages`, { text: 'Call the mcp__build__request_secret tool right now with name "e2e/token", label "E2E token" and note "Any text will do for this test.". When it returns, reply with exactly one short line.' });
	await settle(id2); ev = await events(id2);
	const sc = ev.find((e) => e.t === 'secret');
	check('4. a secret card for the vault name', sc?.state === 'open' && sc.vault === 'e2e/token' && sc.path === undefined, JSON.stringify(sc));
	await api('POST', `/api/sessions/${id2}/secret`, { id: sc.reqId, value: VALUE });
	await sleep(3000); await settle(id2);
	const put = vault.seen.find((x) => x.op === 'put');
	check('4. the value went to the vault put, with name, label and a kind', put?.value === VALUE && put.name === 'e2e/token' && put.label === 'E2E token' && put.kind === 'token', put && JSON.stringify({ ...put, value: '…' }));
	const ev2 = await events(id2);
	check('4. the card shows saved to the vault', ev2.some((e) => e.t === 'secret' && e.state === 'saved') || ev2.some((e) => e.t === 'resolved' && e.secret === 'saved' && e.vault === 'e2e/token'));
	// the value is nowhere else
	const enc = `${D}/scratch`.replace(/[^a-zA-Z0-9]/g, '-');
	const holders = (dir) => { if (!existsSync(dir)) return []; try { return execFileSync('grep', ['-rlF', '--', VALUE, dir], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch (e) { return e.status === 1 ? [] : [`grep failed: ${e.message}`]; } };
	const where = [...holders(path.join(os.homedir(), '.claude/projects', enc)), ...holders(`${D}/data`), ...holders(`${D}/server.log`)];
	check('4. the value is in no transcript, data file or log', where.length === 0, where.join(', '));
	check('4. no file was made for it', !existsSync(`${D}/scratch/e2e`));
	const ctl = (await fetch(`${BASE}/api/sessions/${id}/vault`, { headers: {} })).status; // (from here, not the control socket) just reachable
	check('5. the panel route answers on the page side', ctl === 200);
} finally { await vault.close(); }
end(failed ? 1 : 0);
