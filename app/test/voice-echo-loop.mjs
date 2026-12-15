// Echo loopback through the real speech-to-text (task board, 2026-12-12: "a recorded loopback with TTS audio re-fed through the STT path
// at a few levels and delays"). Claude's replies are synthesized by voice-svc, played "into the room": the microphone gets them back
// quieter, late, with a short reverb tail and a noise floor, and a VAD-like cut decides the utterance: the iPhone app cuts Claude about
// 0.5 s into a false barge-in, so its echo utterances are short (0.6-1.5 s: "Yes.", "Test hurt. You got those?"); the web bar holds and
// lets Claude go on, so its echo runs to the end of the sentence or the reply. His own words (another voice) are mixed over the echo
// (barge-in) or said into a quiet room right after a question. Every clip goes through voice-svc /stt; the transcripts, with the exact
// playback times, are written for test/voice-echo-eval.mjs (--loop=). Nothing is sent to build.
// NOT modelled: the phone's own echo canceller (what is left after it is assumed to be the attenuated copy), a real speaker's distortion.
// Usage: node app/test/voice-echo-loop.mjs [/tmp/voice-echo-loop.json]   (needs voice-svc on 127.0.0.1:8110 and ffmpeg; ~2 min)
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const SVC = process.env.VOICE_SVC || 'http://127.0.0.1:8110', OUT = process.argv[2] || '/tmp/voice-echo-loop.json', SR = 16000;
const tts = async (text, voice) => { const r = await fetch(`${SVC}/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, voice, format: 'mp3' }) }); if (!r.ok) throw new Error(`tts ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
const decode = (mp3) => { const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', 'pipe:0', '-f', 'f32le', '-ac', '1', '-ar', String(SR), 'pipe:1'], { input: mp3, maxBuffer: 1 << 28 }); const b = r.stdout; return new Float32Array(b.buffer, b.byteOffset, b.length / 4).slice(); };
const wav = (f) => { const b = Buffer.alloc(44 + f.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f.length * 2, 40); for (let i = 0; i < f.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, f[i])) * 32767), 44 + i * 2); return b; };
const stt = async (f) => (await (await fetch(`${SVC}/stt`, { method: 'POST', body: wav(f) })).json()).text || '';
let seed = 5; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const ir = (() => { const n = Math.round(0.15 * SR), h = new Float32Array(n); for (let i = 0; i < n; i++) h[i] = (rnd() - 0.5) * Math.exp(-i / (0.04 * SR)); h[0] = 1; return h; })();
function room(x, gain, delayMs) { // the speaker's sound back at the microphone: late, quieter, with the room's tail
	const d = Math.round((delayMs / 1000) * SR), y = new Float32Array(x.length + d + ir.length);
	for (let i = 0; i < x.length; i += 1) { const v = x[i] * gain; if (!v) continue; for (let j = 0; j < ir.length; j += 6) y[i + d + j] += v * ir[j] * (j ? 0.35 : 1); }
	return y;
}
const REPLIES = [
	['I heard you.', 'Test received, and the audio is working.'],
	['Test heard.', 'You got most of my last reply, up to the polling finishing with no change.', 'So yes, it is working.'],
	['Yes, I got it.', 'You said test heard, and I am hearing you fine.'],
	['It is close to done.', 'The warranty chat is waiting on its last background search.', 'Do you want me to tell you when the draft is ready?'],
	['The pool is at seventy two percent and all three drives are healthy.', 'Do you want me to look at the logs from last night?'],
	['Sorry, I only caught part of that.', 'What would you like me to do?'],
	['No problem.', 'I stopped the deploy and nothing was changed.', 'Want me to start it again later?'],
	['Done.', 'The usage bars now change color with how far you are past the pace tick.', 'Anything else?'],
];
const HIS = ['Stop.', 'Wait.', 'No.', 'Yes.', 'Cancel.', 'Hold on, check the switch first.', 'What about the garage door?', 'No, the other one.'];
const ANSWERS = ['Yes.', 'No.', 'Yes please.', 'Sure, go ahead.', 'No thanks.'];

