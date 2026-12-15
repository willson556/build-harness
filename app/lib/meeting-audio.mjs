/* Kept meeting audio (Ben, 2026-12-01: "add keeping audio"). Notes: docs/features/meeting.md "Keeping audio".

   Each utterance the panel uploads (16 kHz mono WAV) is encoded to AAC-LC in an MP4 file (32 kbit/s; it plays in Safari on the iPhone,
   Ogg Opus does not reliably) and kept as
       DATA_DIR/meetings/<session>.audio/<n>.m4a      n = the transcript line's number (`n` in <session>.jsonl)
   If the encoder fails the WAV is kept instead (<n>.wav). Reading also accepts <n>.opus (the first format of this feature). The meeting's own folder gets a hard link of each clip of its lines in
   <folder>/audio/ (lib/meeting-records.mjs, like shots/), so a move carries them. Encoding never delays the transcript line: it
   runs after the line is added, niced, with a small concurrency limit.
   AudioStore knows which lines have a clip (one readdir per chat, then kept in memory), so no request scans a directory.
   Retranscriber runs every kept clip of a meeting through meeting-svc again and rewords the lines (Meeting.reword), in the background:
   progress in memory only, so a restart simply stops it. */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { echoesPrompt } from './meeting-glossary.mjs';

export const CLIP_RE = /^(\d{1,9})\.(m4a|opus|wav)$/;
export const MIME = { m4a: 'audio/mp4', opus: 'audio/ogg', wav: 'audio/wav' };
const RANK = { m4a: 3, opus: 2, wav: 1 }; // when a line has more than one file, the better one plays
const ARGS = ['-nostdin', '-v', 'error', '-f', 'wav', '-i', 'pipe:0', '-c:a', 'aac', '-b:a', '32k', '-ac', '1', '-ar', '16000', '-movflags', '+faststart', '-f', 'mp4', '-y'];
const exists = (p) => fs.access(p).then(() => true, () => false);
async function putAtomic(file, data) { const tmp = `${file}.tmp`; await fs.writeFile(tmp, data); await fs.rename(tmp, file); }

