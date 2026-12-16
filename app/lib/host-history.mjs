// Shared Claude Code history with a WINDOWS host (sandboxed Docker on Windows, compose.history-windows.yaml; docs/features/packaging.md
// "Shared Claude Code history"). Claude Code files a chat under projects/<key>/<id>.jsonl, key = its working folder with every
// non-alphanumeric turned into "-" (C:\Users\you\code\x -> C--Users-you-code-x), and resumes it only from that folder. A Linux container
// cannot have a C:\ folder and a Linux path's key always starts with "-", so the Mac/Linux trick (same path both sides) cannot work.
// Instead, with HOST_PATH_MAP ("C:\Users\you\code=/workspace") and the host's .claude\projects mounted at HOST_CLAUDE_PROJECTS_MOUNT:
//   - every host project folder whose chats ran under a mapped Windows folder (read from a transcript's "cwd", never from the lossy key)
//     gets a symlink in the container's own projects folder, named by the CONTAINER folder's key, pointing at the host folder. claude in
//     the container then resumes those chats from the mapped folder and appends new turns to the host's files;
//   - a chat build starts in a mapped folder the host has no folder for yet gets one named by the WINDOWS key (and the link), so
//     `claude --resume` run in C:\... on the host finds it;
//   - build shows a mapped Windows "cwd" as its container folder (mapCwd).
// Nothing here runs on the request path: a scan at boot and every scanMs (one readdir of the mounted folder; a transcript head is read
// only for a folder not resolved yet, or one whose mtime changed), and ensure() before a chat's process starts.
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { hostHistoryConfig, winRunner } from './config.mjs';
import { transcriptCwd } from './cwd-scan.mjs';

export const claudeKey = (p) => String(p || '').replace(/[^a-zA-Z0-9]/g, '-');
const HEAD = 65536, FILES_TRIED = 4, RETRIES = 3;
// a Windows path under a mapped folder (map: parseMap result, default HOST_PATH_MAP): the cwd a runner may be given as it is
export const winUnderMap = (p, map = defaultMap()) => isWinPath(p) && Boolean(toContainer(p, map));
export const isWinPath = (p) => /^[a-zA-Z]:[\\/]/.test(p) || /^\\\\/.test(p);
const isWin = isWinPath;
const winNorm = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '');

// "C:\Users\you\code=/workspace, D:/src=/src" -> [{ win, ctr }], longest Windows prefix first. A pair without "=", or whose container
// side is not absolute, is dropped (said once at boot by HostHistory).
export function parseMap(spec) {
	const out = [];
	for (const part of String(spec || '').split(/[,;]/)) {
		const i = part.lastIndexOf('='); if (i < 0) continue;
		const win = winNorm(part.slice(0, i).trim()), ctr = part.slice(i + 1).trim().replace(/\/+$/, '');
		if (!win || !isWin(win + '\\') || !ctr.startsWith('/')) continue;
		out.push({ win, low: win.toLowerCase(), ctr });
	}
	out.sort((a, b) => b.win.length - a.win.length);
	Object.defineProperty(out, 'byCtr', { value: [...out].sort((a, b) => b.ctr.length - a.ctr.length) }); // toHost's order, sorted once
	return out;
}

