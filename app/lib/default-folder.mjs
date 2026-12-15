/* A default working folder per Claude profile (Ben, 2026-12-03, task board: "let Ben set a default working folder per Claude profile
   (personal and work) in app settings. A new chat started without a project should land in that folder instead of Home").
   Stored in DATA/prefs.json as newFolders: { <account>: absolute path } (no entry = Home, as before). Used by:
   - POST /api/sessions with no cwd (the new_chat tool with no project, any API caller),
   - the dispatcher (lib/board.mjs) for a thought that names no project,
   - the page's New chat list, which preselects it (GET /api/projects answers `defaults`).
   Fallback: a folder that is gone (or a disk that does not answer within `wait`) means Home, and the page says so beside the setting.
   The existence check is one stat per profile, cached for `ttl` (5 s), so the request path never waits on a stalled NAS twice in a row. */
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { moveFolder } from './folders.mjs';

const inside = (a, b) => a === b || a.startsWith(b + path.sep);
// the board's catalog entry for a folder: the folder itself, else the deepest project it sits inside (never Home)
export function projectFor(dir, catalog) { return catalog.find((x) => x.path === dir) || catalog.filter((x) => x.name !== 'Home' && inside(dir, x.path)).sort((a, b) => b.path.length - a.path.length)[0]; }
// how a card names it: Home, the project's name, or the folder's own name
export function folderName(dir, catalog, home) { const pr = projectFor(dir, catalog); return dir === home ? 'Home' : pr?.path === dir ? pr.name : path.basename(dir); }
const tilde = (p, home) => (p === home ? '~' : p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);

/* What a PUT /api/prefs { newFolder, account } stores: '' clears it (Home); anything else goes through moveFolder() (a bare name is a
   workspace folder, ~/… or a full path anywhere) and must be an existing folder. Never makes one. */
export async function cleanNewFolder(raw, { home, projects, scratch }) {
	if (typeof raw !== 'string') throw Object.assign(new Error('newFolder is a folder path, or empty for Home'), { status: 400 });
	const t = raw.trim();
	if (!t || t === '~' || path.resolve(t) === path.resolve(home)) return '';
	return (await moveFolder(t, { home, projects, scratch, create: false })).cwd;
}

export class DefaultFolders {
	// prefs: () => the stored map; home: the fallback; stat: fs.stat (tests swap it); wait: ms before a slow disk counts as missing
	// projects, scratch: moveFolder()'s roots for a typed name; accounts: () => the profile names
	constructor({ prefs, home, projects = home, scratch = null, accounts = () => [], stat = (p) => fs.stat(p), wait = 1500, ttl = 5_000, now = Date.now }) {
		Object.assign(this, { prefs, home, projects, scratch, accounts, stat, wait, ttl, now }); this.seen = new Map(); // path -> { ok, why, at, flight }
	}
	// PUT /api/prefs { newFolder, account }: P is prefs.json's object, ev the feed event (both changed in place)
	async put(P, b, ev) {
		if (!this.accounts().includes(b.account)) throw Object.assign(new Error('unknown account'), { status: 400 });
		const f = await cleanNewFolder(b.newFolder, this);
		P.newFolders = { ...(P.newFolders || {}) }; if (f) { P.newFolders[b.account] = f; this.seen.delete(f); } else delete P.newFolders[b.account];
		ev.newFolders = P.newFolders;
	}
	set(account) { const m = this.prefs() || {}; const p = Object.hasOwn(m, account) ? m[account] : ''; return typeof p === 'string' && p ? p : null; }
	async check(p) {
		const s = this.seen.get(p);
		if (s && this.now() - s.at < this.ttl) return s;
		if (s?.flight) return s.flight;
		let timer;
		const flight = Promise.race([
			this.stat(p).then((st) => (st.isDirectory() ? { ok: true } : { ok: false, why: 'not a folder' }), (e) => ({ ok: false, why: e.code === 'ENOENT' ? 'missing' : e.code || 'unreadable' })),
			new Promise((r) => { timer = setTimeout(() => r({ ok: false, why: 'slow' }), this.wait); timer.unref?.(); }),
		]).then((r) => { clearTimeout(timer); const out = { ...r, at: this.now() }; this.seen.set(p, out); return out; });
		this.seen.set(p, { ...(s || { ok: true }), at: s?.at ?? -Infinity, flight });
		return flight;
	}
	// { cwd: where a new chat goes, set: the stored folder or null, missing: true when it is set but cannot be used now, why }
	async resolve(account) {
		const set = this.set(account);
		if (!set) return { cwd: this.home, set: null, missing: false };
		const r = await this.check(set);
		return r.ok ? { cwd: set, set, missing: false } : { cwd: this.home, set, missing: true, why: r.why };
	}
	// the same without waiting (the dispatcher's card text): the last check's answer, and a fresh check started if it is old
	peek(account) {
		const set = this.set(account); if (!set) return this.home;
		const s = this.seen.get(set); if (!s || this.now() - s.at >= this.ttl) this.check(set).catch(() => {});
		return s && s.ok === false ? this.home : set;
	}
	// GET /api/projects: { <account>: { path, hint, missing, why } } for the accounts that have one
	async status(accounts = this.accounts()) {
		const out = {};
		await Promise.all(accounts.map(async (a) => { const r = await this.resolve(a); if (r.set) out[a] = { path: r.set, hint: tilde(r.set, this.home), missing: r.missing, ...(r.why ? { why: r.why } : {}) }; }));
		return out;
	}
}
