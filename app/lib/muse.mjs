// A playful haiku and one suggested chat for the empty Quick thought sheet (Ben, 2026-12-14, task board, on top of the starter set:
// "maybe a quick playful haiku suggestion as well as chat selection as well based on all chats' current state"). js/quick-find.js
// shows a haiku of its own at once (made from the counts, no model) and swaps in this one when it comes.
//
// - What the model sees: per chat its title, folder and state (waiting on him, working, unread reply, idle for how long); for the
//   newest CTX_N chats also what it is doing (the start of its kept-warm summary, lib/board.mjs warmSums, at most CTX_ABOUT characters)
//   and its last line (the row's preview, at most CTX_LAST), so the haiku can be about the real work (Ben, 2026-12-16: "quick thought
//   haiku embellishment should incorporate the recent chat contexts"). Both are already on the list row: no file read, no extra call;
//   about 2.5k characters more a call. Everything through redactText. One profile's chats a call, under that profile's login (as
//   lib/vizcap.mjs does), newest 24.
// - Thrifty: the answer is kept per state signature (ids, titles, states; not the clock), so opening the sheet again costs nothing
//   until something changes; at most one call at a time (others wait for it), a new one no sooner than GAP_MS after the last, nothing
//   for FAIL_MS after a failure (the last answer is served meanwhile, marked stale). haiku with no thinking and low effort: about 3 s.
// - Off with QT_MUSE=0, and by default on a test instance (RESTRICT_CWD set) so tests never spend model calls (lib/config.mjs).
// - A stale answer (a newer state could not be asked about yet) is marked so; the page then keeps its own haiku and pick.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { USER_NAME, cap } from './site.mjs';
import { QT_MUSE, QT_MUSE_MODEL } from './config.mjs';
import { runnerSpawner } from './runner.mjs';
import { redactText } from './secret-scan.mjs';

const N = 24, CTX_N = 8, CTX_ABOUT = 180, CTX_LAST = 110, GAP_MS = 20_000, FAIL_MS = 60_000, KEEP = 40;
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export const SYS = `You cheer up ${cap(USER_NAME)}, who runs many AI coding agents ("chats") at once. He just opened his Quick thought box with nothing typed.
From the list of his chats and their states, write:
1. a playful haiku (three lines, 5-7-5 syllables) about how things stand right now: what is waiting on him, what is busy, what is quiet. Make it about the real work: the newest chats say what they are doing ("doing") and their last line ("last"), so name a topic or two from those notes in a few plain words rather than only counting chats. Only topics that are in the list: invent none. Light and warm, a little witty, never gloomy. No paths, no ids, no quotes from the chats, no people's full names.
2. the ONE chat he would most usefully open now: one waiting on him beats one with an unread reply, which beats one working; otherwise the most recent idle one that looks unfinished.
Answer with ONE JSON object and nothing else: {"haiku": ["line one", "line two", "line three"], "pick": "c3", "why": "at most 9 words on why that one"}
"why" is plain sentence case, no trailing full stop, no "This chat" lead-in (e.g. "Its question card has waited 20 minutes"). No markdown, no code fence.`;

async function askModel(prompt, { env, cwd, model, timeoutMs = 25_000 }) {
	const q = query({ prompt, options: { spawnClaudeCodeProcess: runnerSpawner(), cwd, env, model, tools: [], allowedTools: [], maxTurns: 1, persistSession: false, settingSources: [], systemPrompt: SYS, permissionMode: 'default', mcpServers: {}, strictMcpConfig: true, thinking: { type: 'disabled' }, effort: 'low' } });
	let said = '';
	const run = (async () => { for await (const m of q) if (m.type === 'result') { if (m.subtype !== 'success' || m.is_error) throw new Error(`muse failed: ${String((m.is_error && m.result) || m.errors?.join('; ') || m.subtype).slice(0, 200)}`); said = m.result || ''; } })();
	try { await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error('muse timed out')), timeoutMs).unref())]); }
	finally { try { q.close?.(); } catch {} }
	return said;
}

