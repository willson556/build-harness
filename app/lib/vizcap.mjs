// Captions for the agent visualizer (Ben, 2026-11-19, task board: "Let Haiku help caption areas of the agent viewer, so the
// tooltips show useful, human-readable activity"). The feed knows WHAT each chat touched (tool names, paths, commands); a
// small model turns that into what it is DOING: one line per chat, one per folder it is working in, one per file it changed.
//
// - Never in the way of the feed: vizSnapshot() calls apply(), which attaches whatever is cached (`a.caption`) and, at
//   most, starts ONE background model call. The page shows a caption when one has arrived.
// - Only while someone is looking: a call starts only from apply(), i.e. from a poll of /api/viz (the page stops polling
//   when it is closed or hidden).
// - Thrifty: a call covers up to BATCH chats; a chat is asked about again only when its activity has changed, at most
//   every FRESH_MS while it works; an idle chat is captioned once per state. Calls are GAP_MS apart.
// - One model call = `query()` with no tools, no MCP servers, one turn, no transcript, VIZ_CAPTION_MODEL (haiku), under the
//   login of the chats it covers: a batch is chats of ONE account, so work chats are never read by the personal login.
// - Off with VIZ_CAPTIONS=0, and by default on a test instance (RESTRICT_CWD set) so tests never spend model calls.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { USER_NAME, cap } from './site.mjs';
import path from 'node:path';
import { isTest } from './config.mjs';
import { runnerSpawner } from './runner.mjs'; // host mode: claude on the host (undefined otherwise: the SDK's own spawn)

const BATCH = 5, GAP_MS = 6_000, FRESH_MS = 45_000, KEEP_MS = 6 * 3600_000, FAIL_MS = 60_000;
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export const SYS = `You write short captions for a live map of AI coding agents ("chats") working on one machine. ${cap(USER_NAME)}, who owns it, hovers over a chat, a folder or a file on the map and should read, in plain words, what is going on there.
You get, per chat: its title, its state, what it was last thinking and saying, its recent tool calls, and the folders and files it touched (with what it did to them).
Answer with ONE JSON object and nothing else, shaped like:
{"c1": {"now": "…", "folders": {"<folder exactly as given>": "…"}, "files": {"<file exactly as given>": "…"}}, "c2": {…}}
- "now": what the chat is doing at the moment (or, if idle, what it last did), as its goal, not its tool: "Fixing the echo guard after a failing test", not "Running Bash". At most 12 words.
- "folders": for each folder listed for that chat, why the chat is in there: at most 10 words.
- A listed "file" may itself be a folder a command ran in: caption it as what was done there.
- "files": for each file listed for that chat, what it did to that file and why: at most 10 words.
Rules: plain words, sentence case, no trailing full stop, no quotes, no emoji, no "The chat" / "This agent" lead-ins (start with the verb or the thing). Say only what the given activity supports; when it is thin, say the plain fact ("Read to see how sessions are stored"). Use the keys exactly as given. No markdown, no code fence.`;

async function askModel(prompt, { env, cwd, model, timeoutMs = 45_000 }) {
	const q = query({ prompt, options: { spawnClaudeCodeProcess: runnerSpawner(), cwd, env, model, tools: [], allowedTools: [], maxTurns: 1, persistSession: false, settingSources: [], systemPrompt: SYS, permissionMode: 'default', mcpServers: {}, strictMcpConfig: true, thinking: { type: 'disabled' }, effort: 'low' } }); // no thinking, low effort: left alone Haiku thought for 14 000 tokens (40 s+) over a batch; this way about 7 s
	let said = '';
	const run = (async () => { for await (const m of q) if (m.type === 'result') { if (m.subtype !== 'success' || m.is_error) throw new Error(`captions failed: ${String((m.is_error && m.result) || m.errors?.join('; ') || m.subtype).slice(0, 200)}`); said = m.result || ''; } })();
	try { await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error('captions timed out')), timeoutMs).unref())]); }
	finally { try { q.close?.(); } catch {} }
	return said;
}

