// Per-agent detail for a running Claude workflow (Ben, 2026-11-27: "build it. keep it folded by default, but be able to be opened").
// Read-only. A workflow's run lives in the chat's own transcript folder: <session>/subagents/workflows/wf_<id>/journal.jsonl holds
// {"type":"launched"}, {"type":"started","key","agentId","label","phase"} and {"type":"result","key","agentId"?,"result"} lines (a
// null result = the agent was skipped or died), and each agent's own transcript is agent-<agentId>.jsonl beside it. THIS FORMAT IS
// CLAUDE CODE'S INTERNAL, NOT A PUBLIC API: everything here tolerates a missing file, a junk line, a field that is not there.
// The task record carries the Workflow tool call's id; that call's result says "Run ID: wf_<id>" and "Transcript dir: <path>".
import { promises as fsp } from 'node:fs';
import path from 'node:path';

export const RUN_RE = /^wf_[a-z0-9-]{6,40}$/;
export const AGENT_RE = /^[a-z0-9]{6,40}$/;
export const MAX_AGENTS = 40;
const TAIL = 64 << 10, READ_MAX = 8 << 20;

// "Run ID: wf_x" and "Transcript dir: <path>" out of the Workflow tool's result text
export function parseLaunch(text) {
	const s = String(text || ''), dir = /^Transcript dir:[ \t]*(\S+)[ \t]*$/m.exec(s)?.[1] || null, id = /^Run ID:[ \t]*(wf_[a-z0-9-]+)[ \t]*$/m.exec(s)?.[1] || null; /* anchored: Claude's own Summary line comes before these two */
	const run = id || (dir ? path.basename(dir) : null);
	const ok = run && RUN_RE.test(run) ? run : null;
	return ok || dir ? { run: ok, dir } : null;
}
// <session>/ beside <session>.jsonl
export const sessionFolder = (file) => (file ? file.replace(/\.jsonl$/, '') : null);
export const workflowsRoot = (folder) => path.join(folder, 'subagents', 'workflows');
export const agentFile = (folder, run, agentId) => path.join(workflowsRoot(folder), run, `agent-${agentId}.jsonl`);

const real = (p) => fsp.realpath(p).catch(() => null);
const stat = (p) => fsp.stat(p).catch(() => null);
// a regular file that is not a symlink (an agent file or journal that points elsewhere reads as missing)
const plain = (p) => fsp.lstat(p).then((st) => (st.isFile() ? st : null), () => null);

// the run directory of a workflow task, or null (the row then stays as it is today)
export async function findRun(folder, { launch, since }) {
	const root = await real(workflowsRoot(folder)); if (!root) return null;
	if (launch) { // from the tool result: it must lie directly inside this session's own workflows folder
		const cands = [];
		// a dir whose text is not directly inside this session's workflows folder is not even looked up (no realpath on an arbitrary path)
		if (launch.dir) { const rd = path.resolve(launch.dir), pd = path.dirname(rd); if (pd === root || pd === path.resolve(workflowsRoot(folder))) cands.push(launch.dir); }
		if (launch.run) cands.push(path.join(root, launch.run));
		for (const c of cands) {
			const cand = await real(c);
			if (cand && path.dirname(cand) === root && RUN_RE.test(path.basename(cand))) return { run: path.basename(cand), dir: cand };
		}
		return null;
	}
	let names = []; try { names = (await fsp.readdir(root)).filter((n) => RUN_RE.test(n)); } catch { return null; }
	let best = null;
	for (const n of names) {
		const full = path.join(root, n), st = await fsp.lstat(full).catch(() => null); if (!st?.isDirectory()) continue; // lstat: a symlinked wf_* folder is not a run
		const rp = await real(full); if (!rp || path.dirname(rp) !== root) continue;
		const born = st.birthtimeMs || st.ctimeMs, d = born - (since || 0);
		if (d < -5000) continue; // made before the task began
		const ad = Math.abs(d);
		if (!best || ad < best.d) best = { run: n, dir: path.join(root, n), d: ad };
	}
	return best && { run: best.run, dir: best.dir };
}

