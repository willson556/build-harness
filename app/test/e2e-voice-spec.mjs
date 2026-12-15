// Pre-warm and speculative transcription in the voice page (2026-11-19, see "Pre-warm" in docs/LATENCY.md).
// A real voice page with a fake microphone (Chromium's --use-file-for-fake-audio-capture) hears: 2 s of quiet, a sentence,
// a 0.6 s pause (longer than the 0.3 s snapshot point, shorter than the 2 s end of turn), a second sentence, then quiet.
// /api/voice/warm and /api/voice/turn are answered by the test (no claude process, no turn); /api/voice/stt goes to the real
// server and voice-svc. Checks:
//   1. warm is called when the conversation starts and when he starts talking
//   2. the snapshot taken in the 0.6 s pause is thrown away (he went on), a second one is taken in the final pause
//   3. /turn gets JSON { text, spoken: true } holding BOTH sentences, not the recording; specHit = 1
//   4. with /stt failing, /turn falls back to the recording (audio/wav); specMiss = 1
//   (1-4 run with the end-of-turn check off, localStorage voiceTurn = '0', so the 0.6 s pause is waited out as before)
//   5. end-of-turn check on (2026-12-05, Smart Turn in voice-svc, real /api/voice/endcheck): 0.2 s into the 0.6 s pause the first,
//      finished sentence is judged done, so it goes to /turn on its own without waiting out the pause, the second sentence
//      arrives as a second /turn (ended early too when its score reaches 0.9, which varies run to run)
// Usage: node app/test/e2e-voice-spec.mjs <throwaway base>   (needs playwright + voice-svc with Smart Turn)
// The standalone voice page starts its session in VOICE_CWD (default home), which a throwaway instance refuses, so:
//   V=$(mktemp -d /tmp/vcwd-XXXX); eval "$(app/test/instance.sh start RESTRICT_CWD=$V VOICE_CWD=$V)"
import { chromium, chromeExe } from './lib/browser.mjs';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
const base = process.argv[2]; if (!base) { console.error('usage: e2e-voice-spec.mjs <base>'); process.exit(2); }
const exe = chromeExe() || undefined; // the pinned 1217 path went stale
const SR = 48000, dir = mkdtempSync('/tmp/vspec-');
const wav = (f32) => { const b = Buffer.alloc(44 + f32.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f32.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f32.length * 2, 40); f32.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2)); return b; };
const tts = async (text) => Buffer.from(await (await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, format: 'mp3', voice: 'eve' }) })).arrayBuffer()).toString('base64');
const [a, b] = [await tts('Can you check whether the backup job finished last night.'), await tts('And tell me how big it was.')];
const b0 = await chromium.launch({ executablePath: exe }); const p0 = await b0.newPage(); await p0.goto(`${base}/voice/`);
const samples = await p0.evaluate(async ({ a, b, SR }) => {
	const ac = new AudioContext(), dec = (x) => ac.decodeAudioData(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)).buffer);
	const [da, db] = [await dec(a), await dec(b)], gap = 0.6;
	// the clips carry silence of their own: the pause is measured from the last loud sample of the first to the first loud one of the second
	const edge = (d, last) => { const x = d.getChannelData(0); if (last) { for (let i = x.length - 1; i >= 0; i--) if (Math.abs(x[i]) > 0.02) return i / d.sampleRate; return d.duration; } for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.02) return i / d.sampleRate; return 0; };
	const t2 = 2 + edge(da, true) + gap - edge(db, false);
	const oc = new OfflineAudioContext(1, Math.ceil(SR * (t2 + db.duration + 24)), SR);
	for (const [d, t] of [[da, 2], [db, t2]]) { const s = oc.createBufferSource(); s.buffer = d; s.connect(oc.destination); s.start(t); }
	return Array.from((await oc.startRendering()).getChannelData(0));
}, { a, b, SR });
await b0.close();
const f = `${dir}/mic.wav`; writeFileSync(f, wav(samples));