const NOISE = /\/tool-results\/|\/\.claude(-[\w-]+)?\/projects\/|^\/$|^\/tmp$|^\/(proc|sys|dev)\b/; // Claude Code's own saved outputs, and bare roots: not places worth a caption
const rel = (p, cwd) => (cwd && (p === cwd || p.startsWith(cwd + '/')) ? p.slice(cwd.length + 1) || '.' : p);
const dirOf = (p) => (p[0] === '@' ? p.slice(0, Math.max(p.indexOf(':') + 1, p.lastIndexOf('/'))) : path.posix.dirname(p));

// what changes when a chat has done something new: its caption is asked for again only when this does
export function sigOf(a) {
	let last = 0; for (const c of a.calls || []) if ((c.at || 0) > last) last = c.at;
	return [a.state, a.working ? 1 : 0, a.lastAt || 0, (a.calls || []).length, last, (a.touches || []).length].join('|');
}

// one chat's activity as the model reads it, and the keys (as shown to the model) mapped back to real paths
export function brief(a, now = Date.now()) {
	const cwd = a.cwd || '', calls = [...(a.calls || [])].filter((c) => !c.by).sort((x, y) => (y.at || 0) - (x.at || 0)).slice(0, 14);
	const touches = [...(a.touches || [])].sort((x, y) => (y.at || 0) - (x.at || 0));
	const folders = new Map(), files = new Map();
	for (const t of touches) {
		if (!t.path || NOISE.test(t.path)) continue;
		const d = dirOf(t.path); let f = folders.get(d); if (!f) folders.set(d, f = { at: t.at || 0, ops: new Map() });
		const name = t.path.slice(t.path.lastIndexOf('/') + 1), k = `${t.op} ${name}`; if (f.ops.size < 6 && !f.ops.has(k)) f.ops.set(k, 1);
		let fl = files.get(t.path); if (!fl) files.set(t.path, fl = { at: t.at || 0, ops: new Set(), lines: 0, chg: false }); fl.ops.add(t.op); fl.lines += t.lines || 0; if (t.op === 'edit' || t.op === 'write') fl.chg = true;
	}
	const fo = [...folders].sort((x, y) => y[1].at - x[1].at).slice(0, 5), fi = [...files].sort((x, y) => Number(y[1].chg) - Number(x[1].chg) || y[1].at - x[1].at).slice(0, 6);
	const keys = { folders: new Map(fo.map(([d]) => [rel(d, cwd), d])), files: new Map(fi.map(([p]) => [rel(p, cwd), p])) };
	const idle = a.lastAt ? Math.max(0, Math.round((now - a.lastAt) / 60_000)) : null;
	const state = a.state === 'requires_action' ? `waiting for ${USER_NAME} to answer` : a.working ? 'working now' : idle == null ? 'idle' : `idle, last active ${idle} min ago`;
	const lines = [`"${clip(a.title, 90)}" (folder ${cwd || '?'}; ${state})`];
	if (a.thinking?.text) lines.push(`Thinking: ${clip(a.thinking.text, 420)}`);
	if (a.said?.text) lines.push(`Last said: ${clip(a.said.text, 320)}`);
	const subs = (a.subagents || []).map((s) => clip(s.desc, 60)).filter(Boolean); if (subs.length) lines.push(`Subagents running: ${subs.slice(0, 4).join('; ')}`);
	if (calls.length) lines.push(`Recent calls, newest first: ${calls.map((c) => `${c.kind}${c.open ? ' (running)' : ''}${c.err ? ' (failed)' : ''}: ${clip(c.label || c.cmd || c.tool, 90)}`).join(' | ')}`);
	if (fo.length) lines.push('Folders:\n' + fo.map(([d, f]) => `- ${rel(d, cwd)} : ${[...f.ops.keys()].join(', ')}`).join('\n'));
	if (fi.length) lines.push('Files:\n' + fi.map(([p, f]) => `- ${rel(p, cwd)} : ${[...f.ops].join(', ')}${f.lines ? `, ${f.lines} lines changed` : ''}`).join('\n'));
	return { text: lines.join('\n'), keys, thin: !calls.length && !a.thinking && !a.said };
}