// a Windows path under a mapped folder -> its container path (drive and prefix matched case-insensitively); else null
export function toContainer(p, map) {
	if (!p || !map?.length || !isWin(p)) return null;
	const w = winNorm(p), low = w.toLowerCase();
	for (const m of map) {
		if (low === m.low) return m.ctr || '/';
		if (!low.startsWith(m.low + '\\')) continue;
		const segs = w.slice(m.win.length + 1).split('\\').filter((x) => x && x !== '.');
		return segs.includes('..') ? null : m.ctr + '/' + segs.join('/'); // a ".." could climb out of the mapped folder: not mapped
	}
	return null;
}
// a container path under a mapped folder -> the Windows path (as HOST_PATH_MAP spells the prefix); else null
export function toHost(p, map) {
	if (!p || !map?.length || !String(p).startsWith('/')) return null;
	const c = String(p).replace(/\/+$/, '') || '/';
	for (const m of map.byCtr || [...map].sort((a, b) => b.ctr.length - a.ctr.length)) {
		if (c === m.ctr) return /^[a-zA-Z]:$/.test(m.win) ? m.win + '\\' : m.win; // a drive root is C:\, not the drive-relative C:
		if (c.startsWith(m.ctr + '/')) return m.win + '\\' + c.slice(m.ctr.length + 1).split('/').filter(Boolean).join('\\');
	}
	return null;
}

let defMap = null;
const defaultMap = () => (defMap ??= parseMap(hostHistoryConfig().map));
// the folder build uses for a transcript's "cwd": a mapped Windows path becomes its container path; anything else is unchanged
// the Windows folder a container folder stands for (the reverse of mapCwd), or null
export function hostCwd(cwd, map = defaultMap()) { return map.length ? toHost(cwd, map) : null; }
export function mapCwd(cwd, map = defaultMap()) { return (map.length && toContainer(cwd, map)) || cwd; }

// the first "cwd" in a transcript (lines that do not parse are skipped), or null. The first 64 KB is read at once; a chat with none
// there is read further, up to 8 MB (lib/cwd-scan.mjs, cached by size and mtime).
export async function headCwd(file) {
	let fh, full = false; try { fh = await fsp.open(file, 'r'); } catch { return null; }
	try {
		const b = Buffer.allocUnsafe(HEAD), r = await fh.read(b, 0, HEAD, 0), text = b.toString('utf8', 0, r.bytesRead);
		full = r.bytesRead === HEAD;
		const lines = text.split('\n'); if (full) lines.pop(); // the last one may be cut short
		for (const line of lines) {
			if (!line.includes('"cwd"')) continue;
			try { const o = JSON.parse(line); if (typeof o?.cwd === 'string' && o.cwd) return o.cwd; } catch {}
		}
		// a first line longer than the head (a big pasted prompt): its "cwd" key may still be in what was read
		const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(text);
		if (m) try { const c = JSON.parse(m[1]); if (c) return c; } catch {}
	} catch { return null; } finally { await fh.close(); }
	if (!full) return null; // the whole file was read
	try { return await transcriptCwd(file); } catch { return null; }
}

export class HostHistory {
	// map: parseMap() result; mount: the host's projects folder as mounted inside; projectsDir: the container's own projects folder
	constructor({ map, mount, projectsDir, spec = '', log = console, aliases = winRunner }) {
		this.aliases = aliases; this.known = new Map(); // known: container folder key -> alias link names, for transcript()
		this.spec = spec; this.map = map || []; this.mount = mount || ''; this.projectsDir = projectsDir; this.log = log;
		this.seen = new Map(); // host folder name -> { mtime, ctr, tries } (ctr null = no mapped cwd found at that mtime)
		this.said = new Set(); this.scanning = null;
	}
	get on() { return Boolean(this.map.length && this.mount && this.projectsDir); }
	once(key, msg) { if (this.said.has(key)) return; this.said.add(key); this.log.error?.(msg); }

