// Living sidebar marks (Ben, 2026-11-19, picked "G" from workspace/pages/build-ident-motion: "living pixels with frame and
// constellations", dots = "Files + calls"; then "we should be able to tell if it is stuck or thrashing visually"). One small
// JSON answer, GET /api/pulse, for the chats that are awake and working: what the sidebar's mark needs to come alive, nothing
// else. The visualizer's feed (lib/viz.mjs) is far heavier (child processes, open files, sockets, transcript tails), so this
// reads only each scope's cpu.stat and memory.current, and reuses the visualizer's per-view scan (agentFrom, cached by seq).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { agentFrom } from './viz.mjs';

const CALL_MS = 90_000, FILE_MS = 150_000, MAX_CALLS = 24, MAX_FILES = 12;
export const STUCK = { quietFrom: Number(process.env.PULSE_QUIET_MS) || 60_000, quietFull: (Number(process.env.PULSE_QUIET_MS) || 60_000) * 4, busyCpu: 3 }; // PULSE_QUIET_MS: tests shorten it // ms of silence before it starts to look slow / fully stuck; CPU % that counts as busy
export const THRASH = { window: 12, spanMs: 5 * 60_000, minErrs: 3, minRepeats: 4, at: .35 };

const hashUnit = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; };

// Is a working chat stuck or thrashing? Pure: what the page shows, and why in words.
// - stuck: no message from claude for a while and nothing busy (no open call burning CPU); also the API retrying.
// - thrash: among its last calls, many failed, or the same call over and over.
// Returns { s: 'ok'|'slow'|'stuck'|'thrash', level 0..1, why }.
export function healthOf({ now, working, quiet, cpu, activity, calls }) {
	if (!working) return { s: 'ok', level: 0, why: '' };
	if (activity?.kind === 'retry') return { s: 'stuck', level: .8, why: `the API is retrying${activity.attempt ? ` (attempt ${activity.attempt}${activity.max ? ' of ' + activity.max : ''})` : ''}` };
	const open = calls.filter((c) => c.open && !c.by), busy = cpu != null && cpu >= STUCK.busyCpu;
	let stuck = null;
	if (quiet >= STUCK.quietFrom && activity?.kind !== 'compacting' && !(open.length && busy)) {
		const level = Math.min(1, (quiet - STUCK.quietFrom) / (STUCK.quietFull - STUCK.quietFrom));
		const mins = quiet >= 120_000 ? `${Math.round(quiet / 60_000)} min` : `${Math.round(quiet / 1000)} s`;
		const what = open.length ? `${open[0].label || open[0].tool}: nothing` : 'nothing';
		stuck = { s: level >= 1 ? 'stuck' : 'slow', level, why: `${what} for ${mins}${cpu != null ? `, CPU ${Math.round(cpu)}%` : ''}` };
	}
	if (stuck?.s === 'stuck') return stuck;
	const recent = calls.filter((c) => !c.by && c.at && now - c.at < THRASH.spanMs && !c.open).slice(0, THRASH.window);
	let thrash = null;
	if (recent.length >= 4) {
		const errs = recent.filter((c) => c.err).length, n = recent.length;
		const same = new Map(); for (const c of recent) { const k = c.tool + '\x1f' + c.label; same.set(k, (same.get(k) || 0) + 1); }
		const [rk, reps] = [...same].sort((a, b) => b[1] - a[1])[0];
		const eScore = errs >= THRASH.minErrs ? errs / n : 0, rScore = reps >= THRASH.minRepeats ? Math.min(1, (reps - 2) / n * 1.5) : 0;
		const score = Math.max(eScore, rScore);
		if (score >= THRASH.at) thrash = { s: 'thrash', level: Math.min(1, (score - THRASH.at) / (1 - THRASH.at) * .7 + .3), why: eScore >= rScore ? `${errs} of its last ${n} calls failed` : `the same call ${reps} times: ${rk.split('\x1f')[1] || rk.split('\x1f')[0]}` };
	}
	return thrash || stuck || { s: 'ok', level: 0, why: '' };
}

