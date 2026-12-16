// The working folder ("cwd") a Claude Code transcript names, read from the start of the file. Claude Code puts "cwd" on its message
// lines, but a chat that opens with a big paste, an image or a large snapshot line can have no "cwd" in its first 64 KB, where the SDK
// (getSessionInfo, so the sidebar listing) and lib/host-history.mjs used to stop: such a chat had no folder and was left out.
// scanCwd() reads further, a chunk at a time, up to SCAN_CAP bytes or the first line that has one; it is async and holds at most one
// chunk plus the line being assembled. transcriptCwd() caches the answer by (file, size, mtime), so an unchanged transcript is read once.
import { promises as fsp } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

export const HEAD = 65536, SCAN_CAP = 8 << 20, CHUNK = 256 << 10, CACHE_MAX = 2000;

const topCwd = (o) => (typeof o?.cwd === 'string' && o.cwd ? o.cwd : null);
const parseLine = (line) => {
	if (!line.includes('"cwd"')) return null;
	try { return topCwd(JSON.parse(line)); } catch { return null; }
};
// the last line (no newline yet, or cut off by the cap): when it does not parse, its "cwd" key may still be in what was read. A line
// that parses is judged as a whole (a nested "cwd", such as a tool's input, is not the chat's folder).
const lastLine = (text) => {
	if (!text.includes('"cwd"')) return null;
	try { return topCwd(JSON.parse(text)); } catch {}
	const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(text);
	if (m) try { return JSON.parse(m[1]) || null; } catch {}
	return null;
};

// -> { cwd: string|null, bytes, capped: gave up at `cap` before the end of the file, error: a read failed (EMFILE, EIO...: the answer is unknown) }
export async function scanCwd(file, { cap = SCAN_CAP, chunk = CHUNK } = {}) {
	let fh; try { fh = await fsp.open(file, 'r'); } catch (e) { return { cwd: null, bytes: 0, capped: false, error: e.code !== 'ENOENT' }; }
	try {
		const dec = new StringDecoder('utf8'), buf = Buffer.allocUnsafe(chunk);
		let pos = 0, rest = '';
		while (pos < cap) {
			const r = await fh.read(buf, 0, Math.min(chunk, cap - pos), pos); if (!r.bytesRead) break;
			pos += r.bytesRead;
			const text = dec.write(buf.subarray(0, r.bytesRead));
			if (!text.includes('\n')) { rest += text; continue; } // inside one long line: no re-splitting until it ends
			const lines = (rest + text).split('\n'); rest = lines.pop();
			for (const line of lines) { const c = parseLine(line); if (c) return { cwd: c, bytes: pos, capped: false }; }
		}
		rest += dec.end();
		const c = lastLine(rest);
		return { cwd: c, bytes: pos, capped: !c && pos >= cap };
	} catch { return { cwd: null, bytes: 0, capped: false, error: true }; } finally { await fh.close().catch(() => {}); }
}

const cache = new Map(); // file -> { size, mtime, cwd }
// scanCwd's folder, remembered while the file is unchanged (size and mtime); a changed file is read again. null: none found (or the file
// is gone). THROWS when a read failed: that is not cached, so the caller can ask again.
export async function transcriptCwd(file, opts = {}) {
	let st; try { st = await fsp.stat(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
	const hit = cache.get(file);
	if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.cwd;
	const r = await scanCwd(file, opts); if (r.error) throw new Error('transcript read failed: ' + file);
	cache.delete(file); cache.set(file, { size: st.size, mtime: st.mtimeMs, cwd: r.cwd });
	if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
	return r.cwd;
}
export const forgetCwd = () => cache.clear(); // tests
