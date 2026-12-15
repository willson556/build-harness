// Cut off mid-sentence (2026-12-08, voice proposal stage 0): a pause after "the" must not end the turn.
// A real voice page with a fake microphone hears a phrase, a pause, and the rest. Ends on a function word ("Where do we stand with
// the"), then 2.6 s of quiet (longer than the 2 s end of speech, shorter than 2 s + the 1.2 s hold): the page holds the turn and
// /turn gets ONE message with both parts, even though Smart Turn is asked three times in that pause. Control: a finished sentence and
// a 1.6 s pause (shorter than the 2 s end of speech) still splits in two, because Smart Turn ends the first part early (2026-12-08:
// the pause went from 1 to 2 s and Smart Turn is asked at 0.2, 0.7 and 1.2 s; measured: how soon after the first question it ended).
// The end-of-turn check (Smart Turn, real /api/voice/endcheck) is on, as live; /api/voice/stt goes to the real voice-svc.
// Usage: V=$(mktemp -d /tmp/vcwd-XXXX); eval "$(app/test/instance.sh start RESTRICT_CWD=$V VOICE_CWD=$V)"; node app/test/e2e-voice-hold.mjs "$BASE"
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { chromium, chromeExe, end } from './lib/browser.mjs';
const base = process.argv[2]; if (!base) { console.error('usage: e2e-voice-hold.mjs <base>'); process.exitCode = 2; }
const exe = chromeExe() || undefined;
const SR = 48000, dir = mkdtempSync('/tmp/vhold-');
const wav = (f32) => { const b = Buffer.alloc(44 + f32.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f32.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f32.length * 2, 40); f32.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2)); return b; };
const tts = async (text) => Buffer.from(await (await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, format: 'mp3', voice: 'eve' }) })).arrayBuffer()).toString('base64');
async function mic(textA, textB, gap, name) {
	const [a, b] = [await tts(textA), await tts(textB)];
	const b0 = await chromium.launch({ executablePath: exe }); const p0 = await b0.newPage(); await p0.goto(`${base}/voice/`);
	const samples = await p0.evaluate(async ({ a, b, SR, gap }) => {
		const ac = new AudioContext(), dec = (x) => ac.decodeAudioData(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)).buffer);
		const [da, db] = [await dec(a), await dec(b)];
		const edge = (d, last) => { const x = d.getChannelData(0); if (last) { for (let i = x.length - 1; i >= 0; i--) if (Math.abs(x[i]) > 0.02) return i / d.sampleRate; return d.duration; } for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.02) return i / d.sampleRate; return 0; };
		const t2 = 2 + edge(da, true) + gap - edge(db, false);
		const oc = new OfflineAudioContext(1, Math.ceil(SR * (t2 + db.duration + 24)), SR);
		for (const [d, t] of [[da, 2], [db, t2]]) { const s = oc.createBufferSource(); s.buffer = d; s.connect(oc.destination); s.start(t); }
		return Array.from((await oc.startRendering()).getChannelData(0));
	}, { a, b, SR, gap });
	await b0.close();
	const f = `${dir}/${name}.wav`; writeFileSync(f, wav(samples)); return f;
}
async function run(f, want, scores) { // scores: stand-in Smart Turn answers, in order (then the real ones)
	const br = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
	const ctx = await br.newContext({ permissions: ['microphone'] }); const page = await ctx.newPage();
	await page.addInitScript(() => { localStorage.voiceTurn = '1'; });
	const log = { stt: [], turn: [], end: [] }, t0 = Date.now(), at = () => Date.now() - t0;
	await page.route('**/api/voice/warm**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"state":"live","ms":0}' }));
	await page.route('**/api/voice/turn**', (r) => { const req = r.request(); log.turn.push({ at: at(), url: req.url(), body: /json/.test(req.headers()['content-type'] || '') ? req.postDataJSON() : null }); r.fulfill({ status: 200, contentType: 'application/json', body: '{"heard":"x","epoch":0}' }); });
	await page.route('**/api/voice/endcheck**', async (r) => { const e = { at: at() }; log.end.push(e); if (scores?.length) { e.turn = scores.shift(); e.stub = true; return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ turn: e.turn }) }); } const resp = await r.fetch(); const j = await resp.json(); e.turn = j.turn; r.fulfill({ response: resp, json: j }); });
	await page.route('**/api/voice/stt**', async (r) => { const resp = await r.fetch(); const j = await resp.json(); log.stt.push({ at: at(), text: j.text }); r.fulfill({ response: resp, json: j }); });
	await page.goto(`${base}/voice/`); await page.waitForFunction(() => window.vad && document.getElementById('talk'));
	await page.click('#talk'); await page.waitForFunction(() => document.body.dataset.state === 'listening', null, { timeout: 30000 });
	const deadline = Date.now() + 20000; while (log.turn.length < want && Date.now() < deadline) await page.waitForTimeout(250);
	await page.waitForTimeout(3000); // a second /turn that should not come
	const stats = await page.evaluate(() => window.voiceDebug.stats());
	await br.close();
	return { log, stats };
}
let fail = 0; const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail++; };
if (base) {
	const r1 = await run(await mic('Where do we stand with the', 'networks thermostat.', 2.6, 'cut'), 1);
	console.log(JSON.stringify({ stt: r1.log.stt, end: r1.log.end, turn: r1.log.turn.map((t) => ({ at: t.at, text: t.body?.text })), fnHold: r1.stats.fnHold, early: r1.stats.turnEarly }));
	check(r1.stats.fnHold >= 1, `the pause after "the" was held (fnHold ${r1.stats.fnHold})`);
	check(r1.log.turn.length === 1 && /stand/i.test(r1.log.turn[0].body?.text || '') && /thermostat/i.test(r1.log.turn[0].body?.text || ''), `one /turn with both parts: "${r1.log.turn.map((t) => t.body?.text).join(' | ')}"`);
	check(!/near=1/.test(r1.log.turn[0]?.url || ''), 'nothing was playing: not marked near');
	const r2 = await run(await mic('Where do we stand with the network.', 'And the thermostat.', 1.6, 'done'), 2);
	console.log(JSON.stringify({ end: r2.log.end, turn: r2.log.turn.map((t) => ({ at: t.at, text: t.body?.text })), fnHold: r2.stats.fnHold || 0, early: r2.stats.turnEarly }));
	check(!r2.stats.fnHold, 'a finished sentence is not held');
	check(r2.log.turn.length === 2 && !/thermostat/i.test(r2.log.turn[0].body?.text || ''), `a 1.6 s pause after a finished sentence still splits it (${r2.log.turn.length} /turn)`);
	check(r2.stats.turnEarly >= 1, `ended early by Smart Turn (turnEarly ${r2.stats.turnEarly})`);
	const e0 = r2.log.end[0], u0 = r2.log.turn[0];
	// the first question goes 0.2 s into the pause, so end of speech -> /turn is about this + 200 ms
	check(e0 && u0 && u0.at - e0.at + 200 < 1200, `first part sent ${e0 && u0 ? u0.at - e0.at + 200 : '?'} ms after he stopped (the pause alone: 2000 ms + STT); scores ${r2.log.end.map((e) => e.turn?.toFixed?.(2)).join(', ')}`);
	// a later question counts: the first answer (0.2 s in) says not done, the second (0.7 s in) says done, so it ends then
	const r3 = await run(await mic('Where do we stand with the network.', 'And the thermostat.', 1.6, 'done'), 2, [0.5, 0.95]);
	console.log(JSON.stringify({ end: r3.log.end, turn: r3.log.turn.map((t) => ({ at: t.at, text: t.body?.text })), early: r3.stats.turnEarly, wait: r3.stats.turnWait }));
	const [q1, q2] = r3.log.end, v0 = r3.log.turn[0];
	check(q1 && q2 && q2.at - q1.at >= 400 && q2.at - q1.at < 800, `asked again in the same pause, ${q1 && q2 ? q2.at - q1.at : '?'} ms after the first question (0.2 s and 0.7 s in)`);
	check(r3.stats.turnEarly >= 1 && r3.log.turn.length === 2 && !/thermostat/i.test(v0?.body?.text || ''), `the second answer ended the first part early (turnEarly ${r3.stats.turnEarly}, ${r3.log.turn.length} /turn)`);
	check(v0 && q2 && v0.at - q2.at < 600, `sent ${v0 && q2 ? v0.at - q2.at : '?'} ms after the second answer, ${v0 && q1 ? v0.at - q1.at + 200 : '?'} ms after he stopped`);
}
rmSync(dir, { recursive: true, force: true });
console.log(fail ? `${fail} FAILED` : 'all ok');
end(fail || !base ? 1 : 0);
