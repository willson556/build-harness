// Usage: node app/test/e2e-voice-mute-send.mjs <throwaway base> <its scratch dir>
// A mute right after he stops talking sends what he said (Ben, 2026-12-01: "I often use mute to signal I am done talking, but it
// cancels what I just sent"; voice.js setMuted / finishedUtterance). The conversation bar, embedded, with a fake microphone (a sentence
// from voice-svc, then quiet, looping every ~13 s); /api/voice/turn is answered by the test (no claude turn). Checks:
//   1. a mute in the pause after the sentence (before the 2 s end of turn) posts the sentence once, and the bar shows muted
//   2. a mute in the middle of the sentence posts nothing (cancel, as before)
//   3. unmuted, a sentence that simply ends is posted as usual
// Needs playwright + voice-svc (TTS for the fake microphone).
import { chromium, chromeExe } from './lib/browser.mjs';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
const [base, scratch] = process.argv.slice(2);
if (!base || !scratch) { console.error('usage: e2e-voice-mute-send.mjs <base> <scratch>'); process.exitCode = 2; throw new Error('usage'); }
const exe = chromeExe() || undefined; // the pinned 1217 path went stale
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const SR = 48000, dir = mkdtempSync('/tmp/vmsend-');
const wav = (f32) => { const b = Buffer.alloc(44 + f32.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f32.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f32.length * 2, 40); f32.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2)); return b; };
const mp3 = Buffer.from(await (await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Can you check whether the backup job finished last night, and tell me how big it was.', format: 'mp3' }) })).arrayBuffer()).toString('base64');
const b0 = await chromium.launch({ executablePath: exe }); const p0 = await b0.newPage(); await p0.goto(`${base}/voice/`);
const speech = await p0.evaluate(async ({ mp3, SR }) => { // speech at 2 s, then quiet: loops every ~13 s
	const dec = await new AudioContext().decodeAudioData(Uint8Array.from(atob(mp3), (c) => c.charCodeAt(0)).buffer);
	const oc = new OfflineAudioContext(1, SR * (Math.ceil(dec.duration) + 8), SR); const s = oc.createBufferSource(); s.buffer = dec; s.connect(oc.destination); s.start(2);
	return Array.from((await oc.startRendering()).getChannelData(0));
}, { mp3, SR });
await b0.close();
const f = `${dir}/speech.wav`; writeFileSync(f, wav(speech));

const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { convo: true });

const b = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ permissions: ['microphone'], viewport: { width: 390, height: 56 } });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const turns = [];
await p.route('**/api/voice/turn**', (r) => { const q = r.request(); turns.push({ at: Date.now(), type: q.headers()['content-type'], bytes: q.postDataBuffer()?.length || 0 }); r.fulfill({ status: 200, contentType: 'application/json', body: '{"heard":"x","epoch":0}' }); });
await p.route('**/api/voice/warm**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"state":"live","ms":0}' }));
await p.goto(`${base}/voice/?embed=1&session=${id}`); await p.waitForFunction(() => window.vad && document.getElementById('talk'));
const state = () => p.evaluate(() => ({ state: document.body.dataset.state, muted: window.voiceMuted(), text: document.getElementById('status').textContent }));
const waitFor = (fn, arg, t = 30000) => p.waitForFunction(fn, arg, { timeout: t, polling: 16 }).then(() => true, () => false);
const quiet = () => p.evaluate(() => window.voiceDebug.quietMs());

await p.click('#talk');
ok(await waitFor(() => document.body.dataset.state === 'listening'), 'starts listening');

// 1. he finishes the sentence, then taps mute within the pause
ok(await waitFor(() => document.body.dataset.state === 'hearing', null, 20000), 'hears the sentence');
ok(await waitFor(() => (window.voiceDebug.quietMs() ?? 0) >= 350, null, 15000), 'the sentence ends (a pause begins)');
const q1 = await quiet(), n0 = turns.length, t1 = Date.now();
await p.click('#talk');
ok(await waitFor(() => window.voiceMuted()), 'the tap mutes');
await p.waitForTimeout(2500);
ok(turns.length === n0 + 1, `mute ${q1} ms into the pause sends the sentence once (${turns.length - n0} posted)`);
const t = turns[n0];
ok(t && t.at - t1 < 1500 && (/wav/.test(t.type) ? t.bytes > 32000 * 2 : /json/.test(t.type)), `posted at once, the whole sentence (${t ? `${t.type}, ${t.bytes} bytes, ${t.at - t1} ms after the tap` : 'none'})`);
let s = await state(); ok(s.muted && s.text.startsWith('Muted'), `the bar shows muted ("${s.text}")`);
ok((await p.evaluate(() => window.voiceDebug.stats().muteSends)) === 1, 'counted as a mute-send');

// 2. unmute; next loop: mute in the middle of the sentence cancels
await p.click('#talk'); await p.waitForTimeout(1200);
ok(!(await p.evaluate(() => window.voiceMuted())), 'unmuted');
ok(await waitFor(() => document.body.dataset.state === 'hearing', null, 20000), 'hears the sentence again');
await p.waitForTimeout(1200);
const q2 = await quiet(), n1 = turns.length;
await p.click('#talk');
ok(q2 !== null && q2 < 200, `muted while still talking (${q2} ms of quiet)`);
await p.waitForTimeout(5000);
ok(turns.length === n1, `mute mid-sentence posts nothing (${turns.length - n1} posted)`);

// 3. unmute; next loop: a sentence that ends on its own is posted once
await p.click('#talk'); await p.waitForTimeout(1200);
const n2 = turns.length;
ok(await waitFor(() => document.body.dataset.state === 'hearing', null, 20000), 'hears the sentence a third time');
ok(await waitFor((n) => document.body.dataset.state !== 'hearing', n2, 15000), 'the sentence ends');
for (const end = Date.now() + 4000; turns.length === n2 && Date.now() < end;) await p.waitForTimeout(100); // the 2 s pause, unless Smart Turn ends it sooner
await p.waitForTimeout(500);
ok(turns.length === n2 + 1, `unmuted, the sentence is posted at its natural end (${turns.length - n2} posted)`);
ok((await p.evaluate(() => window.voiceDebug.stats().muteSends)) === 1, 'no further mute-sends');

await p.evaluate(() => window.voiceEnd());
ok(!errs.length, `no page errors ${errs.join(' | ')}`);
await b.close(); rmSync(dir, { recursive: true, force: true });
await api('PATCH', `/api/sessions/${id}`, { convo: false }).catch(() => {});
