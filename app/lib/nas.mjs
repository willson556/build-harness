// Filesystem checks that may land on the NAS (NFS hard mount: a stalled server blocks the call for minutes, and a sync call
// blocks the whole event loop). Each probe runs through fs.promises, raced against a timer, with at most one call in flight per
// key and a small global cap: a hung call keeps its libuv thread (the pool has 4) until the mount answers, so a probe past the
// cap is refused at once instead of queueing behind it. (architecture review, 2026-11-25)
import { promises as fsp, readdirSync, lstatSync, readlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// In-flight NAS calls in all, at most 3 by default (libuv's pool is 4 threads; the unit also raises it). One slot is kept for
// secret-file checks: other callers (DirCache...) may hold MAX_PROBES - 1 and are refused at once past that; a secret check past
// the cap waits in a FIFO queue (up to its waitMs) and a freed slot goes straight to the first waiter.
export const MAX_PROBES = Math.max(2, Number(process.env.NAS_MAX_PROBES) || 3);
const inflight = new Map(); // key -> Promise<{ ok, value?, err?, timedOut? }>
let active = 0; // underlying calls still running (a timed-out one counts until it really settles)
const waiters = []; // FIFO of { resolve, timer } for secret checks waiting for a slot
const limitFor = (secret) => (secret ? MAX_PROBES : MAX_PROBES - 1);
export const probeStats = () => ({ active, keys: inflight.size, waiting: waiters.length });

function release() {
	active--;
	while (waiters.length && active < limitFor(true)) {
		const w = waiters.shift();
		clearTimeout(w.timer);
		active++;
		w.resolve(true);
	}
}
function acquire(secret, waitMs) {
	if (active < limitFor(secret)) { active++; return Promise.resolve(true); }
	if (!secret || !(waitMs > 0)) return Promise.resolve(false);
	return new Promise((resolve) => {
		const w = { resolve, timer: null };
		w.timer = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); resolve(false); }, waitMs);
		w.timer.unref?.();
		waiters.push(w);
	});
}

// run fn() once per key at a time; resolves { ok:true, value } | { ok:false, err } | { ok:false, timedOut:true } | { ok:false, busy:true }
// opts { secret, waitMs }: a secret check may use the reserved slot and wait up to waitMs for one. The timeout counts from the call.
export function probe(key, fn, timeoutMs = 2000, { secret = false, waitMs = 0 } = {}) {
	let p = inflight.get(key);
	if (!p) {
		const started = (async () => {
			if (!(await acquire(secret, waitMs))) return { ok: false, busy: true };
			try { return await Promise.resolve().then(fn).then((value) => ({ ok: true, value }), (err) => ({ ok: false, err })); }
			finally { release(); }
		})();
		p = started;
		inflight.set(key, p);
		p.finally(() => { if (inflight.get(key) === p) inflight.delete(key); }).catch(() => {});
	}
	let timer;
	const late = new Promise((r) => { timer = setTimeout(() => r({ ok: false, timedOut: true }), timeoutMs + (secret ? waitMs : 0)); timer.unref?.(); });
	return Promise.race([p, late]).finally(() => clearTimeout(timer));
}
export const nasStat = (p, { timeoutMs } = {}) => probe('stat:' + p, () => fsp.stat(p), timeoutMs);
export const nasAccess = (p, { timeoutMs } = {}) => probe('access:' + p, () => fsp.access(p), timeoutMs);
export const nasRealpath = (p, { timeoutMs, secret, waitMs } = {}) => probe('real:' + p, () => fsp.realpath(p), timeoutMs, { secret, waitMs });
// Which paths count as NAS: /mnt/..., PROJECTS_DIR, and anything under a top-level $HOME symlink whose target lies under /mnt
// (/home/me/workspace -> /srv/workspace). Found once, synchronously, on local disk only: readdir of $HOME, lstat and
// readlink of its entries, never a stat through them.
export function findNasRoots(home = os.homedir(), projectsDir = process.env.PROJECTS_DIR) {
	const roots = new Set();
	if (projectsDir) roots.add(path.resolve(projectsDir));
	try {
		for (const name of readdirSync(home)) {
			const p = path.join(home, name);
			try {
				if (!lstatSync(p).isSymbolicLink()) continue;
				const target = path.resolve(home, readlinkSync(p));
				if (target === '/mnt' || target.startsWith('/mnt/')) roots.add(p);
			} catch {}
		}
	} catch {}
	return [...roots];
}
let nasRoots = findNasRoots();
export const setNasRoots = (r) => { nasRoots = r; };
export const onNas = (p) => typeof p === 'string' && (/^\/mnt\//.test(p) || nasRoots.some((r) => p === r || p.startsWith(r + '/')));

// does this folder exist? A cache that callers only read: list() asks on every call. Unknown or timed out keeps the last answer
// (true when there is none); an entry older than ttl is refreshed in the background.
export class DirCache {
	constructor({ ttlMs = 60_000, timeoutMs = 2000, check = nasAccess } = {}) { this.map = new Map(); this.ttlMs = ttlMs; this.timeoutMs = timeoutMs; this.check = check; }
	has(p) {
		const e = this.map.get(p), now = Date.now();
		if (!e || now - e.at > this.ttlMs) this.refresh(p);
		return e ? e.ok : true;
	}
	refresh(p) {
		const e = this.map.get(p);
		if (e?.busy) return;
		const ent = e || { ok: true, at: 0 }; ent.busy = true; this.map.set(p, ent);
		this.check(p, { timeoutMs: this.timeoutMs }).then((r) => {
			ent.busy = false;
			if (r.ok) { ent.ok = true; ent.at = Date.now(); }
			else if (r.err) { ent.ok = r.err.code === 'ENOENT' || r.err.code === 'ENOTDIR' ? false : ent.ok; ent.at = Date.now(); }
			else ent.at = Date.now() - this.ttlMs + 5000; // timed out or refused: keep the answer, look again in ~5 s
		});
	}
}