export class AudioStore {
	/* dir: DATA_DIR/meetings. cmd: the encoder command words before ffmpeg's own arguments (tests pass a fake). */
	constructor({ dir, cmd = ['nice', '-n', '10', 'ffmpeg'], conc = 2, timeoutMs = 60_000, log = console } = {}) {
		Object.assign(this, { dir, cmd, conc, timeoutMs, log });
		this.sets = new Map();   // session -> Promise<Map n -> 'opus'|'wav'>
		this.active = 0; this.queue = []; this.running = new Map(); this.dead = new Set(); // queue: {session, n, run, drop}; running/dead: `${session}:${n}` of encodes in flight / told to throw their result away
	}
	dirOf(session) { return path.join(this.dir, `${session}.audio`); }
	// which lines have a clip: one readdir the first time, then kept up to date by save() and remove()
	clips(session) {
		let p = this.sets.get(session);
		if (!p) {
			p = fs.readdir(this.dirOf(session)).then((names) => {
				const m = new Map();
				for (const f of names) { const x = CLIP_RE.exec(f); if (x && RANK[x[2]] > (RANK[m.get(Number(x[1]))] || 0)) m.set(Number(x[1]), x[2]); }
				return m;
			}, () => new Map());
			this.sets.set(session, p);
		}
		return p;
	}
	async file(session, n) { const ext = (await this.clips(session)).get(Number(n)); return ext ? path.join(this.dirOf(session), `${Number(n)}.${ext}`) : null; }
	// keep one utterance (a WAV buffer): -> 'm4a' | 'wav' | 'dropped' (Delete audio came first) | null (not kept, or nothing could be written). Never throws.
	// `keep()` is asked again when its turn comes (a switch flipped while it waited).
	save(session, n, wav, keep = () => true) {
		return new Promise((resolve) => {
			this.queue.push({ session, n, drop: () => resolve('dropped'), run: async () => resolve(keep() ? await this.#save(session, n, wav).catch((e) => { this.log.warn?.(`[meeting-audio] ${session} ${n}: ${e?.message || e}`); return null; }) : null) });
			this.#pump();
		});
	}
	#pump() {
		while (this.active < this.conc && this.queue.length) {
			const job = this.queue.shift(), key = `${job.session}:${job.n}`; this.active++; this.running.set(key, job);
			job.run().finally(() => { this.active--; this.running.delete(key); this.dead.delete(key); this.#pump(); });
		}
	}
	async idle() { while (this.active || this.queue.length) await new Promise((r) => setTimeout(r, 10)); } // tests
	async #save(session, n, wav) {
		const dir = this.dirOf(session), base = path.join(dir, String(n)), clips = await this.clips(session), key = `${session}:${n}`;
		await fs.mkdir(dir, { recursive: true });
		let ext = 'm4a';
		const ok = await this.#encode(wav, `${base}.m4a.tmp`);
		if (this.dead.has(key)) { await fs.rm(`${base}.m4a.tmp`, { force: true }); return 'dropped'; } // Delete audio came while it was encoding
		if (!ok) { await fs.rm(`${base}.m4a.tmp`, { force: true }); await putAtomic(`${base}.wav`, wav); ext = 'wav'; }
		else await fs.rename(`${base}.m4a.tmp`, `${base}.m4a`);
		clips.set(n, ext);
		return ext;
	}
	#encode(wav, out) {
		return new Promise((resolve) => {
			let done = false; const fin = (ok) => { if (!done) { done = true; clearTimeout(t); resolve(ok); } };
			let p; try { p = spawn(this.cmd[0], [...this.cmd.slice(1), ...ARGS, out], { stdio: ['pipe', 'ignore', 'ignore'] }); } catch { return resolve(false); }
			const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} fin(false); }, this.timeoutMs);
			p.on('error', () => fin(false));
			p.stdin.on('error', () => {});
			p.on('close', async (code) => fin(code === 0 && (await fs.stat(out).then((s) => s.size > 0, () => false))));
			p.stdin.end(wav);
		});
	}
	// forget and delete the clips of these lines, drop their queued encodes, throw away the ones in flight, sweep leftover *.tmp -> how many clips went
	async remove(session, ns) {
		const want = new Set(ns), clips = await this.clips(session); let gone = 0;
		this.queue = this.queue.filter((j) => { if (j.session === session && want.has(j.n)) { j.drop(); return false; } return true; });
		for (const n of want) if (this.running.has(`${session}:${n}`)) this.dead.add(`${session}:${n}`);
		for (const n of want) {
			for (const ext of Object.keys(RANK)) await fs.rm(path.join(this.dirOf(session), `${n}.${ext}`), { force: true }).catch(() => {});
			if (clips.delete(n)) gone++;
		}
		try { for (const f of await fs.readdir(this.dirOf(session))) { const m = /^(\d+)\..*\.tmp$/.exec(f); if (m && !this.running.has(`${session}:${m[1]}`)) await fs.rm(path.join(this.dirOf(session), f), { force: true }); } } catch {}
		return gone;
	}
}

/* Hard-link (copy when linking fails) clip files `names` ("3.opus") from `from` into `to`. Idempotent. -> the Set of names there afterwards. */
export async function linkFiles(from, to, names) {
	const have = new Set(); if (!names.length) return have;
	try { for (const n of await fs.readdir(to)) if (CLIP_RE.test(n)) have.add(n); } catch {}
	for (const n of names) {
		if (have.has(n)) continue;
		try {
			await fs.mkdir(to, { recursive: true });
			try { await fs.link(path.join(from, n), path.join(to, n)); }
			catch (err) {
				if (err.code === 'EEXIST') { have.add(n); continue; }
				if (err.code === 'ENOENT' && !(await exists(path.join(from, n)))) continue;
				const tmp = path.join(to, `${n}.tmp`); // copy then rename: a half-copied clip never has its real name
				await fs.copyFile(path.join(from, n), tmp); await fs.rename(tmp, path.join(to, n));
			}
			have.add(n);
		} catch (err) { if (err.code === 'EEXIST') have.add(n); }
	}
	return have;
}

// "Range: bytes=a-b" -> {start, end} inside size, or null (absent/unusable: send it all), or false (not satisfiable: 416)
export function parseRange(h, size) {
	const m = /^bytes=(\d*)-(\d*)$/.exec(String(h || '').trim()); if (!m || (m[1] === '' && m[2] === '')) return null;
	let start, end;
	if (m[1] === '') { const k = Number(m[2]); if (!k) return false; start = Math.max(0, size - k); end = size - 1; }
	else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
	return start >= size || start > end ? false : { start, end };
}

/* Re-transcribe a meeting from its kept clips. `records` lists the meeting (stretch, view) and renders; `meeting` rewords lines;
   `audio` finds clips. `prompt(rec)` (sync or async; server.mjs gives it the glossary's sttPrompt for the record's project): -> a string for meeting-svc's ?prompt= or ''. */
