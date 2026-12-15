// Do the activity sounds (thinking, reading, tool, question, background, finished, error: /voice/cues.js, 2026-12-07, set D with its
// percussion, every state's cue and loop pulses with the resource axes busy) or the short cues trip the speech detector? They are rendered offline to a WAV, fed to
// a real voice page as the fake microphone (Chromium's --use-file-for-fake-audio-capture, which loops) and we count how often the
// REAL detector (MicVAD, Silero v5, the page's own thresholds) enters "hearing" and how many utterances it posts. Control: a spoken
// sentence from voice-svc must be detected, so "0" for the sounds means something. They are tried at the default volume (40), at full
// volume (100, 6.25x) and 10x louder than full, to show the margin. Not a test of the speakers->room->microphone path (echo cancellation and real speakers are not in the loop).
// Usage: node app/test/voice-think-vad.mjs http://127.0.0.1:3994   (a throwaway instance; needs playwright + voice-svc)
import { chromium } from 'playwright';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
const base = process.argv[2] || 'http://127.0.0.1:3994', exe = process.env.CHROMIUM_EXE || undefined; // undefined: Playwright's own headless shell (the pinned 1217 path went stale)
const SR = 48000, dir = mkdtempSync('/tmp/vad-think-');
const wav = (f32) => { const b = Buffer.alloc(44 + f32.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f32.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f32.length * 2, 40); f32.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2)); return b; };
const mp3 = Buffer.from(await (await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Okay, let me look at that file and tell you what I find.', format: 'mp3' }) })).arrayBuffer()).toString('base64');
const b0 = await chromium.launch({ executablePath: exe }); const p0 = await b0.newPage(); await p0.goto(`${base}/voice/`); await p0.waitForFunction(() => window.voiceDebug);
const made = await p0.evaluate(async ({ mp3, SR }) => {
	const render = async (secs, fill) => { const oc = new OfflineAudioContext(1, SR * secs, SR); fill(oc); return Array.from((await oc.startRendering()).getChannelData(0)); };
	const acts = (scale) => render(44, (oc) => window.ActivityCues.renderAll(oc, oc.destination, { scale, from: 0.5 }));
	const dec = await new AudioContext().decodeAudioData(Uint8Array.from(atob(mp3), (c) => c.charCodeAt(0)).buffer);
	const speech = await render(Math.ceil(dec.duration) + 14, (oc) => { const s = oc.createBufferSource(); s.buffer = dec; s.connect(oc.destination); s.start(2); });
	// every short cue in turn (2026-11-19)
	const cues = (scale) => render(22, (oc) => { window.voiceDebug.cues.forEach((n, i) => { window.voiceDebug.cueAt(oc, oc.destination, 0.5 + i * 2, n, scale); window.voiceDebug.cueAt(oc, oc.destination, 11 + i * 2, n, scale); }); });
	return { real: await acts(1), full: await acts(6.25), x10: await acts(62.5), cues: await cues(1), cuesx10: await cues(10), speech };
}, { mp3, SR });
await b0.close();
const run = async (label, samples) => {
	const f = `${dir}/${label.replace(/\W+/g, '-')}.wav`; writeFileSync(f, wav(samples));
	const b = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
	const ctx = await b.newContext({ permissions: ['microphone'] }); await ctx.addInitScript(() => { window.__hear = 0; new MutationObserver(() => { if (document.body?.dataset.state === 'hearing') window.__hear++; }).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['data-state'] }); });
	const page = await ctx.newPage(); let posts = 0; page.on('request', (r) => { if (r.url().includes('/api/voice/turn')) posts++; });
	await page.goto(`${base}/voice/`); await page.waitForFunction(() => window.vad && document.getElementById('talk'));
	await page.click('#talk'); await page.waitForFunction(() => document.body.dataset.state === 'listening', null, { timeout: 30000 });
	await page.waitForTimeout(Math.max(22000, samples.length / SR * 1000));
	const r = { enteredHearing: await page.evaluate(() => window.__hear), utterancesPosted: posts }; await b.close(); return r;
};
const out = {};
for (const [label, key] of [['activity sounds at volume 40', 'real'], ['activity sounds at volume 100', 'full'], ['activity sounds 10x volume 100', 'x10'], ['short cues at real level', 'cues'], ['short cues x10', 'cuesx10'], ['CONTROL: spoken sentence', 'speech']]) out[label] = await run(label, made[key]);
rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(out, null, 1));
const quiet = (k) => out[k].enteredHearing === 0 && out[k].utterancesPosted === 0;
const bad = !quiet('activity sounds at volume 40') || !quiet('activity sounds at volume 100') || !quiet('short cues at real level') || out['CONTROL: spoken sentence'].utterancesPosted === 0;
console.log(bad ? 'FAIL' : 'ok');
process.exit(bad ? 1 : 0);
