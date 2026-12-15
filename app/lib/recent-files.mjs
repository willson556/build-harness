/* Files Ben opened in the viewer, on any device (Ben's task board, 2026-12-01: "make ctrl-g into a general search that searches
   transcripts and recently viewed files, meetings, etc"). The page posts each file it shows (POST /api/recent-files {path, name,
   kind, session}); ⌃G's search (public/js/search-all.js) asks GET /api/recent-files?q=&limit=.
   Only a record of what was opened: a path string, its name, the viewer's kind, the chat it was opened from and when. Opening one
   again goes back through /api/file and its rules, so a path here grants nothing. Newest first, one entry per path, MAX kept, in
   `file` (DATA_DIR/recent-files.json), loaded once, written async and coalesced. */
import fs from 'node:fs/promises';
import { fuzzyHas } from './search.mjs';

export const MAX = 400;
const clip = (t, n) => { t = String(t ?? ''); return t.length > n ? t.slice(0, n) : t; };
const KINDS = new Set(['dir', 'markdown', 'text', 'image', 'video', 'audio', 'pdf', 'binary', 'html']);

export class RecentFiles {
	constructor({ file, now = Date.now, max = MAX }) {
		Object.assign(this, { file, now, max });
		this.items = []; this.ready = null; this.saving = null; this.dirty = false;
	}
	load() {
		return (this.ready ||= fs.readFile(this.file, 'utf8').then((t) => {
			const j = JSON.parse(t);
			if (Array.isArray(j.items)) this.items = j.items.filter((x) => x && typeof x.path === 'string').slice(0, this.max);
		}).catch((e) => { if (e.code !== 'ENOENT') return fs.rename(this.file, this.file + '.corrupt').catch(() => {}); })); // unreadable: kept aside, not overwritten
	}
	save() {
		this.dirty = true;
		if (this.saving) return this.saving;
		this.saving = (async () => {
			while (this.dirty) {
				this.dirty = false;
				const tmp = this.file + '.tmp';
				await fs.writeFile(tmp, JSON.stringify({ items: this.items }), { mode: 0o600 }); await fs.rename(tmp, this.file);
			}
		})().catch((e) => console.error('[recent-files] save', e.message)).finally(() => { this.saving = null; });
		return this.saving;
	}
	// a file was shown: it moves to the top (count kept). Throws a 400-style error for a bad path.
	async add({ path, name, kind, session } = {}) {
		if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\0') || /[\r\n]/.test(path)) throw Object.assign(new Error('path: the file shown'), { status: 400 });
		await this.load();
		const old = this.items.findIndex((x) => x.path === path);
		const prev = old >= 0 ? this.items.splice(old, 1)[0] : null;
		const base = path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || path;
		const it = { path, name: clip(typeof name === 'string' && name.trim() ? name.trim() : base, 200), kind: KINDS.has(kind) ? kind : prev?.kind || null,
			session: typeof session === 'string' && /^[0-9a-f-]{36}$/.test(session) ? session : prev?.session || null, at: this.now(), n: (prev?.n || 0) + 1 };
		this.items.unshift(it);
		if (this.items.length > this.max) this.items.length = this.max;
		this.save();
		return it;
	}
	async remove(path) {
		await this.load();
		const i = this.items.findIndex((x) => x.path === path);
		if (i < 0) return false;
		this.items.splice(i, 1); this.save(); return true;
	}
	// newest first; with q, every word must be in the name or path (case-insensitive), a name hit ranks above a path-only one
	async list({ q = '', limit = 50 } = {}) {
		await this.load();
		const lim = Math.max(1, Math.min(200, Number(limit) || 50));
		const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
		if (!words.length) return { items: this.items.slice(0, lim), total: this.items.length };
		const hits = [];
		for (const [i, x] of this.items.entries()) {
			const nm = x.name.toLowerCase(), p = x.path.toLowerCase();
			let score = 0, ok = true;
			for (const w of words) { if (nm.includes(w)) score += nm.startsWith(w) ? 3 : 2; else if (p.includes(w)) score += 1; else { ok = false; break; } }
			if (ok) hits.push({ x, score, i });
		}
		if (hits.length < 3) { // (almost) nothing: a name a typo away counts too, below any plain hit
			const seen = new Set(hits.map((h) => h.i));
			for (const [i, x] of this.items.entries()) {
				if (seen.has(i)) continue;
				const nm = x.name.toLowerCase(), p = x.path.toLowerCase();
				let score = 0, ok = true;
				for (const w of words) { if (nm.includes(w)) score += 2; else if (p.includes(w)) score += 1; else if (fuzzyHas(w, nm)) score += 0.5; else { ok = false; break; } }
				if (ok && score) hits.push({ x: { ...x, fuzzy: true }, score: score / 2, i });
			}
		}
		hits.sort((a, b) => b.score - a.score || a.i - b.i);
		return { items: hits.slice(0, lim).map((h) => h.x), total: hits.length };
	}
}
