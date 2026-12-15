// Where Move may take a chat besides the picker's folders (Ben, 2026-11-30, task board: "Chats should be able to be moved to any
// arbitrary folder, so that a new project can be made"). moveFolder() turns what was typed into an absolute folder:
//   - a bare name or relative path ("my-app", "tools/foo")  -> under the workspace (PROJECTS): a new project when it is new
//   - "~", "~/x" or an absolute path                          -> that folder, anywhere on the box
// An existing folder is used as it is. A missing one may be made only with `create`, and only where a new project belongs: inside
// the workspace, Scratch, /tmp, or the home folder (never straight in it, Ben's rule against clutter at the top of ~, and never under
// a hidden folder there such as ~/.ssh or ~/.config). Those rules are judged on the real path (symlinks followed as far as the path
// exists). Nothing is made here: the answer carries make(), which the caller runs only once the move itself has passed its checks
// (chat.move/moveSoon `prepare`), so a refused move leaves no folder behind. All IO is async, and nothing here lists a folder.
import { promises as fs } from 'node:fs';
import path from 'node:path';

const err = (status, message) => Object.assign(new Error(message), { status });
const inside = (p, root) => Boolean(root) && (p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
const real = async (p) => { try { return await fs.realpath(p); } catch { return path.resolve(p); } };
// the real path of a folder that does not exist yet: its deepest existing ancestor resolved, the rest appended
async function realMissing(abs) {
	let base = abs; const rest = [];
	for (;;) {
		try { return path.join(await fs.realpath(base), ...rest); } catch (e) { if (e.code !== 'ENOENT') throw err(400, `cannot use ${abs}: ${e.code || e.message}`); }
		const up = path.dirname(base); if (up === base) return abs;
		rest.unshift(path.basename(base)); base = up;
	}
}

/** @returns {Promise<{ cwd: string, created: boolean, make: null | (() => Promise<void>) }>} */
export async function moveFolder(want, { create = false, home, projects, scratch, tmp = '/tmp', refresh = null }) {
	const raw = String(want ?? '').trim();
	if (!raw) throw err(400, 'say which folder');
	if (raw.includes('\0') || raw.length > 1024) throw err(400, 'that is not a folder path');
	let abs;
	if (raw === '~' || raw.startsWith('~/')) abs = path.resolve(home, raw.slice(2));
	else if (path.isAbsolute(raw)) abs = path.resolve(raw);
	else {
		abs = path.resolve(projects, raw);
		if (!inside(abs, path.resolve(projects)) || abs === path.resolve(projects)) throw err(400, 'a name or relative path has to stay inside the workspace');
	}
	let st = null;
	try { st = await fs.stat(abs); } catch (e) { if (e.code !== 'ENOENT') throw err(400, `cannot use ${abs}: ${e.code || e.message}`); }
	if (st) { if (!st.isDirectory()) throw err(400, `${abs} is a file, not a folder`); return { cwd: abs, created: false, make: null }; }
	if (!create) throw err(400, `there is no folder ${abs}`);
	const [r, H, P, S, T] = await Promise.all([realMissing(abs), real(home), real(projects), scratch ? real(scratch) : null, tmp ? real(tmp) : null]);
	const underHome = inside(r, H) && r !== H && (() => { const parts = path.relative(H, r).split(path.sep); return parts.length > 1 && !parts[0].startsWith('.'); })();
	if ([P, S, T].some((x) => x && inside(r, x) && r !== x)) { /* a project place */ }
	else if (path.dirname(r) === H) throw err(400, `not making a new folder straight in ${H}: put it in the workspace (type just a name) or deeper`);
	else if (!underHome) throw err(400, `new folders go in the workspace, Scratch, ${tmp} or a visible folder in your home folder; ${abs} is not in one`);
	const make = async () => {
		try { await fs.mkdir(abs, { recursive: true }); } catch (e) { throw err(400, `could not make ${abs}: ${e.code || e.message}`); }
		if (refresh && inside(r, P)) await refresh(); // a new workspace project ("a/b" makes a too): in the picker at once
	};
	return { cwd: abs, created: true, make };
}

/* Path completion for New session and Move (Ben, 2026-11-30, task board: "typing a project folder or path starts doing path completion
   or fuzzy matching projects when starting or moving a chat"; and "completions should show even for folders that have no chats yet").
   completeFolder("~/pro") lists the sub-folders of the typed folder whose names start with (then contain) the last part, from the disk,
   so a folder with no chats shows like any other. A bare name with a slash ("build-harness/ap") is under the workspace, as moveFolder()
   reads it. One readdir of ONE folder per call (never recursive), raced against a timeout so a stalled NAS answers "slow" instead of
   holding the request, and one call per folder at a time (a stalled readdir holds a libuv thread whether or not we wait for it). */
const LISTING = new Map(); // folder -> its readdir in flight
const COMPLETE_MAX = 40, COMPLETE_WAIT = 2500, STAT_MAX = 60, LISTING_MAX = 2; // LISTING_MAX: folders listed at once (a stalled NFS readdir holds one of libuv's 4 threads)
export const pathLike = (t) => /^(~(\/|$)|\/)/.test(t) || (t.includes('/') && !/\s/.test(t)); // "~5 people" is a thought, not a path // keep in step with looksLikePath in public/js/chat-sheets.js
const tilde = (p, home) => (p === home ? '~' : p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);

/** @returns {Promise<{ dir: string, base: string, exists: boolean, slow?: boolean, items: { name: string, path: string, show: string }[] }>} */
export async function completeFolder(typed, { home, projects, wait = COMPLETE_WAIT }) {
	const raw = String(typed ?? '').trim();
	if (!raw || raw.includes('\0') || raw.length > 1024 || !pathLike(raw)) return { dir: '', base: '', exists: false, items: [] };
	const H = path.resolve(home);
	const abs = (s) => (s === '~' || s.startsWith('~/') ? path.join(H, s.slice(2)) : path.isAbsolute(s) ? s : path.join(projects, s));
	const full = abs(raw), slash = raw.endsWith('/') || raw === '~';
	const dir = path.resolve(slash ? full : path.dirname(full)), part = slash ? '' : path.basename(full);
	if (!/^[~/]/.test(raw) && !(dir + path.sep).startsWith(path.resolve(projects) + path.sep)) return { dir, base: path.resolve(full), exists: false, items: [] }; // relative stays in the workspace, as moveFolder() reads it
	let flight = LISTING.get(dir);
	if (!flight && LISTING.size >= LISTING_MAX) return { dir, base: path.resolve(full), exists: false, slow: true, items: [] };
	if (!flight) {
		flight = fs.readdir(dir, { withFileTypes: true }).finally(() => LISTING.delete(dir));
		LISTING.set(dir, flight);
	}
	let ents;
	try { ents = await Promise.race([flight, new Promise((r) => { const t = setTimeout(() => r(null), wait); t.unref?.(); })]); }
	catch { return { dir, base: path.resolve(full), exists: false, items: [] }; } // no such folder (yet), or not readable
	if (!ents) return { dir, base: path.resolve(full), exists: false, slow: true, items: [] };
	const low = part.toLowerCase(), hidden = part.startsWith('.');
	const rank = (n) => (n.toLowerCase().startsWith(low) ? 0 : 1);
	const want = ents.filter((e) => (hidden || !e.name.startsWith('.')) && e.name.toLowerCase().includes(low)).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
	let stats = 0; // a symlink counts when it points at a folder (bounded: a folder of links costs a few stats, not thousands)
	const dirs = (await Promise.all(want.map(async (e) => {
		if (e.isDirectory()) return e.name;
		if (e.isSymbolicLink() && stats++ < STAT_MAX) { try { if ((await fs.stat(path.join(dir, e.name))).isDirectory()) return e.name; } catch {} }
		return null;
	}))).filter(Boolean);
	const base = path.resolve(full);
	const exists = slash ? true : dirs.some((n) => path.join(dir, n) === base);
	const rel = !/^[~/]/.test(raw); // typed under the workspace: rows stay short ("alpha/src"), as typed
	return { dir, base, exists, ...(dirs.length > COMPLETE_MAX ? { more: dirs.length - COMPLETE_MAX } : {}), items: dirs.slice(0, COMPLETE_MAX).map((n) => { const p = path.join(dir, n); return { name: n, path: p, show: rel ? path.relative(projects, p) : tilde(p, H) }; }) };
}