// one entry per working chat, ages in ms relative to the answer (the page's clock may differ from the server's)
export function pulseOf(v, use, now = Date.now()) {
	const live = v.live; if (!live) return null;
	const a = agentFrom(v), st = v.status();
	const u = use?.get(v.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8));
	const calls = a.calls.filter((c) => !c.by && c.at && (c.open || now - c.at < CALL_MS)).slice(0, MAX_CALLS);
	const files = [], seen = new Set();
	for (const t of a.touches) {
		if (t.by || !t.at || (!t.open && now - t.at > FILE_MS) || seen.has(t.path)) continue;
		seen.add(t.path); if (files.length >= MAX_FILES) break;
		const dir = t.path.startsWith('@') ? t.path.split(':')[0] : path.dirname(t.path);
		files.push({ d: Math.round(hashUnit(dir) * 1000) / 1000, h: Math.round(hashUnit(t.path) * 1000) / 1000, kind: t.op === 'bash' ? 'command' : t.op, age: now - t.at, open: Boolean(t.open), call: t.call.slice(-8) });
	}
	const mine = a.plan.filter((x) => !x.by), bar = (st.progress || []).find((p) => !p.done);
	const frac = bar ? (bar.frac ?? bar.fraction ?? null) : null;
	const part = v.partial, working = Boolean(live.working);
	const quiet = now - (live.lastActivity || now);
	const cpu = u?.cpu ?? null;
	return {
		id: v.id, working, cpu: cpu == null ? null : Math.round(cpu * 10) / 10, ram: u ? u.ram : null,
		think: Boolean(working && part?.thought && !part.text), act: live.activity?.kind || null, quiet,
		calls: calls.map((c) => ({ id: c.id.slice(-8), kind: c.kind, age: now - c.at, open: c.open, err: c.err })),
		files, plan: mine.length ? [mine.filter((x) => x.status === 'completed').length, mine.length] : null,
		prog: typeof frac === 'number' ? Math.max(0, Math.min(1, frac)) : null, subs: a.subagents.length,
		health: healthOf({ now, working, quiet, cpu, activity: live.activity, calls: a.calls })
	};
}

// cpu.stat and memory.current per chat scope, its own previous reading (the visualizer keeps its own), shared for 1.5 s
let prev = new Map(), prevAt = 0, shared = null, sharedAt = 0;
async function readLoad(root) {
	const out = new Map(), now = Date.now(), next = new Map();
	let names = [];
	try { names = (await fs.readdir(root)).filter((n) => /^build-chat-[A-Za-z0-9]+-[a-z0-9]+\.scope$/.test(n)); } catch { return out; }
	const dt = (now - prevAt) * 1000;
	await Promise.all(names.map(async (n) => {
		try {
			const [cpu, mem] = await Promise.all([fs.readFile(path.join(root, n, 'cpu.stat'), 'utf8'), fs.readFile(path.join(root, n, 'memory.current'), 'utf8')]);
			const usec = Number(/usage_usec (\d+)/.exec(cpu)?.[1] || 0), key = n.split('-')[2];
			next.set(n, usec);
			const was = prev.get(n), o = out.get(key) || { cpu: null, ram: 0 };
			o.ram += Number(mem.trim()) || 0;
			if (was != null && dt > 0) o.cpu = (o.cpu || 0) + Math.max(0, (usec - was) / dt * 100);
			out.set(key, o);
		} catch {}
	}));
	if (now - prevAt >= 500) { prev = next; prevAt = now; }
	return out;
}
function loadRoot() {
	const uid = process.getuid?.() ?? 1000;
	return process.env.PULSE_CGROUP || `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/build.slice/build-chats.slice`; // the same slice lib/viz.mjs reads
}
export function chatLoad(root) {
	if (root) return readLoad(root);
	if (!shared || Date.now() - sharedAt > 1500) { shared = readLoad(loadRoot()); sharedAt = Date.now(); }
	return shared;
}

export async function pulseSnapshot(chat) {
	const now = Date.now(), use = await chatLoad(), chats = [];
	for (const v of chat.views.values()) {
		if (!v.live?.working) continue;
		try { const p = pulseOf(v, use, now); if (p) chats.push(p); } catch (e) { console.error('[pulse]', v.id, e?.message); }
	}
	return { now, chats };
}
