/* Nested projects for the Move sheet's suggestions (Ben, 2026-12-16: "the project picker should tab complete and also show nested
   projects in suggestions"): the folders ONE level inside each workspace project (work/blog, tools/notify), so typing
   "blog" finds them without typing the parent first. Never recursive: one readdir per top-level project, at most two at once
   (a stalled NFS readdir holds one of libuv's four threads), each raced against a timeout, the whole pass at most once per TTL and
   never twice at a time. list() is synchronous and only reads the cache (it starts a refresh in the background when stale), so the
   request path never waits on the NAS. Folders that are plainly parts of a project rather than projects (src, docs, test,
   node_modules, Xcode bundles…) are left out; dot and underscore folders too. */
import { promises as fs } from 'node:fs';
import path from 'node:path';

// folder names that are the inside of a project, not a project of their own (compared lower-case)
const PARTS = new Set(['node_modules', 'src', 'lib', 'libs', 'docs', 'doc', 'test', 'tests', 'uitests', 'spec', 'scripts', 'dist', 'build',
	'out', 'bin', 'obj', 'target', 'data', 'logs', 'log', 'tmp', 'temp', 'cache', 'assets', 'static', 'public', 'vendor', 'venv', 'env',
	'__pycache__', 'sources', 'resources', 'shared', 'common', 'include', 'config', 'deploy', 'fixtures', 'examples', 'screenshots', 'shots',
	'coverage', 'scratch', 'notes', 'runs', 'routes', 'app', 'server', 'client', 'web', 'www', 'images', 'img', 'fonts', 'widgets', 'watch',
	'share', 'sharekit', 'pages', 'components', 'utils', 'migrations', 'backup', 'backups', 'archive', 'old']);
// parents whose folders are not projects: `pages` holds one folder per published web page (a hundred of them on the main host)
const NOT_PARENTS = new Set(['pages', 'artifacts']);
export const nestedName = (n) => !n.startsWith('.') && !n.startsWith('_') && !PARTS.has(n.toLowerCase()) && !/\.(xcodeproj|xcworkspace|xcassets|lproj|app|egg-info)$/i.test(n);

export class NestedProjects {
	/** @param {{ root: string, tops: () => string[], ttl?: number, wait?: number, max?: number }} o */
	constructor({ root, tops, ttl = 300_000, wait = 3000, max = 400 }) {
		Object.assign(this, { root, tops, ttl, wait, max });
		this.items = []; this.at = 0; this.flight = null; this.pending = new Set(); // folders whose readdir outlived its timeout and still holds a thread
	}
	// [{ name: 'parent/child', path, parent }], sorted by name; [] until the first pass is done
	list() { if (Date.now() - this.at > this.ttl) this.refresh(); return this.items; }
	refresh() {
		if (this.flight) return this.flight;
		const tops = (this.tops() || []).filter((t) => !NOT_PARENTS.has(t)), found = []; let stalled = false;
		if (!tops.length) return Promise.resolve(); // the top-level list is not in yet (a slow boot): the next list() tries again
		if (this.pending.size) { this.at = Date.now(); return Promise.resolve(); } // an earlier pass's readdir is still stuck: the NAS is stalling, start nothing new
		this.at = Date.now(); // a failed or slow pass is not retried before the TTL either
		const one = async (top) => {
			const dir = path.join(this.root, top);
			this.pending.add(dir);
			const read = fs.readdir(dir, { withFileTypes: true }).catch(() => []).finally(() => this.pending.delete(dir));
			const ents = await Promise.race([read, new Promise((r) => { const t = setTimeout(() => r(null), this.wait); t.unref?.(); })]);
			if (!ents) { stalled = true; return; } // slow: the NAS is stalling; this pass stops here (the readdir finishes on its own) and keeps what it found
			for (const e of ents) if (e.isDirectory() && nestedName(e.name)) found.push({ name: `${top}/${e.name}`, path: path.join(dir, e.name), parent: top }); // symlinks are not followed (no stat per entry)
		};
		const run = async () => { for (let i = 0; i < tops.length && !stalled; i += 2) await Promise.all(tops.slice(i, i + 2).map(one)); };
		this.flight = run().then(() => { if (stalled && this.items.length) return; /* keep the last whole list over a part */ this.items = found.sort((a, b) => a.name.localeCompare(b.name)).slice(0, this.max); }, () => {}).finally(() => { this.flight = null; });
		return this.flight;
	}
}