async function run({ sttFails, turn = false, want = 1 }) {
	const br = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
	const ctx = await br.newContext({ permissions: ['microphone'] }); const page = await ctx.newPage();
	await page.addInitScript((on) => { localStorage.voiceTurn = on ? '1' : '0'; }, turn);
	const log = { warm: [], stt: [], turn: [], end: [] }, t0 = Date.now(), at = () => Date.now() - t0;
	await page.route('**/api/voice/endcheck**', async (r) => { const e = { at: at() }; log.end.push(e); const resp = await r.fetch(); const j = await resp.json(); e.turn = j.turn; e.back = at(); r.fulfill({ response: resp, json: j }); });
	await page.route('**/api/voice/warm**', (r) => { log.warm.push(at()); r.fulfill({ status: 200, contentType: 'application/json', body: '{"state":"live","ms":0}' }); });
	await page.route('**/api/voice/turn**', (r) => { const req = r.request(); log.turn.push({ at: at(), type: req.headers()['content-type'], body: /json/.test(req.headers()['content-type'] || '') ? req.postDataJSON() : null, bytes: req.postDataBuffer()?.length }); r.fulfill({ status: 200, contentType: 'application/json', body: '{"heard":"x","epoch":0}' }); });
	await page.route('**/api/voice/stt**', async (r) => { const e = { at: at() }; log.stt.push(e); if (sttFails) return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"down"}' }); const resp = await r.fetch(); const j = await resp.json(); e.text = j.text; e.back = at(); r.fulfill({ response: resp, json: j }); });
	await page.goto(`${base}/voice/`); await page.waitForFunction(() => window.vad && document.getElementById('talk'));
	await page.click('#talk'); await page.waitForFunction(() => document.body.dataset.state === 'listening', null, { timeout: 30000 });
	const deadline = Date.now() + 20000; while (log.turn.length < want && Date.now() < deadline) await page.waitForTimeout(250);
	await page.waitForTimeout(500);
	const stats = await page.evaluate(() => window.voiceDebug.stats());
	await br.close();
	return { log, stats };
}
let fail = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail++; };
const r1 = await run({ sttFails: false });
console.log(JSON.stringify({ warm: r1.log.warm, stt: r1.log.stt, turn: r1.log.turn.map((t) => ({ ...t, body: t.body })), spec: { hit: r1.stats.specHit, miss: r1.stats.specMiss } }));
check(r1.log.warm.length >= 1 && r1.log.warm[0] < (r1.log.stt[0]?.at ?? 1e9) - 2000, `warm when the conversation starts, before he talks (${r1.log.warm.length} calls; the one at speech start is skipped within 20 s of it)`);
check(r1.log.stt.length >= 2, `a snapshot in the mid pause and one at the end (${r1.log.stt.length} /stt calls)`);
const t = r1.log.turn[0];
check(r1.log.turn.length === 1 && t.body?.spoken === true, '/turn got the transcript as { text, spoken: true }');
check(/backup/i.test(t?.body?.text || '') && /big/i.test(t?.body?.text || ''), `the transcript holds both sentences: "${t?.body?.text}"`);
const last = r1.log.stt.at(-1);
check(last && t && t.at - last.at >= 500, `the last snapshot went out ${t && last ? t.at - last.at : '?'} ms before the end of the turn (transcribed ${last?.back - last?.at} ms)`);
check(r1.stats.specHit === 1 && r1.stats.specMiss === 0, 'specHit 1, specMiss 0');
const r2 = await run({ sttFails: true });
const t2 = r2.log.turn[0];
check(r2.log.turn.length === 1 && /audio\/wav/.test(t2?.type || '') && t2.bytes > 10000, `stt failing: /turn falls back to the recording (${t2?.type}, ${t2?.bytes} bytes)`);
check(r2.stats.specMiss === 1, 'specMiss 1');
check(r1.log.end.length === 0 && r2.log.end.length === 0, 'with voiceTurn = 0 no end-of-turn check is asked');
const r3 = await run({ sttFails: false, turn: true, want: 2 });
console.log(JSON.stringify({ end: r3.log.end, stt: r3.log.stt, turn: r3.log.turn.map((t) => ({ at: t.at, text: t.body?.text })), early: r3.stats.turnEarly, wait: r3.stats.turnWait }));
const [e1] = r3.log.end, [u1, u2] = r3.log.turn;
check(e1 && e1.turn >= 0.9, `the first pause is judged a finished turn (turn = ${e1?.turn}, answered in ${e1 ? e1.back - e1.at : '?'} ms)`);
check(r3.stats.turnEarly >= 1, `turnEarly ${r3.stats.turnEarly} (the first sentence; the second's score varies around 0.9 with the fake mic's timing: ${r3.log.end.slice(1).map((e) => e.turn).join(', ')})`);
console.log(`info: last words at ${u2?.at} ms vs ${r1.log.turn[0]?.at} ms with the pause waited out (same audio; sooner only when the second end is judged done too)`);
check(u1?.body?.spoken === true && /backup/i.test(u1.body.text) && !/big/i.test(u1.body.text), `first /turn holds only the first sentence: "${u1?.body?.text}"`);
check(u1 && e1 && u1.at - e1.at < 1500, `and went out ${u1 && e1 ? u1.at - e1.at : '?'} ms after the end-of-turn check (STT-bound; the pause alone would be 2 s plus STT)`);
check(/big/i.test(u2?.body?.text || ''), `the second sentence arrives as its own /turn: "${u2?.body?.text}"`);
rmSync(dir, { recursive: true, force: true });
console.log(fail ? `${fail} FAILED` : 'all ok');
process.exit(fail ? 1 : 0);
