// Usage: node app/test/e2e-voice-headset.mjs <throwaway base> <its scratch dir>
// The AirPods press in conversation mode (public/voice/headset.js + voice.js headsetPress(), Ben 2026-12-08). A press is a media
// play/pause, which the browser hands to the page holding the media session; the test captures the handlers the page sets and calls
// them as the browser would. Checks: nothing is held before conversation mode starts; once on, a silent <audio> plays and play, pause
// and togglemicrophone are taken with playbackState 'playing'; a press mutes (status "Muted by AirPods", the microphone let go,
// playbackState still 'playing' so the next press is a pause again), the next unmutes; a press arriving as two actions toggles once;
// turning the setting off from another tab (storage event) lets everything go and on again takes it back; ending conversation mode
// lets go (handlers null, playbackState 'none', element paused) so music keeps its play/pause. No Claude turn, no voice-svc.
import { chromium } from 'playwright';
import { SHELL_EXE as exe } from './lib/chrome-path.mjs'; // CHROME_EXE, else Playwright's builds, else ~/.local/opt/google-chrome
const [base, scratch] = process.argv.slice(2);
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const api = (m, path, body) => fetch(base + path, { method: m, headers: { 'content-type': 'application/json', origin: base }, body: body && JSON.stringify(body) }).then((r) => r.json());
const { id } = await api('POST', '/api/sessions', { cwd: scratch });
await api('PATCH', `/api/sessions/${id}`, { convo: true });

const b = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
try {
	const ctx = await b.newContext({ permissions: ['microphone'], viewport: { width: 390, height: 56 } });
	await ctx.addInitScript(() => {
		window.__ms = {}; window.__tracks = [];
		const ms = navigator.mediaSession, set = ms.setActionHandler.bind(ms);
		ms.setActionHandler = (a, fn) => { set(a, fn); window.__ms[a] = fn; }; // throws for an action the browser does not know, as before
		const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
		navigator.mediaDevices.getUserMedia = async (c) => { const s = await real(c); window.__tracks.push(...s.getAudioTracks()); return s; };
	});
	const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
	await p.goto(`${base}/voice/?embed=1&session=${id}`); await p.waitForFunction(() => window.vad && window.VoiceHeadset && document.getElementById('talk'));
	const look = () => p.evaluate(() => ({ held: window.VoiceHeadset.held(), playing: window.VoiceHeadset.playing(), state: navigator.mediaSession.playbackState,
		play: typeof window.__ms.play, pause: typeof window.__ms.pause, mic: typeof window.__ms.togglemicrophone, title: navigator.mediaSession.metadata?.title || '',
		muted: document.body.hasAttribute('data-muted'), text: document.getElementById('status').textContent, live: window.__tracks.filter((t) => t.readyState === 'live').length }));
	const press = (a) => p.evaluate((a) => window.__ms[a]?.({ action: a }), a);
	const waitFor = (fn, t = 20000) => p.waitForFunction(fn, null, { timeout: t }).then(() => true, () => false);

	let s = await look();
	ok(!s.held && s.play !== 'function' && s.state === 'none', `nothing held before conversation mode (${s.play}, ${s.state})`);

	await p.click('#talk');
	ok(await waitFor(() => document.body.dataset.state === 'listening'), 'conversation mode starts');
	await p.waitForTimeout(300); s = await look();
	ok(s.held && s.playing, `the silent element plays (held ${s.held}, playing ${s.playing})`);
	ok(s.play === 'function' && s.pause === 'function', 'play and pause are taken');
	ok(s.mic === 'function', `togglemicrophone is taken too (${s.mic})`);
	ok(s.state === 'playing' && s.title === 'Conversation mode', `playbackState playing, titled (${s.state}, "${s.title}")`);

	await press('pause'); s = await look();
	ok(s.muted && s.text.startsWith('Muted by AirPods'), `a press mutes ("${s.text}")`);
	await p.waitForTimeout(900); s = await look();
	ok(s.live === 0, `the microphone is let go (${s.live} live)`);
	ok(s.state === 'playing' && s.playing, `still "playing", so the next press is a pause again (${s.state})`);
	ok(s.muted && s.text.startsWith('Muted by AirPods'), `the press is still said a moment later ("${s.text}")`);
	await p.waitForTimeout(2200); s = await look();
	ok(s.muted && s.text.startsWith('Muted · tap to unmute'), `then the usual muted words ("${s.text}")`);

	await press('play'); s = await look();
	ok(!s.muted && s.text.startsWith('Listening · AirPods press mutes'), `the next press unmutes ("${s.text}")`);
	await p.waitForTimeout(1200); s = await look();
	ok(s.live >= 1, `the microphone is open again (${s.live} live)`);
	await p.click('#talk'); s = await look(); // a tap right after a press: its own words at once, not the press's
	ok(s.muted && s.text.startsWith('Muted · tap to unmute'), `a tap just after a press says the new state ("${s.text}")`);
	await p.click('#talk'); await p.waitForTimeout(1200); s = await look();
	ok(!s.muted && s.text.startsWith('Listening · tap to mute') && s.live >= 1, `and the next tap unmutes ("${s.text}")`);

	await p.waitForTimeout(500);
	await press('pause'); await press('togglemicrophone'); s = await look();
	ok(s.muted, 'a press arriving as two actions toggles once (muted, not back on)');
	await p.waitForTimeout(500); await press('pause'); s = await look();
	ok(!s.muted, 'and the next press after the debounce unmutes');

	// the setting, from build's Settings in the chat page (another document on the same origin: a storage event)
	const other = await ctx.newPage(); await other.goto(`${base}/voice/manifest.webmanifest`);
	await other.evaluate(() => { localStorage.voiceHeadset = '0'; });
	ok(await waitFor(() => !window.VoiceHeadset.held()), 'turned off in Settings: let go at once');
	s = await look(); ok(s.state === 'none' && !s.playing && s.play !== 'function', `handlers cleared, element paused (${s.state}, ${s.play})`);
	await other.evaluate(() => { localStorage.voiceHeadset = '1'; });
	ok(await waitFor(() => window.VoiceHeadset.held() && window.VoiceHeadset.playing()), 'turned on again: held again');

	await p.evaluate(() => window.voiceEnd()); await p.waitForTimeout(300); s = await look();
	ok(!s.held && !s.playing && s.state === 'none' && s.play !== 'function' && s.pause !== 'function', `conversation mode off: everything let go (${s.state})`);
	ok(!errs.length, `no page errors (${errs.join('; ')})`);
} finally { await b.close(); }
