// Usage: node app/test/e2e-voice-heard.mjs <throwaway base> <its scratch dir>
// What Ben heard of a spoken reply (lib/voice-heard.mjs, task board 2026-12-03). The embedded conversation bar in headless Chromium, a looping
// spoken sentence from voice-svc as the fake microphone (headphones mode, so talking over Claude cuts at once). Checks:
//  1. the bar opens its stream with heard=1 and reports each sentence's start and length (/api/voice/heard plays, numbered like the audio);
//  2. barge-in: muted while Claude reads a long reply, unmuted after a sentence or two, the looping speech talks over it: a cut 'barge'
//     report goes out, and the transcript's next user message carries a hidden "Voice playback" note whose "up to" words are words that
//     were played and whose "from" words were not fully played, reason "talking over it";
//  3. Stop: another long reply, the Stop button, then a typed message: its note says "they stopped it".
// Needs voice-svc; three Haiku turns.
import { chromium, chromeExe } from './lib/browser.mjs';
import { writeFileSync, mkdtempSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import os from 'node:os';
const [base, scratch] = process.argv.slice(2);
const exe = chromeExe(); // the newest installed headless shell (the 1217 cache went on 2026-12-07)
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SR = 48000, dir = mkdtempSync('/tmp/vheard-');
const wav = (f32) => { const b = Buffer.alloc(44 + f32.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + f32.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(f32.length * 2, 40); f32.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2)); return b; };
const mp3 = Buffer.from(await (await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Okay, thanks. Please just say the word banana now.', format: 'mp3' }) })).arrayBuffer()).toString('base64');
const b0 = await chromium.launch({ executablePath: exe }); const p0 = await b0.newPage(); await p0.goto(`${base}/voice/`);
const speech = await p0.evaluate(async ({ mp3, SR }) => { // speech at 1 s, then quiet: loops every ~8 s
	const dec = await new AudioContext().decodeAudioData(Uint8Array.from(atob(mp3), (c) => c.charCodeAt(0)).buffer);
	const oc = new OfflineAudioContext(1, SR * (Math.ceil(dec.duration) + 4), SR); const s = oc.createBufferSource(); s.buffer = dec; s.connect(oc.destination); s.start(1);
	return Array.from((await oc.startRendering()).getChannelData(0));
}, { mp3, SR });
await b0.close();
const f = `${dir}/speech.wav`; writeFileSync(f, wav(speech));

const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { convo: true });
// the transcript's user messages (hidden notes included): Claude Code's own file
const transcript = () => {
	const root = `${os.homedir()}/.claude/projects`, d = readdirSync(root).find((x) => existsSync(`${root}/${x}/${id}.jsonl`));
	if (!d) return [];
	return readFileSync(`${root}/${d}/${id}.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
		.filter((e) => e?.type === 'user' && Array.isArray(e.message?.content)).map((e) => e.message.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'));
};
const notes = () => transcript().filter((t) => t.includes('Voice playback'));

const b = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${f}`, '--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ permissions: ['microphone'], viewport: { width: 390, height: 56 } });
await ctx.addInitScript(() => { localStorage.voiceEcho = 'headphones'; });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const reports = [], audio = new Map(); let streamUrl = '';
p.on('request', (r) => {
	if (r.url().includes('/api/voice/heard')) reports.push({ at: Date.now(), ...JSON.parse(r.postData() || '{}') });
	if (r.url().includes('/api/voice/events')) streamUrl = r.url();
});
// the audio events' texts by number: a second listener on the same stream would add its own sentences, so read the page's own
await ctx.exposeFunction('__audio', (n, text) => audio.set(n, text));
await ctx.addInitScript(() => {
	const ES = window.EventSource;
	window.EventSource = class extends ES { constructor(u) { super(u); this.addEventListener('message', (m) => { try { const e = JSON.parse(m.data); if (e.t === 'audio' && e.text != null) window.__audio(e.n, e.text); /* a streamed sentence's later pieces carry no text */ } catch {} }); } };
});
await p.goto(`${base}/voice/?embed=1&session=${id}`); await p.waitForFunction(() => window.vad && document.getElementById('talk'));
const waitFor = (fn, arg, t = 60000) => p.waitForFunction(fn, arg, { timeout: t }).then(() => true, () => false);
const until = async (fn, t = 90000) => { const end = Date.now() + t; while (Date.now() < end) { if (await fn()) return true; await sleep(250); } return false; };
const LONG = 'Write eight plain sentences about the sea, each about twenty words long, no lists, no markdown, nothing before or after.';

await p.click('#talk');
ok(await waitFor(() => document.body.dataset.state === 'listening'), 'starts listening');
ok(/[?&]heard=1/.test(streamUrl), 'the stream says it reports playback (heard=1)');
await p.click('#talk'); await p.waitForTimeout(500); // mute while the reply starts
ok(await p.evaluate(() => window.voiceMuted()), 'muted');

// --- 2. barge-in ---
await api('POST', `/api/sessions/${id}/messages`, { text: LONG });
const plays = () => reports.flatMap((r) => (r.plays || []).map((x) => ({ ...x, at: r.at })));
ok(await until(() => plays().length >= 2), `sentences are reported as they are scheduled (${plays().length})`);
ok(plays().every((x) => audio.has(x.n) && x.dur > (x.part != null ? 50 : 300)), 'each report names a sentence the stream sent, with its length (a streamed piece, part N, is shorter)');
await sleep(5000); // a sentence or so has been heard
await p.click('#talk'); // unmute: the looping speech talks over Claude within ~8 s
ok(await until(() => reports.some((r) => r.cut === 'barge'), 20000), 'talking over it sends a cut report');
const cutAt = reports.find((r) => r.cut === 'barge').at;
ok(await until(() => notes().length >= 1, 60000), 'the next message carries a hidden playback note');
let note = notes()[0] || '';
console.log('     ' + note.replace(/<\/?system-reminder>/g, ''));
ok(/talking over it/.test(note), 'reason: talking over it');
// the "up to" words were played before the cut, the "from" words were not (all by the page's own schedule)
const q = (re) => (re.exec(note)?.[1] || '').replace(/…/g, '').trim();
const upto = q(/up to "([^"]*)"/), from = q(/(?:from|Not heard, as spoken:) "([^"]*)"/), none = /heard none/.test(note);
const sched = plays().map((x) => ({ text: audio.get(x.n), start: x.at + x.in, end: x.at + x.in + x.dur }));
const full = sched.filter((s) => s.end <= cutAt).map((s) => s.text).join(' '), all = [...audio.values()].join(' ');
ok(none ? !full : (upto && (full + ' ' + (sched.find((s) => s.start <= cutAt && s.end > cutAt)?.text || '')).includes(upto.split(' ').slice(-4).join(' '))), `"up to" words were played before the cut ("${upto}")`);
ok(from && all.includes(from.split(' ').slice(0, 3).join(' ')) && !(full.endsWith(from) || (from.split(' ').length > 4 && full.includes(from))), `"from" words were not fully played ("${from}")`);
ok(transcript().some((t) => t.includes('Voice playback') && /banana|thanks/i.test(t)), 'the note rides on the spoken message itself'); // since Smart Turn (2026-12-05) "Okay, thanks." + pause may go alone, the banana sentence after it
await p.click('#talk'); await p.waitForTimeout(300); // mute at once: the looping speech would talk over the answer too (a correct note, but not this test's)

// --- 3. Stop, then a typed message ---
await until(() => p.evaluate(() => window.voiceDebug.playing() === 0 && document.body.dataset.state === 'listening'), 60000); // the answer to it has been said
ok(await p.evaluate(() => window.voiceMuted()), 'muted again');
const before = reports.length;
await api('POST', `/api/sessions/${id}/messages`, { text: LONG });
ok(await until(() => reports.slice(before).some((r) => r.plays?.length)), 'the second reply is being read');
await sleep(3000);
await waitFor(() => window.voiceDebug.playing() > 0, null, 15000); // Stop while a sentence is audible (between sentences only the server's own cut is recorded)
ok(await waitFor(() => !document.getElementById('stop').hidden, null, 5000), 'Stop button shown');
await p.click('#stop');
ok(await until(() => reports.slice(before).some((r) => r.cut === 'stop'), 5000), 'Stop sends a stop report');
await sleep(3000);
await api('POST', `/api/sessions/${id}/messages`, { text: 'Thanks. Reply with one word: ok.' });
const typed = () => transcript().find((t) => t.includes('Reply with one word: ok')) || '';
ok(await until(() => typed().includes('Voice playback'), 60000), 'the typed message after Stop carries a note');
note = typed().slice(typed().indexOf('<system-reminder>Voice playback')); console.log('     ' + note.replace(/<\/?system-reminder>/g, ''));
ok(/stopped it/.test(note), 'reason: they stopped it');
ok(!errs.length, `no page errors ${errs.join(' | ')}`);

await api('PATCH', `/api/sessions/${id}`, { convo: false }).catch(() => {});
await b.close();
