// The Markdown canvas: the file viewer's edit mode (Ben, 2026-12-03/04: "canvas capability", "treated like a pane like the
// fileviewer view today"). Which files Ben may edit from his page, and the save itself. The page (public/js/canvas.js) autosaves
// about 300 ms after typing stops; every save names the hash of the text it started from, and a file that changed on disk since
// (Claude, a script, another device) is never overwritten: the answer is a conflict with the text on disk, which the page merges.
// Safety (proposal docs/research/2026-12-03-md-editor-proposal.md, "What stays safe"):
// - only .md / .markdown files that already exist, under the workspace (realpath), never in .git or node_modules, never a path the
//   viewer's deny list hides (applied here even when FILE_HIDE is off), never a remote host, at most CANVAS_MAX bytes;
// - a backup of the text on disk before it is overwritten, coalesced (one per BACKUP_EVERY while typing goes on, since a save runs
//   about once a second), kept under DATA_DIR/canvas/backups/<hash of the path>/ (the newest BACKUP_KEEP per file), never beside the
//   file; the page also sends the text it had before an outside change landed (backupText), so Claude's edits can be undone;
// - the new text goes to a temp file in the same folder, renamed over the old one, with the old file's mode.
// Async fs only (the workspace is a hard NFS mount); saves of one file run one after another.
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { within, hidden } from './files.mjs';

export const CANVAS_MAX = 2 << 20;
export const BACKUP_KEEP = 50, BACKUP_EVERY = 5 * 60_000;
const EXT = /\.(md|markdown)$/i;
export const hashOf = (s) => createHash('sha1').update(s, 'utf8').digest('hex');
// text the page can edit and write back unchanged: valid UTF-8 (a Latin-1 file would be re-encoded) and one kind of line end (a
// textarea turns \r\n into \n; a file that is all \r\n is written back with \r\n by the page, a mixed one cannot be)
export function textProblem(buf, text = buf.toString('utf8')) {
	if (!Buffer.from(text, 'utf8').equals(buf)) return 'not UTF-8 text';
	if (text.includes('\r') && /(^|[^\r])\n|\r(?!\n)/.test(text)) return 'mixed line endings';
	return null;
}
let tmpN = 0;
export class CanvasError extends Error { constructor(status, message) { super(message); this.status = status; } }

// A reason when the real (symlink-resolved, absolute) path may not be written from the page, else null. Pure (test/canvas.test.mjs).
export function notWritable(real, { projects, rules }) {
	if (!projects) return 'no workspace folder is set';
	if (typeof real !== 'string' || !path.isAbsolute(real)) return 'an absolute path';
	if (real === projects || !within(real, projects)) return 'only files in the workspace can be edited here';
	if (!EXT.test(real)) return 'only Markdown files (.md, .markdown) can be edited here';
	if (path.relative(projects, real).split(path.sep).some((s) => s === '.git' || s === 'node_modules')) return 'not inside .git or node_modules';
	if (hidden(real, rules)) return 'hidden: may hold secrets';
	return null;
}

