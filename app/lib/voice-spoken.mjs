/* What was spoken, per reply (task board, 2026-12-13: "make the 'what was spoken' record exact"). For every text block of a reply
   that conversation mode read aloud, lib/voice.mjs listen() records the sentences exactly as they went to speech (after
   public/js/speech-split.js chose them and lib/speech-text.mjs wrote them out), which of them were build's own words (the fallback's
   "The rest is in the chat." and a question from the part not spoken) and how the split was found (tags, divider, fallback, plain).
   When a later message says part of it was not heard (lib/voice-heard.mjs takeHeardNote), the cut is recorded too: the sentence and
   the word playback stopped at. The chat page reads them (GET /api/voice/spoken) for the transcript's Spoken fold.
   One JSONL file per chat under DATA_DIR/voice/spoken/, appended (never rewritten); a reader folds it, first record per block wins
   (two listening pages both record), the latest cut wins. Reads take the last READ_MAX bytes only. */
import fs from 'node:fs/promises';
import path from 'node:path';

const READ_MAX = 512 * 1024;
const ID = /^[0-9a-f-]{36}$/i;

export class SpokenLog {
	constructor({ dir }) { this.dir = dir; this.ready = null; this.seen = new Map(); /* chat id -> Set of "uuid:block" recorded by this process */ this.chain = new Map(); }
	file(id) { return path.join(this.dir, `${id}.jsonl`); }
	append(id, rec) {
		if (!ID.test(id || '')) return Promise.resolve();
		this.ready ||= fs.mkdir(this.dir, { recursive: true }).catch(() => {});
		const line = JSON.stringify(rec) + '\n';
		const p = (this.chain.get(id) || this.ready).then(() => fs.appendFile(this.file(id), line, { mode: 0o600 })).catch((e) => console.error('[voice] spoken log', e.message));
		this.chain.set(id, p); p.finally(() => { if (this.chain.get(id) === p) this.chain.delete(id); });
		return p;
	}
	// a text block was spoken: { uuid, block, s: [{ n, text, rescue? }], how }
	add(id, { uuid, block = 0, s, how }) {
		if (!uuid || !s?.length) return Promise.resolve();
		const key = `${uuid}:${block}`, seen = this.seen.get(id) || new Set();
		if (seen.has(key)) return Promise.resolve();
		seen.add(key); this.seen.set(id, seen); if (seen.size > 2000) seen.clear();
		return this.append(id, { t: 'say', uuid, block, at: Date.now(), how, s: s.map((x) => x.text), r: s.map((x, i) => (x.rescue ? i : -1)).filter((i) => i >= 0) });
	}
	// build's own words said for that block when the turn ended (lib/voice.mjs sayRest): appended to its sentences
	more(id, { uuid, block = 0, s }) {
		if (!uuid || !s?.length) return Promise.resolve();
		const key = `+${uuid}:${block}`, seen = this.seen.get(id) || new Set();
		if (seen.has(key)) return Promise.resolve(); // a second listening page says them too
		seen.add(key); this.seen.set(id, seen);
		return this.append(id, { t: 'more', at: Date.now(), uuid, block, s: s.map((x) => x.text), r: s.map((x, i) => (x.rescue ? i : -1)).filter((i) => i >= 0) });
	}
	// playback of that block stopped at sentence i, word k (lib/voice-heard.mjs)
	cut(id, { uuid, block = 0, i, k = 0, why = '' }) {
		if (!uuid || !Number.isInteger(i)) return Promise.resolve();
		return this.append(id, { t: 'cut', uuid, block, i, k, why, at: Date.now() });
	}
	// { items: [{ uuid, block, s, rescue, how, at, cut? }] }, newest last
	async read(id) {
		if (!ID.test(id || '')) return { items: [] };
		let text = '';
		try {
			const fh = await fs.open(this.file(id), 'r');
			try { const { size } = await fh.stat(); const len = Math.min(size, READ_MAX), buf = Buffer.alloc(len); await fh.read(buf, 0, len, size - len); text = buf.toString('utf8'); if (size > len) text = text.slice(text.indexOf('\n') + 1); }
			finally { await fh.close(); }
		} catch (e) { if (e.code !== 'ENOENT') console.error('[voice] spoken log read', e.message); return { items: [] }; }
		const by = new Map(), early = new Map(); // early: a cut logged before its block's record
		for (const line of text.split('\n')) {
			if (!line) continue; let r; try { r = JSON.parse(line); } catch { continue; }
			const key = `${r.uuid}:${r.block || 0}`;
			if (r.t === 'say' && !by.has(key)) by.set(key, { uuid: r.uuid, block: r.block || 0, s: r.s || [], rescue: r.r || [], how: r.how || '', at: r.at });
			else if (r.t === 'more' && !by.has(key)) by.set(key, { uuid: r.uuid, block: r.block || 0, s: r.s || [], rescue: r.r || [], how: 'fallback', at: r.at }); // a block with nothing of its own said
			else if (r.t === 'more') { const x = by.get(key), base = x.s.length; x.s.push(...(r.s || [])); x.rescue.push(...(r.r || []).map((i) => base + i)); }
			else if (r.t === 'cut') (by.has(key) ? by.get(key) : early.set(key, {}).get(key)).cut = { i: r.i, k: r.k || 0, why: r.why || '' };
		}
		for (const [key, x] of early) if (by.has(key) && !by.get(key).cut) by.get(key).cut = x.cut;
		return { items: [...by.values()] };
	}
}
