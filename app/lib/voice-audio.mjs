/* Kept conversation audio (Ben, 2026-12-08: "also we should make it so that all my speech audio is retained").
   Every utterance conversation mode hears (web page and iPhone app) is kept, whatever became of it: a message, a command, a stop,
   an echo the server dropped, words sent as the snapshot's transcript (kept from the snapshot /api/voice/stt already got, so nothing is
   uploaded twice), or a recording the page itself dropped as echo (the page posts it, POST /api/voice/keep). App Settings can turn it
   off (prefs keepVoiceAudio, Ben 2026-12-08: "make audio retention switchable"); off, nothing new is kept and the page uploads nothing. Encoded as meetings do (lib/meeting-audio.mjs AudioStore: AAC in MP4,
   32 kbit/s mono, niced, two at a time; it plays in Safari on the iPhone), as
       DATA_DIR/voice/audio/<chat>.audio/<decision id>.m4a
   so the decision log line (lib/voice-decisions.mjs) and its recording find each other, and a mishear can be replayed against the
   eval. Inside DATA_DIR, so the state backups (borg, hourly to the Pi) carry it. Kept indefinitely; disk use is counted as files
   are written (DATA_DIR/voice/audio/usage.json), never by scanning. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AudioStore } from './meeting-audio.mjs';

export class VoiceAudio {
	constructor({ dir, decisions, store = null, on = () => true }) {
		this.dir = dir; this.decisions = decisions; this.on = on;
		this.store = store || new AudioStore({ dir });
		this.chain = Promise.resolve();
		this.use = fs.readFile(path.join(dir, 'usage.json'), 'utf8').then((t) => { const j = JSON.parse(t); return { files: Number(j.files) || 0, bytes: Number(j.bytes) || 0 }; }, () => ({ files: 0, bytes: 0 }));
	}
	async usage() { return { ...(await this.use) }; }
	// keep one utterance (16 kHz mono WAV) under decision `id` of chat `chat`. Never throws; resolves when written (or not).
	async keep(chat, id, wav, extra = {}) {
		if (!this.on() || !/^[0-9a-f-]{8,64}$/i.test(chat) || !(Number(id) > 0) || !wav?.length) return null;
		if (this.store.queue.length > 30) { this.decisions?.note(Number(id), { ev: 'audio', skipped: 'encoder queue full' }); return null; } // a page stuck in a loop cannot pile up memory
		const ext = await this.store.save(chat, Number(id), Buffer.isBuffer(wav) ? wav : Buffer.from(wav));
		if (!ext || ext === 'dropped') return null;
		const rel = path.join(`${chat}.audio`, `${Number(id)}.${ext}`);
		const size = await fs.stat(path.join(this.dir, rel)).then((s) => s.size, () => 0);
		const u = await this.use; u.files++; u.bytes += size;
		this.chain = this.chain.then(() => fs.writeFile(path.join(this.dir, 'usage.json'), JSON.stringify(u))).catch(() => {});
		this.decisions?.note(Number(id), { ev: 'audio', file: rel, bytes: size, ...extra });
		return rel;
	}
	async idle() { await this.store.idle(); await this.chain; } // tests
}
