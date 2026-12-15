// Meeting audio from a screen share (Ben, 2026-12-02: "make the meeting audio capture work from screenshare on mac"). Throwaway
// instance this script starts itself, real meeting-svc (speech to text). Chromium's fake audio device plays a spoken clip; the
// panel's getDisplayMedia is replaced by one that returns a canvas "screen" plus that audio, as Chrome does when "Share system
// audio" is on. Checks:
//   1. Chromium: Screen with sound and no call audio yet → the share becomes the Call source ("Them"), the speech is transcribed
//      as a tab line, the share's ✕ stops the call audio too; a second Screen while it runs asks for no sound and stays a screen.
//   2. Chromium: Screen whose share has no sound (sound switched off in the picker) → a plain Screen 1, Call stays off.
//   3. "Safari" (no navigator.userAgentData): Call reads a loopback input device (BlackHole 2ch) with getUserMedia, no processing;
//      a Screen share with BlackHole visible starts it too; with no loopback device, Call says to use Chrome or install BlackHole.
// Usage: node app/test/e2e-meeting-call-share.mjs [speech.wav]   (no wav: made with voice-svc's TTS; PLAYWRIGHT_DIR in a worktree)
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch, check, summary, waitFor, sleep, end } from './lib/browser.mjs';

const HERE = import.meta.dirname;
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-callshare-'));
let WAV = process.argv[2];
if (!WAV) {
	const r = await fetch('http://127.0.0.1:8110/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Hello everyone, thanks for joining the call. Let us go over the launch plan for next week. The budget review is on Thursday.', format: 'wav' }) }).catch(() => null);
	if (!r?.ok) { console.error('no speech clip: voice-svc TTS is not running; pass a wav'); await fs.rm(F, { recursive: true, force: true }); end(2); }
	const raw = path.join(F, 'raw.wav'); WAV = path.join(F, 'say.wav');
	await fs.writeFile(raw, Buffer.from(await r.arrayBuffer()));
	const ff = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', raw, '-ar', '48000', '-ac', '1', '-af', 'apad=pad_dur=3', WAV]);
	if (ff.status !== 0) { console.error('ffmpeg failed', String(ff.stderr)); await fs.rm(F, { recursive: true, force: true }); end(2); }
}
const WS = path.join(F, 'ws'), PROJ = path.join(WS, 'proj'), P = path.join(F, 'p');
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(P, { recursive: true });
const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', 'MEETING_MINUTES=0', `ACCOUNTS=personal:${P}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const api = async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return r.json().catch(() => ({})); };

// replaces getDisplayMedia (and, as "Safari", userAgentData and the device list); records what the page asked for
const FAKE = ({ safari, loop, sound }) => {
	window.__asked = [];
	if (safari) Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined, configurable: true });
	const md = navigator.mediaDevices, gum = md.getUserMedia.bind(md), en = md.enumerateDevices.bind(md);
	const screen = () => { const c = document.createElement('canvas'); c.width = 640; c.height = 360; const g = c.getContext('2d'); g.fillStyle = '#246'; g.fillRect(0, 0, 640, 360); setInterval(() => g.fillRect(0, 0, 1, 1), 200); const t = c.captureStream(5).getVideoTracks()[0]; const gs = t.getSettings.bind(t); t.getSettings = () => ({ ...gs(), displaySurface: window.__surface || 'monitor' }); return t; };
	md.getDisplayMedia = async (o) => {
		window.__asked.push({ display: true, audio: o.audio, systemAudio: o.systemAudio });
		const tracks = [screen()];
		if (o.audio && window.__sound) tracks.push(...(await gum({ audio: true })).getAudioTracks());
		return new MediaStream(tracks);
	};
	window.__sound = sound;
	if (loop) {
		md.enumerateDevices = async () => [...(await en()), { kind: 'audioinput', deviceId: 'bh2', groupId: 'bh', label: 'BlackHole 2ch (Virtual)', toJSON() { return this; } }];
		md.getUserMedia = async (c) => { if (c?.audio?.deviceId?.exact === 'bh2') { window.__asked.push({ loop: true, audio: c.audio }); return gum({ audio: true }); } return gum(c); };
	}
};

