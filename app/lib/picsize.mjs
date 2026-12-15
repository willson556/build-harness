/* Pictures at the size they are shown (Ben, 2026-12-11, after the client memory audit: "let's do the right-sized pictures").
   Inline previews, pictures in replies, step and attachment thumbnails were sent and decoded at their full size: 24 pictures in
   40 chats took 111 MB decoded on a phone where 34 MB would show them (a 2048×1536 photo as a 96 px tile: 12 MB). A picture asked
   for with a box (`w`, optional `h`, `fit=cover` for a tile that crops to fill) comes back shrunk to it by `vipsthumbnail`: never
   enlarged, EXIF-rotated, metadata stripped, the same format as the file. Box sides go up to fixed steps (SIZE_STEP) so one copy
   serves every page that asks about the same size. Copies live in DATA_DIR/cache/pics/<hash of path+size+mtime>-<box>.<ext>
   (cache/ is left out of backups), made once, two runs at a time, 20 s each at most; the folder is trimmed to MAX_BYTES, oldest
   first. Anything that cannot be shrunk (a format vips does not read, a failed run) answers null and the caller sends the file. */
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const PIC_EXT = new Set(['png', 'jpg', 'jpeg', 'webp']); // gif (may be animated) and svg (vector) are sent as they are
const SIZE_STEP = 160, SIZE_MIN = 160, SIZE_MAX = 2400;
const MAX_BYTES = 300 << 20, TRIM_TO = 0.8, TRIM_EVERY = 25;
const step = (n) => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.ceil(n / SIZE_STEP) * SIZE_STEP));

// the box a request asks for (`w` device pixels wide, `h` high or 0 = any, cover = crop to fill), or null for the file itself
export function picBox(params) {
	const w = Number(params.get('w')), h = Number(params.get('h'));
	if (!Number.isFinite(w) || w <= 0) return null;
	const cover = params.get('fit') === 'cover';
	return { w: step(w), h: Number.isFinite(h) && h > 0 ? step(h) : cover ? step(w) : 0, cover };
}

// vipsthumbnail's arguments for one copy (exported for the tests)
export function vipsArgs(src, out, box, ext) {
	const size = `${box.w}x${box.h || ''}>`; // ">": only ever shrink
	const opts = ext === 'png' ? '[strip]' : '[Q=82,strip]';
	return [src, '--size', size, ...(box.cover ? ['--smartcrop', 'centre'] : []), '-o', out + opts];
}

export function createPicSize({ dataDir, run = defaultRun, probe = defaultProbe, maxBytes = MAX_BYTES } = {}) {
	const dir = path.join(dataDir, 'cache', 'pics');
	let busy = 0, made = 0, trimming = null; const wait = [];
	async function slot(fn) { if (busy >= 2) await new Promise((r) => wait.push(r)); busy++; try { return await fn(); } finally { busy--; wait.shift()?.(); } }
	const pending = new Map(); // one run per copy, however many ask at once
	const key = (real, st) => createHash('sha1').update(`${real}\0${st.size}\0${Math.floor(st.mtimeMs)}`).digest('hex').slice(0, 20);

	// the shrunk copy's path for the file at `real` (stat `st`, extension `ext`) in `box`, or null when there is none
	async function sized(real, st, box, ext) {
		ext = String(ext || '').toLowerCase();
		if (!box || !PIC_EXT.has(ext)) return null;
		const out = path.join(dir, `${key(real, st)}-${box.w}x${box.h}${box.cover ? 'c' : ''}.${ext === 'jpeg' ? 'jpg' : ext}`), same = out + '.same';
		try { await fs.access(out); fs.utimes(out, new Date(), new Date()).catch(() => {}); return out; } catch {} // in use: trimmed last
		try { await fs.access(same); return null; } catch {} // it already fits the box: the file itself
		if (ext === 'webp' && await animatedWebp(real)) return null; // vips would keep only its first frame
		if (pending.has(out)) return pending.get(out);
		const job = (async () => {
			await fs.mkdir(dir, { recursive: true });
			const dim = await slot(() => probe(real)); // [width, height] or null (then vips is tried anyway)
			const fits = ([w, h]) => w <= box.w && (box.cover ? h <= box.h : !box.h || h <= box.h); // a jpeg may be turned by its EXIF orientation, which vipsheader does not apply: it must fit either way
			if (dim && fits(dim) && (ext === 'png' || ext === 'webp' || fits([dim[1], dim[0]]))) { await fs.writeFile(same, ''); return null; } // already inside the box: no copy, no loss
			const part = out.replace(/(\.\w+)$/, `.part${process.pid}-${made}$1`);
			const ok = await slot(() => run('vipsthumbnail', vipsArgs(real, part, box, ext)));
			if (!ok) { await fs.rm(part, { force: true }); return null; }
			try { await fs.rename(part, out); } catch { await fs.rm(part, { force: true }); return null; }
			if (++made % TRIM_EVERY === 0) trim();
			return out;
		})().finally(() => pending.delete(out));
		pending.set(out, job);
		return job;
	}
	// oldest copies go once the folder is over maxBytes, down to TRIM_TO of it (one pass at a time; errors only skip a pass)
	function trim() {
		if (trimming) return trimming;
		trimming = (async () => {
			const names = await fs.readdir(dir).catch(() => []), files = [];
			for (const n of names) { const s = await fs.stat(path.join(dir, n)).catch(() => null); if (s?.isFile()) files.push({ p: path.join(dir, n), size: s.size, t: s.mtimeMs }); }
			let total = files.reduce((a, f) => a + f.size, 0);
			if (total <= maxBytes) return;
			files.sort((a, b) => a.t - b.t);
			for (const f of files) { if (total <= maxBytes * TRIM_TO) break; await fs.rm(f.p, { force: true }); total -= f.size; }
		})().catch(() => {}).finally(() => { trimming = null; });
		return trimming;
	}
	return { sized, trim, dir };
}

// one instance per data folder, so /api/file and the attachments share the two-run limit and the trim
const SHARED = new Map();
export const picsFor = (dataDir) => SHARED.get(dataDir) || SHARED.set(dataDir, createPicSize({ dataDir })).get(dataDir);
// an attached picture (DATA_DIR/uploads/…, /cache/…; `seg` the checked URL segments) asked for with a box: its shrunk copy, else null.
// The copies themselves (cache/pics/) are never shrunk again.
export async function attachedPic(dataDir, seg, params) {
	const box = seg[1] !== 'pics' && picBox(params); if (!box) return null;
	const abs = path.join(dataDir, ...seg), st = await fs.stat(abs).catch(() => null);
	return st?.isFile() ? picsFor(dataDir).sized(abs, st, box, path.extname(abs).slice(1)) : null;
}

// an animated WebP: a VP8X header (bytes 12-15) with the animation flag (0x02 of byte 20)
async function animatedWebp(file) {
	let fh; try { fh = await fs.open(file, 'r'); const b = Buffer.alloc(21); await fh.read(b, 0, 21, 0); return b.toString('latin1', 12, 16) === 'VP8X' && (b[20] & 0x02) !== 0; } catch { return false; } finally { await fh?.close(); }
}

function defaultProbe(file) {
	return new Promise((resolve) => execFile('vipsheader', [file], { timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 1 << 16 }, (err, out) => { const m = !err && /:\s*(\d+)x(\d+)\b/.exec(String(out)); resolve(m ? [Number(m[1]), Number(m[2])] : null); }));
}
function defaultRun(cmd, args) {
	return new Promise((resolve) => execFile(cmd, args, { timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 1 << 20 }, (err) => resolve(!err)));
}