	// the container folder the host folder `name`'s chats belong to, or null (not mapped, no transcript with a cwd yet)
	async resolve(name) {
		const dir = path.join(this.mount, name);
		let names = []; try { names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.jsonl')); } catch { return null; }
		for (const n of names.slice(0, FILES_TRIED)) {
			const cwd = await headCwd(path.join(dir, n)); if (!cwd) continue;
			if (isWin(cwd)) return toContainer(cwd, this.map);
			// a chat build started there writes its container folder; accept it when it is under a mapped one
			if (cwd.startsWith('/') && toHost(cwd, this.map)) return cwd.replace(/\/+$/, '');
			return null;
		}
		return null;
	}

	// projects/<key(ctr)> -> mount/<name>, unless something is already there. Returns true when the link is (now) there.
	async link(ctr, name) {
		const at = path.join(this.projectsDir, claudeKey(ctr)), target = path.join(this.mount, name);
		let st = null; try { st = await fsp.lstat(at); } catch {}
		if (st) {
			if (st.isSymbolicLink()) {
				const cur = await fsp.readlink(at).catch(() => ''); if (cur === target) return true;
				// the same folder spelled c:\ and C:\ (Claude Code writes either, by how it was started): both are shown, the second under an alias name
				// (Windows host mode only: the container's own claude cannot resume a chat from an alias folder, so sandboxed + history keeps one link)
				if (this.aliases() && path.dirname(cur) === this.mount && path.basename(cur).toLowerCase() === name.toLowerCase()) return this.alias(at, target);
				this.once(`other:${at}`, `[host history] ${at} already links to ${cur}; ${target} (same folder, another spelling) is not shown`); return false;
			}
			this.once(`real:${at}`, `[host history] ${at} is a folder of build's own; the host's chats in ${target} are not linked (move its chats into ${target} to merge them)`);
			return false;
		}
		try { await fsp.mkdir(this.projectsDir, { recursive: true }); await fsp.symlink(target, at); return true; }
		catch (e) { if (e.code === 'EEXIST') return true; this.once(`ln:${at}`, `[host history] cannot link ${at} -> ${target}: ${e.message}`); return false; }
	}

	// a second host folder for a container folder that differs from the first only in case: linked as <key>.alias.<host name>. Listing
	// reads every folder of the projects dir and a chat's folder from its transcript's "cwd", so these chats show up as the same folder's.
	async alias(at, target) {
		const to = `${at}.alias.${path.basename(target)}`;
		const note = () => { const k = path.basename(at), set = this.known.get(k) || new Set(); set.add(path.basename(to)); this.known.set(k, set); };
		try { const cur = await fsp.readlink(to); if (cur === target) { note(); return true; } await fsp.unlink(to); } catch {}
		try { await fsp.symlink(target, to); note(); return true; }
		catch (e) { if (e.code === 'EEXIST') { note(); return true; } this.once(`ln:${to}`, `[host history] cannot link ${to} -> ${target}: ${e.message}`); return false; }
	}

	// the chat's transcript in its container folder's own link or a known alias of it, else null: a few stat calls, whatever the number of folders
	async transcript(id, ctr) {
		const key = claudeKey(String(ctr || '').replace(/\/+$/, ''));
		const probe = async () => { for (const n of [key, ...(this.known.get(key) || [])]) { const f = path.join(this.projectsDir, n, `${id}.jsonl`); try { await fsp.access(f); return f; } catch {} } return null; };
		const hit = await probe(); if (hit) return hit; // the usual case: no waiting
		// a miss: aliases are known only once the boot scan has run; wait for that first scan, but at most 3 s (then go on without them)
		if (!this.firstScan) return null;
		let t; await Promise.race([this.firstScan, new Promise((r) => { t = setTimeout(r, this.scanWaitMs ?? 3000); t.unref?.(); })]); clearTimeout(t);
		return probe();
	}

	// one pass over the mounted folder: link every folder whose chats map, read heads only for new or changed folders
	scan() {
		if (!this.on) return Promise.resolve(0);
		if (this.scanning) return this.scanning;
		const run = (async () => {
			let ents = []; try { ents = await fsp.readdir(this.mount, { withFileTypes: true }); } catch (e) { this.once('mount', `[host history] cannot read ${this.mount}: ${e.message}`); return 0; }
			let linked = 0;
			for (const e of ents) {
				if (!(e.isDirectory() || e.isSymbolicLink())) continue;
				const had = this.seen.get(e.name);
				if (had?.ctr) continue; // resolved once is enough (a chat's folder never changes): no stat either
				let st; try { st = await fsp.stat(path.join(this.mount, e.name)); } catch { continue; }
				if (!st.isDirectory()) continue;
				// nothing found: looked at again when the folder changes, and on the next few scans anyway (a transcript made before its
				// first "cwd" line was written does not change the folder's mtime when that line comes)
				if (had && had.mtime === st.mtimeMs && had.tries >= RETRIES) continue;
				const ctr = await this.resolve(e.name);
				this.seen.set(e.name, { mtime: st.mtimeMs, ctr, tries: had && had.mtime === st.mtimeMs ? had.tries + 1 : 1 });
				if (ctr && await this.link(ctr, e.name)) linked++;
			}
			return linked;
		})().finally(() => { this.scanning = null; });
		return (this.scanning = run);
	}

	// before a chat's process starts in `cwd` (a new chat, a resume, a move): a mapped folder with no link yet gets the host folder
	// named by the Windows key, made if missing, and the link. Unmapped folders and folders already there are left alone.
	async ensure(cwd) {
		if (!this.on || !cwd) return false;
		const ctr = String(cwd).replace(/\/+$/, ''), win = toHost(ctr, this.map);
		if (!win) return false;
		const at = path.join(this.projectsDir, claudeKey(ctr));
		let st = null; try { st = await fsp.lstat(at); } catch {}
		if (st) { if (!st.isSymbolicLink()) this.once(`real:${at}`, `[host history] ${at} is a folder of build's own: chats in ${ctr} stay in it and are not shared with the host`); return st.isSymbolicLink(); }
		// the host may already have this folder in another spelling (Claude Code writes c:\ or C:\ depending on how it was started)
		let name = claudeKey(win);
		try { const low = name.toLowerCase(), have = (await fsp.readdir(this.mount)).find((n) => n.toLowerCase() === low); if (have) name = have; } catch {}
		try { await fsp.mkdir(path.join(this.mount, name), { recursive: true }); } catch (e) { this.once(`mk:${name}`, `[host history] cannot make ${path.join(this.mount, name)}: ${e.message}`); return false; }
		const ok = await this.link(ctr, name);
		if (ok) this.seen.delete(name); // looked at again on the next scan
		return ok;
	}

	start(everyMs) {
		if (!this.on) return this;
		const bad = String(this.spec).split(/[,;]/).filter((s) => s.trim()).length - this.map.length;
		if (bad > 0) this.once('map', `[host history] ${bad} HOST_PATH_MAP pair(s) ignored: write them as <Windows folder>=<absolute container folder>`);
		this.firstScan = this.scan().catch(() => {});
		this.timer = setInterval(() => this.scan().catch(() => {}), everyMs); this.timer.unref?.();
		return this;
	}
	stop() { clearInterval(this.timer); }
}

// the instance a server uses (settings from lib/config.mjs); off unless both settings are set
export function hostHistoryFrom(projectsDir, c = hostHistoryConfig()) {
	return new HostHistory({ map: parseMap(c.map), spec: c.map, mount: c.mount, projectsDir });
}

// The Windows folder to resume a chat in, spelled the way its transcript was written (host mode): Claude Code looks a chat up in
// projects\<key of the cwd it is started in>, and the drive letter's case is part of that key (c--Users-x and C--Users-x are two
// folders). `file`: the chat's transcript; `ctr`: the container folder build holds the chat under. null when the transcript has no
// Windows cwd, or it is another folder than `ctr` (a moved chat): the mapped folder is used then.
export async function resumeCwd(file, ctr, map = defaultMap()) {
	if (!file || !map.length) return null;
	const cwd = await headCwd(file);
	if (!cwd || !isWin(cwd)) return null;
	const mapped = toContainer(cwd, map);
	return mapped && mapped.replace(/\/+$/, '') === String(ctr || '').replace(/\/+$/, '') ? cwd : null;
}