// the model's answer as { label: { now, folders, files } }, or null
export function parseAnswer(said) {
	let s = String(said || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
	const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0 || j <= i) return null;
	try { const o = JSON.parse(s.slice(i, j + 1)); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}
const line = (v, n = 110) => { const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(/^["'“]+|["'”.]+$/g, '').trim() : ''; return t ? clip(t, n) : null; };

export class Captions {
	constructor({ env, envFor, cwd, model = process.env.VIZ_CAPTION_MODEL || 'haiku', ask = askModel, on, now = () => Date.now(), log = () => {} } = {}) {
		Object.assign(this, { env, envFor, cwd, model, ask, now, log });
		this.on = on ?? (process.env.VIZ_CAPTIONS ? process.env.VIZ_CAPTIONS !== '0' : !isTest());
		this.cache = new Map(); // chat id -> { sig, at (last answer or try), cap }
		this.busy = false; this.lastCall = 0; this.failedAt = 0; this.calls = 0;
	}
	// attach what is known and, when it is time, ask for more in the background; returns the promise of that call (tests)
	apply(agents) {
		const now = this.now();
		for (const a of agents) { const c = this.cache.get(a.id); if (c?.cap) a.caption = { ...c.cap, at: c.at, stale: c.sig !== sigOf(a) }; }
		if (!this.on || this.busy || now - this.lastCall < GAP_MS || now - this.failedAt < FAIL_MS) return null;
		const want = [];
		for (const a of agents) {
			const c = this.cache.get(a.id), sig = sigOf(a);
			if (c && c.sig === sig) continue;                              // nothing new since its caption (or its last try)
			if (c && now - c.at < FRESH_MS) continue;                       // asked (answered or not) less than this ago
			want.push({ a, sig, rank: (a.working ? 2e13 : 0) + (c?.cap ? 0 : 1e13) + (a.lastAt || 0) });
		}
		if (!want.length) return null;
		want.sort((x, y) => y.rank - x.rank);
		const acct = want[0].a.account; // one login's chats a call
		return this.run(want.filter((w) => w.a.account === acct).slice(0, BATCH), now, acct);
	}
	async run(batch, now, account) {
		this.busy = true; this.lastCall = now; this.calls++;
		try {
			const items = batch.map((w, i) => ({ ...w, label: 'c' + (i + 1), b: brief(w.a, now) }));
			const ask = items.filter((it) => !it.b.thin);
			let out = {};
			if (ask.length) {
				out = parseAnswer(await this.ask(ask.map((it) => `## ${it.label}\n${it.b.text}`).join('\n\n') + '\n\nThe JSON:', { env: this.envFor ? this.envFor(account) : this.env, cwd: this.cwd, model: this.model }));
				if (!out) { this.failedAt = this.now(); this.log('[viz] captions: the answer was not JSON'); out = {}; } // counts as a failure: nothing for a minute
			}
			const at = this.now();
			for (const it of items) {
				const o = out[it.label], prev = this.cache.get(it.a.id);
				if (!o || typeof o !== 'object') { this.cache.set(it.a.id, { sig: it.sig, at, cap: prev?.cap || null }); continue; } // tried: not again until it changes, and not within FRESH_MS
				const cap = { now: line(o.now, 120), folders: {}, files: {} };
				for (const [k, v] of Object.entries(o.folders && typeof o.folders === 'object' ? o.folders : {})) { const real = it.b.keys.folders.get(k), t = line(v); if (real && t) cap.folders[real] = t; }
				for (const [k, v] of Object.entries(o.files && typeof o.files === 'object' ? o.files : {})) { const real = it.b.keys.files.get(k), t = line(v); if (real && t) cap.files[real] = t; }
				// a folder or file it captioned before keeps its line when this answer left it out (up to 12 and 16 lines)
				if (prev?.cap) { for (const [k, v] of Object.entries(prev.cap.folders)) if (!(k in cap.folders) && Object.keys(cap.folders).length < 12) cap.folders[k] = v; for (const [k, v] of Object.entries(prev.cap.files)) if (!(k in cap.files) && Object.keys(cap.files).length < 16) cap.files[k] = v; }
				this.cache.set(it.a.id, { sig: it.sig, at, cap: cap.now || Object.keys(cap.folders).length || Object.keys(cap.files).length ? cap : prev?.cap || null });
			}
			for (const [id, c] of this.cache) if (at - c.at > KEEP_MS) this.cache.delete(id);
		} catch (e) { this.failedAt = this.now(); this.log(`[viz] ${e.message}`); }
		finally { this.busy = false; this.lastCall = this.now(); } // the gap counts from the END of a call, so calls never run back to back
	}
}