export class Retranscriber {
	constructor({ meeting, records, audio, svc, prompt = () => '', batch = 25, log = console }) { Object.assign(this, { meeting, records, audio, svc, prompt, batch, log }); this.jobs = new Map(); }
	status(mid) { const j = this.jobs.get(mid); return j ? { state: j.state, done: j.done, total: j.total, changed: j.changed, failed: j.failed, error: j.error || null } : null; }
	running(mid) { return this.jobs.get(mid)?.state === 'running'; }
	cancel(mid) { const j = this.jobs.get(mid); if (j?.state !== 'running') return false; j.cancel = true; return true; }
	async start(mid) {
		const err = (status, msg) => Object.assign(new Error(msg), { status });
		if (this.running(mid)) throw err(409, 'Already re-transcribing this meeting.');
		const st = await this.records.stretch(mid); if (!st) throw err(404, 'no such meeting');
		if (this.records.view(mid)?.live) throw err(409, 'The meeting is still going on: end it first.');
		const clips = await this.audio.clips(st.rec.session), ns = st.lines.filter((l) => clips.has(l.n)).map((l) => l.n);
		if (!ns.length) throw err(404, 'This meeting has no kept audio.');
		const job = { state: 'running', done: 0, total: ns.length, changed: 0, failed: 0, cancel: false };
		this.jobs.set(mid, job);
		this.#run(mid, st.rec, ns, job).catch((e) => { job.state = 'failed'; job.error = e?.message || String(e); });
		return this.status(mid);
	}
	async #run(mid, rec, ns, job) {
		const st = await this.records.stretch(mid), old = new Map(st.lines.map((l) => [l.n, l.text]));
		const parts = new Map(); // a clip split into lines by voice (lib/meeting.mjs, 2026-12-07): first line n -> its lines, in order
		for (const l of st.lines) if (l.part && Number.isInteger(l.part.of)) (parts.get(l.part.of) || parts.set(l.part.of, []).get(l.part.of)).push(l);
		const q = (await this.prompt(rec)) || '', url = `${this.svc}/utt${q ? `?prompt=${encodeURIComponent(String(q).slice(0, 500))}` : ''}`;
		let pending = new Map(), streak = 0;
		const flush = async () => { if (pending.size) { const c = pending; pending = new Map(); job.changed += this.meeting.reword(rec.session, c); } };
		try {
			for (const n of ns) {
				if (job.cancel) { job.state = 'cancelled'; break; }
				try {
					const f = await this.audio.file(rec.session, n); if (!f) { job.done++; continue; } // deleted meanwhile: not the service's fault
					const res = await fetch(url, { method: 'POST', body: await fs.readFile(f), signal: AbortSignal.timeout(60_000) });
					if (!res.ok) throw new Error(`HTTP ${res.status}`);
					const j = await res.json(), text = String(j.text || '').replace(/\s+/g, ' ').trim();
					const sibs = parts.get(n);
					if (sibs) { // each new piece goes to the line whose stretch of the clip it overlaps most; one voice now (no parts): the words stay
						const got = new Map(), pieces = Array.isArray(j.parts) && !(text && q && echoesPrompt(text, q)) ? j.parts : [];
						for (const p of pieces) {
							let best = null, b = -Infinity;
							for (const l of sibs) { const o = Math.min(l.part.end, p.end) - Math.max(l.part.start, p.start); if (o > b) { b = o; best = l; } }
							if (best) got.set(best.n, `${got.get(best.n) || ''} ${String(p.text || '')}`.replace(/\s+/g, ' ').trim());
						}
						for (const [k, t] of got) if (t && t !== old.get(k)) pending.set(k, t);
					} else if (text && q && echoesPrompt(text, q)) { job.echoed = (job.echoed || 0) + 1; this.log.warn?.(`[meeting-audio] ${mid} line ${n}: the answer repeats the spelling list, old text kept`); } // a near-silent clip can echo ?prompt= back (as Meeting.hear() guards live)
					else if (text && text !== old.get(n)) pending.set(n, text);
					streak = 0;
				} catch (e) {
					job.failed++; if (++streak >= 5) { job.state = 'failed'; job.error = `meeting-svc is not answering (${e?.message || e})`; break; }
				}
				job.done++;
				if (pending.size >= this.batch) await flush();
			}
		} finally {
			await flush();
			if (job.state === 'running') job.state = 'done';
			await this.records.render(mid).catch((e) => this.log.warn?.(`[meeting-audio] render ${mid}: ${e.message}`));
			if (!this.records.view(mid)?.live) this.meeting.evict(rec.session); // a closed chat does not stay cached (evict() itself keeps one with listeners, meeting mode on or a regroup running); also when an edit's idle timer dropped and reword() reloaded it mid-job
		}
	}
}
