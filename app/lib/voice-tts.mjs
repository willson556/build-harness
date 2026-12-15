// Speaking one sentence (moved out of lib/voice.mjs, 2026-12-05). Two ways:
//   - whole: voice-svc POST /tts → one mp3 per sentence, one audio event (as before; every listener that did not ask for streaming).
//   - streamed (Ben, 2026-12-05: "lets do the tts streaming first"): voice-svc POST /tts/stream sends raw 16-bit PCM as Pocket makes
//     it (first bytes ~75-90 ms instead of 0.5-1.1 s for the whole sentence). It is cut into pieces (FIRST_MS, then PART_MS) and each goes
//     out as its own audio event { n, part, pcm: <sample rate>, data: base64 PCM } as soon as it exists; the page plays the parts of a
//     sentence back to back. Only for a listener that asked (?stream=1) and only when nothing else is waiting to be sent (the first
//     sentence of a reply, or one after a quiet spell), where the wait is audible; later sentences are made ahead anyway.
//     A stream that fails before its first piece falls back to the whole sentence; a cut (epoch change) aborts it.
export const FIRST_MS = 200, PART_MS = 300;

const down = () => Object.assign(new Error('The speech service is not running (voice-svc).'), { status: 503 }); // 503 like stt()

export async function ttsMp3(svc, { text, voice, speed, knobs }, tr) {
	let r; try { r = await fetch(`${svc}/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 1900), voice: voice || undefined, speed, format: 'mp3', ...(knobs && { knobs }) }), signal: AbortSignal.timeout(60_000) }); } catch { throw down(); }
	if (!r.ok) throw Object.assign(new Error(`The speech service could not speak that (${r.status}).`), { status: 502 });
	if (tr) tr.head = Date.now();
	const out = Buffer.from(await r.arrayBuffer());
	if (tr) tr.done = Date.now();
	return out;
}

// onPiece(pcm Buffer, sampleRate, index) → false to stop (the fetch is aborted, voice-svc stops at its next chunk). Resolves with the
// number of pieces; throws when voice-svc cannot stream (down, old version: 404) before any piece.
// alive(): checked on every network chunk, so a cut stops the stream within tens of ms, not at the next piece (review).
let noStreamUntil = 0; // an old voice-svc without /tts/stream (404): not asked again for 10 min (review)
export async function ttsPieces(svc, { text, voice, speed, knobs }, onPiece, { firstMs = FIRST_MS, partMs = PART_MS, alive = () => true } = {}) {
	if (Date.now() < noStreamUntil) throw Object.assign(new Error('The speech service cannot stream.'), { status: 502 });
	const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60_000);
	try {
		let r; try { r = await fetch(`${svc}/tts/stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 1900), voice: voice || undefined, speed, ...(knobs && { knobs }) }), signal: ctl.signal }); } catch { throw down(); }
		if (r.status === 404) noStreamUntil = Date.now() + 600_000;
		if (!r.ok || !r.body) throw Object.assign(new Error(`The speech service could not stream that (${r.status}).`), { status: 502 });
		const rate = Number(r.headers.get('x-sample-rate')) || 24000, bytes = (ms) => Math.round((rate * ms) / 1000) * 2;
		let held = Buffer.alloc(0), i = 0, stopped = false; // stopped: we ended it on purpose (a cut), not a failure
		const stop = () => { stopped = true; ctl.abort(); };
		const emit = (b) => { if (onPiece(b, rate, i++) === false) { stop(); return false; } return true; };
		try {
			for await (const chunk of r.body) {
				if (!alive()) { stop(); return i; }
				held = held.length ? Buffer.concat([held, chunk]) : Buffer.from(chunk);
				for (let need = bytes(i ? partMs : firstMs); held.length >= need; need = bytes(i ? partMs : firstMs)) {
					const piece = held.subarray(0, need); held = held.subarray(need);
					if (!emit(piece)) return i;
				}
			}
		} catch { if (stopped || i) return i; throw down(); } // stopped on purpose, or cut off midway: what was sent stands
		const rest = held.length & ~1; if (rest) emit(held.subarray(0, rest));
		if (!i) throw Object.assign(new Error('The speech service sent no audio.'), { status: 502 }); // e.g. Pocket failed before its first chunk: the caller falls back to the whole mp3 (review)
		return i;
	} finally { clearTimeout(t); }
}

// One sentence of listen()'s say(): synthesized now (gate: a few at a time) and sent strictly in order after the ones before it
// (sp.chain). Returns the new chain. `pieces` (or null): (alive, onPiece) => ttsPieces(...) for a streaming listener.
export function speakOne({ sp, e, n, text, force, tr, send, gate, mp3, pieces }) {
	const extra = { ...(force && { force: true }), ...(tr && { trace: tr }) }, live = () => e === sp.epoch;
	const idle = !sp.pending; sp.pending = (sp.pending || 0) + 1;
	const done = () => { sp.pending--; };
	const fail = (err) => { if (live()) send({ t: 'note', text: err.message, bad: true }); return null; };
	const whole = (buf) => { if (buf && live()) { if (tr) tr.send = Date.now(); send({ t: 'audio', epoch: e, n, text, data: buf.toString('base64'), ...extra }); } };
	if (pieces && idle) {
		return sp.chain.then(() => gate(async () => {
			if (tr) tr.gate = Date.now();
			if (!live()) return;
			let sent = 0;
			try {
				await pieces(live, (pcm, rate, part) => {
					if (!live()) return false;
					if (tr && !part) tr.send = Date.now();
					send({ t: 'audio', epoch: e, n, ...(part ? {} : { text }), data: pcm.toString('base64'), pcm: rate, part, ...extra }); sent++;
					return true;
				});
			} catch { if (!sent && live()) whole(await mp3().catch(fail)); } // not after a cut (review)
		})).finally(done);
	}
	const made = gate(() => { if (tr) tr.gate = Date.now(); return live() ? mp3() : null; }).then((b) => b, fail);
	return sp.chain.then(async () => whole(await made)).finally(done);
}
