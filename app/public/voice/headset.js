// The AirPods press in conversation mode (Ben, 2026-12-08: "clicking once on the AirPods mutes and unmutes the mic").
// A single press on the AirPods stem (or a headset button, a keyboard's play/pause key) is a media play/pause, and the browser hands it
// to the page holding the media session. Browsers only give that to a page playing a media element (Web Audio, which conversation mode
// speaks through, does not count), so while conversation mode is on this keeps a looping silent <audio> playing and takes the play,
// pause and togglemicrophone actions; voice.js turns each into a mute or unmute. When conversation mode ends everything is let go
// (element paused, handlers cleared, playbackState 'none'), so music and podcast apps get their play/pause back.
// Per browser: localStorage.voiceHeadset '0' turns it off (Settings → Voice & meetings → AirPods press). Loaded by /voice/ before
// voice.js; nothing runs at load except defining window.VoiceHeadset.
(() => {
	'use strict';
	const enabled = () => { try { return localStorage.voiceHeadset !== '0'; } catch { return true; } };
	const ACTIONS = ['play', 'pause', 'togglemicrophone'];
	const DEBOUNCE_MS = 400; // one press arriving as two actions (pause + togglemicrophone) is one toggle
	let el = null, url = '', onPress = null, held = false, lastAt = 0;
	/* 10 s of a 20 Hz hum at -64 dBFS as a 16-bit 8 kHz WAV (160 KB, made once): far below hearing (and below what earbuds play), but
	   not digital silence, which Firefox takes as inaudible and does not offer to media keys; Chrome only treats media of 5 s or more as
	   something to control. 200 whole cycles, so the loop has no seam. */
	function silence() {
		const n = 80000, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
		const s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
		s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
		v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
		for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(20 * Math.sin((2 * Math.PI * 20 * i) / 8000)), true); // 20/32768 = -64 dBFS
		return new Blob([b], { type: 'audio/wav' });
	}
	function handlers(fn) { const ms = navigator.mediaSession; for (const a of ACTIONS) try { ms.setActionHandler(a, fn); } catch {} } // an action a browser does not know throws
	function pressed(d) {
		const now = performance.now(); if (now - lastAt < DEBOUNCE_MS) return; lastAt = now;
		try { navigator.mediaSession.playbackState = 'playing'; } catch {} // stays "playing", so the next press is a pause again, not a play
		onPress?.(d?.action || '');
	}
	// on: conversation mode is on (and this browser has not turned the press off). Called again at every start, mute and recovery:
	// it restarts the element if the browser paused it (an audio interruption) and is a no-op otherwise.
	function hold(on, press) {
		const ms = navigator.mediaSession; if (!ms) return false;
		if (on && enabled()) {
			onPress = press;
			if (!el) {
				el = document.createElement('audio'); el.loop = true; el.preload = 'auto'; el.setAttribute('playsinline', ''); el.setAttribute('aria-hidden', 'true');
				url ||= URL.createObjectURL(silence()); el.src = url;
				// paused from outside (an audio interruption, another app): play on while held, once a second at most
				el.addEventListener('pause', () => { if (held) setTimeout(() => { if (held && el.paused) el.play().catch(() => {}); }, 1000); });
				// a start without a user activation (the chat page's ⌃J) may be refused: the first touch or key in the bar plays it
				for (const ev of ['pointerup', 'click', 'keydown']) addEventListener(ev, () => { if (held && el.paused) el.play().catch(() => {}); }, true);
			}
			if (el.paused) el.play().catch(() => {}); // refused without a user activation: the next hold() (a tap's mute) tries again
			if (!held) { handlers(pressed); try { ms.metadata = new MediaMetadata({ title: 'Conversation mode', artist: 'build · press to mute' }); } catch {} }
			try { ms.playbackState = 'playing'; } catch {}
			held = true;
		} else if (held) {
			try { ms.setMicrophoneActive?.(false); } catch {}
			held = false; onPress = null; try { el?.pause(); } catch {}
			handlers(null);
			try { ms.metadata = null; ms.playbackState = 'none'; } catch {}
		}
		return held;
	}
	// Chrome shows the microphone state on its own controls (togglemicrophone) when told
	const mic = (active) => { if (held) try { navigator.mediaSession.setMicrophoneActive?.(active); } catch {} };
	window.VoiceHeadset = { hold, mic, enabled, held: () => held, playing: () => Boolean(el && !el.paused) };
})();