// a chat's context for the model: markdown and paths dropped, secrets masked, clipped
const ctxText = (t, n) => clip(redactText(String(t || '').replace(/[`*#>|]+/g, ' ').replace(/(?<![\w.])(?:~|\/)[\w.@~-]*\/[\w./@~-]+/g, '…')), n);
// the chats worth a line (and, for the newest CTX_N, what each is doing), newest first, as the model reads them; label -> id
export function brief(rows, now = Date.now()) {
	const keep = rows.filter((r) => !r.archivedRow && !r.concierge && (!r.job || r.pinned || r.state === 'requires_action' || r.asks > 0 || r.unread))
		.sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, N);
	const ids = new Map(), lines = [];
	keep.forEach((r, i) => {
		const label = 'c' + (i + 1); ids.set(label, r.id);
		const mins = r.last ? Math.max(0, Math.round((now - r.last) / 60_000)) : null;
		const ago = mins == null ? '' : mins < 60 ? `${mins} min ago` : mins < 2880 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
		const st = r.state === 'requires_action' || r.asks > 0 ? `WAITING on ${USER_NAME}` : r.state === 'running' || r.bg > 0 ? 'working now' : r.unread ? 'finished, reply not read yet' : 'idle';
		const about = i < CTX_N ? ctxText(r.summary?.text, CTX_ABOUT) : '', said = i < CTX_N ? ctxText(r.preview, CTX_LAST) : '';
		lines.push(`${label}: "${clip(redactText(r.title || 'New chat'), 70)}" (folder ${r.project || 'home'}; ${st}${ago ? `; last active ${ago}` : ''})${about ? `\n    doing: ${about}` : ''}${said ? `\n    last: ${said}` : ''}`);
	});
	return { text: lines.join('\n'), ids };
}
// what changes the answer: who is in the list and in what state; not how long ago, and not the order (a new message somewhere reorders it)
// The context lines count only through each summary's own mark (upTo, the newest message it covers): a summary is rewritten once its chat
// has been quiet a while, so a new haiku comes when the work moved on, not on every streamed line of a busy chat (the preview is left out).
export const sigOf = (rows) => { const b = brief(rows, 0), ctx = [...b.ids.values()].slice(0, CTX_N).map((id) => rows.find((r) => r.id === id)?.summary).filter((x) => x?.text).map((x) => x.upTo || `${x.text.length}:${x.text.slice(0, 24)}`).sort();
	return b.text.split('\n').filter((l) => !l.startsWith('    ')).map((l) => l.replace(/^c\d+: /, '').replace(/; last active [^)]*/, '')).sort().join('\n') + (ctx.length ? '\n' + ctx.join(' ') : ''); };

export function parseAnswer(said, ids) {
	let s = String(said || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
	const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0 || j <= i) return null;
	let o; try { o = JSON.parse(s.slice(i, j + 1)); } catch { return null; }
	const lines = (Array.isArray(o?.haiku) ? o.haiku : String(o?.haiku || '').split(/\s*(?:\n|\/)\s*/)).map((l) => clip(redactText(String(l || '')).replace(/^["'“]+|["'”]+$/g, ''), 60)).filter(Boolean);
	if (lines.length !== 3) return null;
	const pick = ids.get(String(o.pick || '').trim()) || null;
	return { haiku: lines, pick, why: pick ? clip(redactText(String(o.why || '')).replace(/[.。]+$/, ''), 70) || null : null };
}

export class Muse {
	constructor({ envFor, cwd, model = QT_MUSE_MODEL, ask = askModel, on, now = () => Date.now(), log = () => {} } = {}) {
		Object.assign(this, { envFor, cwd, model, ask, now, log });
		this.on = on ?? QT_MUSE;
		this.cache = new Map(); // account -> { sig, at, ans }  (and sig -> ans for a state seen again)
		this.seen = new Map(); this.busy = new Map(); this.lastCall = new Map(); this.failedAt = new Map(); this.calls = 0;
	}
	// { haiku: [3 lines], pick: chat id | null, why, stale } or { off: true } / { none: true }
	async get(rows, account) {
		if (!this.on) return { off: true };
		const b = brief(rows, this.now()); if (!b.ids.size) return { none: true };
		const sig = sigOf(rows), hit = this.seen.get(account + '\n' + sig);
		if (hit) return { ...hit, stale: false };
		const wait = this.busy.get(account);
		if (wait) { await wait.catch(() => {}); const again = this.seen.get(account + '\n' + sig); if (again) return { ...again, stale: false }; }
		const now = this.now(), last = this.cache.get(account); // after any wait
		if (now - (this.failedAt.get(account) || 0) < FAIL_MS || now - (this.lastCall.get(account) || 0) < GAP_MS) return last ? { ...last.ans, stale: true } : { none: true };
		const p = this.run(b, sig, account); this.busy.set(account, p);
		try { return await p; } finally { this.busy.delete(account); }
	}
	async run(b, sig, account) {
		this.calls++; this.lastCall.set(account, this.now());
		try {
			const ans = parseAnswer(await this.ask(b.text + '\n\nThe JSON:', { env: this.envFor ? this.envFor(account) : undefined, cwd: this.cwd, model: this.model }), b.ids);
			if (!ans) throw new Error('the answer was not a haiku in JSON');
			this.cache.set(account, { sig, at: this.now(), ans }); this.seen.set(account + '\n' + sig, ans);
			while (this.seen.size > KEEP) this.seen.delete(this.seen.keys().next().value);
			return { ...ans, stale: false };
		} catch (e) {
			this.failedAt.set(account, this.now()); this.log(`[muse] ${e.message}`);
			const last = this.cache.get(account); return last ? { ...last.ans, stale: true } : { none: true };
		} finally { this.lastCall.set(account, this.now()); }
	}
}