export class WorkflowWatch {
	constructor() { this.runs = new Map(); this.found = new Map(); } // run dir -> journal state; task key -> { run, dir, provisional? } (found once; a guess made without the tool result is looked up again when the result arrives)
	forget(key) { const hit = this.found.get(key); this.found.delete(key); if (hit) this.runs.delete(hit.dir); }
	// drop every task the caller no longer has (a workflow that ended while no page was open)
	prune(keep) { for (const k of [...this.found.keys()]) if (!keep.has(k)) this.forget(k); }
	// key: the task's id; launch: parseLaunch() of its tool result (or null). Returns the detail for the page, or null.
	async detail({ key, folder, launch, since, now = Date.now() }) {
		if (!folder) return null;
		let hit = this.found.get(key);
		if (hit?.provisional && launch) { const k = await findRun(folder, { launch, since }); if (k?.dir !== hit.dir) this.runs.delete(hit.dir); hit = k; if (k) this.found.set(key, k); else this.found.delete(key); } // a known launch always wins over the guess
		if (!hit) { hit = await findRun(folder, { launch, since }); if (!hit) return null; if (!launch) hit = { ...hit, provisional: true }; this.found.set(key, hit); }
		const S = this.runs.get(hit.dir) || { off: 0, rest: '', phases: [], agents: new Map(), tails: new Map(), stats: new Map() };
		this.runs.set(hit.dir, S);
		await this.readJournal(hit.dir, S);
		return this.build(hit, S, now);
	}
	async readJournal(dir, S) {
		const file = path.join(dir, 'journal.jsonl'), st = await plain(file); if (!st) return;
		if (st.size < S.off) { S.off = 0; S.rest = ''; S.agents.clear(); S.phases.length = 0; }
		if (st.size === S.off) return;
		let fh; try { fh = await fsp.open(file, 'r'); } catch { return; }
		try {
			while (S.off < st.size) {
				const n = Math.min(st.size - S.off, READ_MAX), buf = Buffer.alloc(n), { bytesRead } = await fh.read(buf, 0, n, S.off);
				if (!bytesRead) break;
				S.off += bytesRead;
				const text = S.rest + buf.subarray(0, bytesRead).toString('utf8'), lines = text.split('\n'); S.rest = lines.pop();
				for (const line of lines) this.apply(S, line);
			}
		} finally { await fh.close().catch(() => {}); }
	}
	apply(S, line) {
		if (!line.startsWith('{')) return;
		let r; try { r = JSON.parse(line); } catch { return; }
		if (!r || typeof r !== 'object' || (r.type !== 'started' && r.type !== 'result') || typeof r.key !== 'string') return;
		let a = S.agents.get(r.key);
		if (!a) {
			a = { key: r.key, id: null, label: '', phase: '', state: 'running', order: S.agents.size };
			S.agents.set(r.key, a);
		}
		if (typeof r.agentId === 'string' && AGENT_RE.test(r.agentId)) a.id = r.agentId;
		if (r.type === 'started') {
			if (typeof r.label === 'string') a.label = r.label.slice(0, 120);
			if (typeof r.phase === 'string') a.phase = r.phase.slice(0, 80);
		} else { a.state = r.result == null ? 'failed' : 'done'; a.finished = true; }
		if (!S.phases.includes(a.phase)) S.phases.push(a.phase);
	}
	async build({ run, dir }, S, now) {
		const all = [...S.agents.values()], phases = S.phases.map((title) => {
			const xs = all.filter((a) => a.phase === title);
			return { title, total: xs.length, running: xs.filter((a) => a.state === 'running').length, done: xs.filter((a) => a.state === 'done').length, failed: xs.filter((a) => a.state === 'failed').length };
		});
		const times = new Map();
		for (const a of all) { // when each began and ended: the agent file's birth and last change (cached once finished)
			if (!a.id) { times.set(a, {}); continue; }
			let c = S.stats.get(a.key);
			if (!c || !c.final) {
				const st = await plain(path.join(dir, `agent-${a.id}.jsonl`));
				c = st ? { start: Math.round(st.birthtimeMs || st.ctimeMs), mtime: Math.round(st.mtimeMs), size: st.size, final: a.state !== 'running' } : { final: false };
				S.stats.set(a.key, c);
			}
			times.set(a, c);
		}
		const startOf = (a) => times.get(a).start || 0, endOf = (a) => times.get(a).mtime || 0;
		const run_ = all.filter((a) => a.state === 'running').sort((x, y) => startOf(x) - startOf(y) || x.order - y.order);
		const fin = all.filter((a) => a.state !== 'running').sort((x, y) => endOf(y) - endOf(x) || y.order - x.order);
		const chosen = [...run_, ...fin].slice(0, MAX_AGENTS);
		const agents = [];
		for (const a of chosen) {
			const t = times.get(a), o = { id: a.id, label: a.label || a.id || '(agent)', phase: a.phase, state: a.state };
			if (t.start) o.startedAt = t.start;
			if (a.state !== 'running' && t.mtime) o.endedAt = t.mtime;
			if (a.id) {
				const tool = await this.lastTool(dir, S, a.id); if (tool) o.lastTool = tool;
				if (a.state === 'running' && t.mtime) {
					// the file changes on every step: a fresh stat for the quiet mark (the cached start stays)
					const st = await plain(path.join(dir, `agent-${a.id}.jsonl`)); if (st) { const q = Math.floor((now - st.mtimeMs) / 60000); if (q >= 10) o.quietMin = q; }
				}
			}
			agents.push(o);
		}
		if (!all.length) return null; // no journal line yet: nothing to show (no empty toggle)
		const shown = (st) => agents.filter((o) => (o.state === 'running') === (st === 'running')).length, count = (st) => all.filter((x) => (x.state === 'running') === (st === 'running')).length;
		const moreRunning = count('running') - shown('running'), moreFinished = count('done') - shown('done');
		return { run, phases, agents, more: moreRunning + moreFinished, moreRunning, moreFinished };
	}
	// the last tool_use name in the tail of an agent's transcript, cached by size and mtime
	async lastTool(dir, S, id) {
		const file = path.join(dir, `agent-${id}.jsonl`), st = await plain(file); if (!st) return null;
		const c = S.tails.get(id); if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.tool;
		let tool = null, fh;
		try {
			fh = await fsp.open(file, 'r');
			const from = Math.max(0, st.size - TAIL), buf = Buffer.alloc(st.size - from), { bytesRead } = await fh.read(buf, 0, buf.length, from);
			const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n'); if (from > 0) lines.shift(); // the first line is cut
			for (let i = lines.length - 1; i >= 0 && !tool; i--) {
				if (!lines[i].startsWith('{')) continue;
				let m; try { m = JSON.parse(lines[i]); } catch { continue; }
				const blocks = m?.message?.content; if (m?.type !== 'assistant' || !Array.isArray(blocks)) continue;
				for (let j = blocks.length - 1; j >= 0; j--) if (blocks[j]?.type === 'tool_use' && typeof blocks[j].name === 'string') { tool = blocks[j].name.slice(0, 60); break; }
			}
		} catch {} finally { await fh?.close().catch(() => {}); }
		S.tails.set(id, { size: st.size, mtime: st.mtimeMs, tool });
		return tool;
	}
}