const cases = [];
// times relative to the moment build gets the words (0): the clip's end plus the snapshot's 0.3 s and its trip, as test/voice-echo-set.json
const rebase = (c, endMs) => { const z = Math.round(endMs + 400); return { ...c, start: c.start - z, said: c.said.map((s) => ({ ...s, at: s.at - z, play: { start: s.play.start - z, dur: s.play.dur } })) }; };
const his = new Map(); for (const t of [...new Set([...HIS, ...ANSWERS])]) his.set(t, decode(await tts(t, 'jean')));
for (const reply of REPLIES) {
	const parts = await Promise.all(reply.map(async (t) => decode(await tts(t))));
	const said = [], T0 = 10_000; let t = T0; // ms on the scene's clock; the utterance's start and the plays share it
	for (let i = 0; i < reply.length; i++) { const dur = Math.round((parts[i].length / SR) * 1000); said.push({ at: t - 500, text: reply[i], play: { start: t, dur } }); t += dur + 100; }
	const total = new Float32Array(Math.ceil(((t + 3000) / 1000) * SR)); said.forEach((s, i) => total.set(parts[i], Math.round((s.play.start / 1000) * SR) - Math.round((T0 / 1000) * SR) + SR));
	const at0 = T0 - 1000; // the clip's sample 0 on the scene clock
	const clip = (sig, from, ms) => { const a = Math.max(0, Math.round(((from - at0) / 1000) * SR)); return sig.slice(a, a + Math.round((ms / 1000) * SR)); };
	const noise = (n, lvl) => Float32Array.from({ length: n }, () => (rnd() - 0.5) * lvl);
	for (const [gain, delay] of [[0.5, 60], [0.25, 150], [0.12, 250], [0.06, 120]]) {
		const mic = room(total, gain, delay); const nz = noise(mic.length, 0.004); for (let i = 0; i < mic.length; i++) mic[i] += nz[i];
		for (const s of said) {
			const sentStart = s.play.start, mid = sentStart + Math.round(rnd() * s.play.dur * 0.5);
			for (const [from, ms, how] of [[sentStart, 1100, 'iphone-cut'], [mid, 1400, 'iphone-cut-mid'], [sentStart, s.play.dur + 300, 'sentence'], [sentStart, t - sentStart + 300, 'to the end']]) {
				const pre = 400; // the detector's pre-roll: the clip starts 0.4 s before the echo was first heard
				const startEcho = from + delay; const f = clip(mic, startEcho - pre, ms + pre);
				const text = await stt(f); if (!text.trim()) continue;
				cases.push(rebase({ label: 'echo', kind: `echo ${how} g${gain}`, text, said, start: startEcho - pre }, startEcho + ms));
			}
			// his words over the echo (barge-in), starting somewhere in this sentence
			const w = HIS[Math.floor(rnd() * HIS.length)], hv = his.get(w), at = sentStart + Math.round(rnd() * s.play.dur * 0.6);
			const f = clip(mic, at - 400, (hv.length / SR) * 1000 + 900); const off = Math.round(0.4 * SR); for (let i = 0; i < hv.length && off + i < f.length; i++) f[off + i] += hv[i] * 0.9;
			const text = await stt(f); if (text.trim()) cases.push(rebase({ label: 'ben', kind: `barge g${gain}`, text, said, start: at - 400, his: w }, at - 400 + (f.length / SR) * 1000));
		}
		// his answer after the last sentence, if it was a question: into the tail of the room, then quiet
		const last = said.at(-1); if (/\?$/.test(last.text)) {
			const w = ANSWERS[Math.floor(rnd() * ANSWERS.length)], hv = his.get(w), at = last.play.start + last.play.dur + 300 + Math.round(rnd() * 900);
			const f = clip(mic, at - 400, (hv.length / SR) * 1000 + 900); const off = Math.round(0.4 * SR); for (let i = 0; i < hv.length && off + i < f.length; i++) f[off + i] += hv[i] * 0.9;
			const text = await stt(f); if (text.trim()) cases.push(rebase({ label: 'ben', kind: `answer g${gain}`, text, said, start: at - 400, his: w }, at - 400 + (f.length / SR) * 1000));
		}
	}
	process.stdout.write(`\r${cases.length} clips`);
}
writeFileSync(OUT, JSON.stringify({ cases }, null, 0));
console.log(`\nwrote ${cases.length} transcribed clips to ${OUT}`);
