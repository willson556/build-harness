/* The voice decision log (voice intents stage 1, 2026-12-08: "a decision log for every utterance reaching the command layer").
   One JSON line per utterance Voice.hear() gets, whatever became of it, in DATA_DIR/voice/decisions-YYYY-MM.jsonl:
     { id, at, chat, src: audio|spoken|text|dropped, text (as heard), path: echo|stop|continuation|pending|escape|grammar|model|message|dropped,
       grammar?: name, model?: { command, chat, conf, ms, spec, error }, out: what happened (command name, 'message', 'stop', 'echo', ...),
       say?: what build said back, ms: time in hear(), near?, held? }
   Follow-ups are lines of their own that point back: { ref: id, at, ev: 'audio', file } when the recording was kept (lib/voice-audio.mjs),
   { ref, ev: 'correction' | 'undo', ... } in stage 2. Ids are one counter (kept in DATA_DIR/voice/seq), so a recording's file name
   (<chat>.audio/<id>.m4a) and its line find each other. Written asynchronously, one append at a time; never on the turn's path. */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export class Decisions {
	constructor({ dir, now = () => Date.now() }) {
		Object.assign(this, { dir, now });
		this.chain = Promise.resolve(); this.seq = null; this.recent = new Map(); // id -> entry, the last 10 minutes (audio uploads and corrections look them up)
		this.ready = fs.mkdir(dir, { recursive: true }).then(() => fs.readFile(path.join(dir, 'seq'), 'utf8')).then((t) => { this.seq = Number(t) || 0; }, (e) => { this.seq = e.code === 'ENOENT' ? 0 : Math.floor(Date.now() / 1000) % 1e8; }); // unreadable: start far from small ids rather than over them
	}
	fileFor(ms) { const d = new Date(ms); return path.join(this.dir, `decisions-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.jsonl`); }
	// a new entry with its id; fill it in, then end() it
	async begin(fields) {
		await this.ready;
		const e = { id: ++this.seq, at: this.now(), ...fields };
		const n = this.seq, f = path.join(this.dir, 'seq'); this.#queue(() => fs.writeFile(`${f}.tmp`, String(n)).then(() => fs.rename(`${f}.tmp`, f))); // atomic: a torn write must not restart ids at 1 (kept clips are named by id)
		this.recent.set(e.id, e);
		for (const [k, x] of this.recent) { if (e.at - x.at > 600_000) this.recent.delete(k); else break; }
		return e;
	}
	end(e) { const line = { ...e, at: new Date(e.at).toISOString() }; for (const k of Object.keys(line)) if (line[k] === undefined || line[k] === null || line[k] === false) delete line[k]; this.#append(e.at, line); }
	note(ref, fields) { this.#append(this.now(), { ref, at: new Date(this.now()).toISOString(), ...fields }); }
	get(id) { return this.recent.get(Number(id)) || null; }
	#append(at, obj) { const f = this.fileFor(at); this.#queue(() => fs.appendFile(f, JSON.stringify(obj) + '\n')); }
	#queue(fn) { this.chain = this.chain.then(fn).catch((e) => console.error('[voice] decision log:', e.message)); return this.chain; }
	idle() { return this.chain; } // tests
}