// the same normalised messages getSubagentMessages gives, from a workflow agent's file. The SDK can walk nested folders too, but this pins the read
// to the one named run and checks the realpath stays inside this session's workflows folder (a symlink out reads as nothing)
export async function readAgentMessages(folder, run, agentId) {
	if (!RUN_RE.test(run) || !AGENT_RE.test(agentId)) return [];
	const file = agentFile(folder, run, agentId), root = await real(workflowsRoot(folder)), rf = await real(file);
	if (!root || !rf || path.dirname(path.dirname(rf)) !== root) return [];
	const st = await stat(rf); if (!st) return [];
	let text;
	if (st.size > READ_MAX) { const fh = await fsp.open(rf, 'r'); try { const b = Buffer.alloc(READ_MAX), r = await fh.read(b, 0, READ_MAX, st.size - READ_MAX); text = b.subarray(0, r.bytesRead).toString('utf8').split('\n').slice(1).join('\n'); } finally { await fh.close(); } }
	else text = await fsp.readFile(rf, 'utf8');
	const out = [];
	for (const line of text.split('\n')) {
		if (!line.startsWith('{')) continue;
		let m; try { m = JSON.parse(line); } catch { continue; }
		if ((m.type === 'user' || m.type === 'assistant') && m.message) out.push({ type: m.type, uuid: m.uuid, session_id: m.sessionId, message: m.message, parent_tool_use_id: null });
	}
	return out;
}