const errs = [], browser = await launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`, '--autoplay-policy=no-user-gesture-required'] });
async function panel(opts) {
	const { id } = await api('POST', '/api/sessions', { cwd: PROJ });
	await api('PATCH', `/api/sessions/${id}`, { meeting: true });
	const c = await browser.newContext({ viewport: { width: 900, height: 800 }, permissions: ['microphone'] });
	await c.addInitScript(FAKE, opts);
	const pg = await c.newPage();
	pg.on('pageerror', (e) => errs.push(e.message));
	await pg.goto(`${BASE}/meeting/?session=${id}`); await pg.waitForSelector('#scr', { state: 'attached' });
	await sleep(500);
	const st = () => pg.evaluate(() => ({ call: Boolean(window.meetingDebug.SRC.tab.on), mic: Boolean(window.meetingDebug.SRC.mic.on), scr: window.meetingDebug.SCR.map((s) => `${s.kind}:${s.label}`), asked: window.__asked, errs: [...document.querySelectorAll('p.err')].map((p) => p.textContent) }));
	return { id, pg, c, st };
}
try {
	// ---- 1. Chromium, a screen share with sound
	{
		const { id, pg, c, st } = await panel({ safari: false, loop: false, sound: true });
		await pg.click('#scr');
		const s1 = await waitFor(async () => { const s = await st(); return s.call ? s : null; }, { timeout: 15000 });
		check('Chromium: Screen asked for sound (systemAudio include)', (await st()).asked[0]?.audio && (await st()).asked[0]?.systemAudio === 'include', JSON.stringify((await st()).asked));
		check('Chromium: a screen share with sound becomes the Call source', Boolean(s1) && s1.scr.join() === 'tab:Call' && !s1.mic, JSON.stringify(await st()));
		const heard = await waitFor(() => pg.evaluate(() => [...document.querySelectorAll('.ln:not(.screen)')].map((l) => l.textContent).find((t) => /launch|budget|everyone/i.test(t)) || null), { timeout: 40000 });
		check('Chromium: the shared sound is transcribed as a line', Boolean(heard), heard || JSON.stringify(await pg.evaluate(() => [...document.querySelectorAll('.ln, p.err')].map((l) => l.textContent))));
		await pg.click('#scr');
		await waitFor(async () => (await st()).scr.length === 2, { timeout: 5000 });
		const s2 = await st();
		check('Chromium: a second Screen while call audio runs asks for no sound and is a plain screen', s2.asked[1]?.audio === false && s2.scr.join() === 'tab:Call,screen:Screen 1' && s2.call, JSON.stringify(s2));
		await pg.screenshot({ path: path.join(F, 'chromium.png') }).catch(() => {});
		await pg.locator('.schip').first().locator('button', { hasText: '✕' }).dispatchEvent('click'); // the chip row is folded in a narrow panel
		const s3 = await waitFor(async () => { const s = await st(); return !s.call ? s : null; }, { timeout: 5000 });
		check('Chromium: the Call share\'s ✕ stops the call audio, Screen 1 stays', Boolean(s3) && s3.scr.join() === 'screen:Screen 1', JSON.stringify(await st()));
		await c.close();
	}
	// ---- 2. Chromium, a share with its sound switched off
	{
		const { pg, c, st } = await panel({ safari: false, loop: false, sound: false });
		await pg.click('#scr');
		await waitFor(async () => (await st()).scr.length === 1, { timeout: 5000 }); await sleep(500);
		const s = await st();
		check('Chromium: a share without sound is a plain screen, Call stays off, one hint about "Share system audio"', s.scr.join() === 'screen:Screen 1' && !s.call && s.errs.length === 1 && /Share system audio/.test(s.errs[0]), JSON.stringify(s));
		await c.close();
	}
	// ---- 2b. Chromium: a TAB shared with sound stays a plain screen (Chrome turns tab audio on by default); a call-audio start
	// that fails keeps the share as a plain screen
	{
		const { pg, c, st } = await panel({ safari: false, loop: false, sound: true });
		await pg.evaluate(() => { window.__surface = 'browser'; });
		await pg.click('#scr');
		await waitFor(async () => (await st()).scr.length === 1, { timeout: 5000 }); await sleep(800);
		const s = await st();
		check('Chromium: a tab shared with sound stays a plain screen, no Call, no hint', s.scr.join() === 'screen:Screen 1' && !s.call && !s.errs.length, JSON.stringify(s));
		await pg.locator('.schip button', { hasText: '✕' }).first().dispatchEvent('click');
		await waitFor(async () => !(await st()).scr.length, { timeout: 3000 });
		await pg.evaluate(() => { window.__surface = 'monitor'; window.vad.MicVAD.new = async () => { throw new Error('the speech model failed to load'); }; });
		await pg.click('#scr');
		const f = await waitFor(async () => { const x = await st(); return x.errs.length && x.scr.length ? x : null; }, { timeout: 8000 });
		const live = await pg.evaluate(() => window.meetingDebug.SCR.map((x) => x.track.readyState).join());
		check('Chromium: a call-audio start that fails keeps the screen shared as a plain screen', Boolean(f) && f.scr.join() === 'screen:Screen 1' && !f.call && /speech model/.test(f.errs.join()) && live === 'live', JSON.stringify({ f: await st(), live }));
		await c.close();
	}
	// ---- 3. "Safari": a loopback device
	{
		const { pg, c, st } = await panel({ safari: true, loop: true, sound: false });
		await pg.click('#tab');
		const s = await waitFor(async () => { const x = await st(); return x.call ? x : null; }, { timeout: 15000 });
		const lp = s?.asked.find((a) => a.loop);
		check('Safari: Call reads BlackHole with getUserMedia, no echo cancellation, no display share', Boolean(lp) && lp.audio.echoCancellation === false && lp.audio.noiseSuppression === false && !s.asked.some((a) => a.display) && !s.scr.length, JSON.stringify(s));
		const heard = await waitFor(() => pg.evaluate(() => [...document.querySelectorAll('.ln:not(.screen)')].map((l) => l.textContent).find((t) => /launch|budget|everyone/i.test(t)) || null), { timeout: 40000 });
		check('Safari: the loopback sound is transcribed', Boolean(heard), heard || '');
		await pg.click('#tab'); await waitFor(async () => !(await st()).call, { timeout: 5000 });
		await pg.click('#scr');
		const s2 = await waitFor(async () => { const x = await st(); return x.call && x.scr.length ? x : null; }, { timeout: 15000 });
		check('Safari: a Screen share with BlackHole visible starts the call audio from it', Boolean(s2) && s2.scr.join() === 'screen:Screen 1' && s2.asked.filter((a) => a.loop).length === 2 && s2.asked.find((a) => a.display)?.audio === false, JSON.stringify(await st()));
		await c.close();
	}
	{
		const { pg, c, st } = await panel({ safari: true, loop: false, sound: false });
		await pg.click('#tab');
		const s = await waitFor(async () => { const x = await st(); return x.errs.length ? x : null; }, { timeout: 8000 });
		check('Safari without a loopback device: Call says Chrome or BlackHole', Boolean(s) && /Chrome/.test(s.errs[0]) && /BlackHole/.test(s.errs[0]) && !s.call, JSON.stringify(await st()));
		await pg.click('#scr'); await waitFor(async () => (await st()).scr.length === 1, { timeout: 5000 }); await sleep(400);
		check('Safari without a loopback device: Screen is a plain screen', !(await st()).call);
		await c.close();
	}
	check('no page errors', !errs.length, errs.join(' | '));
} finally {
	await browser.close().catch(() => {});
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D]);
	await fs.rm(F, { recursive: true, force: true });
}
summary();