export class Canvas {
	// projects: the workspace's realpath; rules: the viewer's FILE_RULES (home, roots) for hidden(); dataDir: build's DATA_DIR
	constructor({ projects, rules, dataDir, now = Date.now, keep = BACKUP_KEEP, every = BACKUP_EVERY }) {
		Object.assign(this, { projects, rules, now, keep, every });
		this.dir = path.join(dataDir, 'canvas', 'backups');
		this.last = new Map(); // real path -> when its last coalesced backup was written
		this.q = new Map(); // real path -> the save running for it
	}
	why(real) { return notWritable(real, { projects: this.projects, rules: this.rules }); }
	// what /api/file adds to a Markdown answer: may the page edit it, and the hash of the text it is showing
	meta(real, text, buf = Buffer.from(text, 'utf8')) { return this.why(real) || textProblem(buf, text) ? { writable: false } : { writable: true, hash: hashOf(text) }; }
	async resolve(p) {
		if (typeof p !== 'string' || !path.isAbsolute(p)) throw new CanvasError(400, 'an absolute path');
		if (hidden(path.resolve(p), this.rules)) throw new CanvasError(403, 'hidden: may hold secrets');
		let real; try { real = await fs.realpath(p); } catch { throw new CanvasError(404, 'not found (the canvas edits files that exist)'); }
		const why = this.why(real); if (why) throw new CanvasError(403, why);
		const st = await fs.stat(real);
		if (!st.isFile()) throw new CanvasError(400, 'not a file');
		if (st.size > CANVAS_MAX) throw new CanvasError(413, 'too big to edit here');
		return { real, st };
	}
	// PUT /api/canvas/save {path, text, base}: {ok, hash, size, mtime} or {conflict, text, hash, size, mtime} (the file changed on disk)
	async save(b) {
		const lex = typeof b?.path === 'string' ? path.resolve(b.path) : '', key = await fs.realpath(lex).catch(() => lex); // one queue per file however the path is spelled
		const run = (this.q.get(key) || Promise.resolve()).catch(() => {}).then(() => this.#save(b || {}));
		this.q.set(key, run);
		run.then(() => {}, () => {}).finally(() => { if (this.q.get(key) === run) this.q.delete(key); });
		return run;
	}
	async #save({ path: p, text, base }) {
		if (typeof text !== 'string') throw new CanvasError(400, 'text: the new content');
		if (Buffer.byteLength(text) > CANVAS_MAX) throw new CanvasError(413, 'too big to save here');
		const { real, st } = await this.resolve(p);
		const buf = await fs.readFile(real), cur = buf.toString('utf8'), curHash = hashOf(cur);
		const bad = textProblem(buf, cur); if (bad) throw new CanvasError(415, `${bad}: edit this file elsewhere`);
		if (base !== curHash) return { conflict: true, text: cur, hash: curHash, size: st.size, mtime: st.mtimeMs };
		if (text === cur) return { ok: true, same: true, hash: curHash, size: st.size, mtime: st.mtimeMs };
		await this.backup(real, cur, 'before-ben').catch((e) => console.warn('canvas backup', e?.message));
		const tmp = path.join(path.dirname(real), `.${path.basename(real)}.canvas-${process.pid}-${this.now()}-${++tmpN}.tmp`);
		try { await fs.writeFile(tmp, text, { mode: st.mode & 0o7777 }); await fs.chmod(tmp, st.mode & 0o7777); await fs.rename(tmp, real); } catch (e) { await fs.unlink(tmp).catch(() => {}); throw e; }
		const st2 = await fs.stat(real);
		return { ok: true, hash: hashOf(text), size: st2.size, mtime: st2.mtimeMs };
	}
	// POST /api/canvas/backup {path, text}: the page's text from just before an outside change landed (Claude's edit, say)
	async backupText({ path: p, text }) {
		if (typeof text !== 'string' || Buffer.byteLength(text) > CANVAS_MAX) throw new CanvasError(400, 'text');
		const { real } = await this.resolve(p);
		return { ok: true, file: await this.backup(real, text, 'before-change', true) };
	}
	// coalesced unless forced; prunes to the newest `keep`
	async backup(real, text, who, force = false) {
		const now = this.now();
		if (!force && now - (this.last.get(real) || 0) < this.every) return null;
		this.last.set(real, now);
		const d = path.join(this.dir, hashOf(real).slice(0, 16));
		await fs.mkdir(d, { recursive: true });
		await fs.writeFile(path.join(d, 'path.txt'), real + '\n').catch(() => {});
		const name = `${new Date(now).toISOString().replace(/[:.]/g, '-')}-${String(++tmpN).padStart(4, '0')}-${who}.md`; // the counter: two in the same ms never collide
		await fs.writeFile(path.join(d, name), text);
		const all = (await fs.readdir(d)).filter((f) => f.endsWith('.md')).sort(); // Ben's and outside-change backups pruned apart, so a burst of
		for (const kind of [true, false]) { const these = all.filter((f) => f.endsWith('-before-change.md') === kind); for (const f of these.slice(0, Math.max(0, these.length - this.keep))) await fs.unlink(path.join(d, f)).catch(() => {}); } // Claude's edits never pushes Ben's out
		return name;
	}
}
