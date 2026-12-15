// App Settings → Voice & meetings → "Conversation sounds" (Ben, 2026-12-08, from another chat: "a volume control for the activity sounds
// in conversation mode settings, with a mute, default quiet, saved per device, and a live preview when he drags it"; then "around 50
// percent, and keep the slider so he can go lower or higher"). The activity sounds themselves are public/voice/cues.js (conversation
// mode's thinking, reading, tool, question, background, finished and error sounds); this is only their level and switch.
// Per device: in a browser localStorage voiceCueVol (0-100, default 50) and voiceThink ('0' = off), which the embedded conversation bar
// (/voice/, same origin) reads at every sound, so a change applies at once, mid-conversation too; in the iPhone app the app's own
// Prefs, over the bridge ({t: 'prefs', cueVolume | sounds, preview}), and the app's state push (NV.cueVolume, NV.sounds) shows them.
// Live preview while dragging: at most one every 350 ms (the last position always plays), each fading the one before; in a browser on
// a small AudioContext of its own made at the first touch (cues.js loaded on first use), in the app by the app itself.
// Nothing runs at load: cueSoundsPref() builds the block when the sheet opens.
const PREVIEW_MS = 350, DEFAULT_VOL = 50;
let audio = null, loading = null; // the browser preview's AudioContext, and cues.js on its way
const loadCues = () => (window.ActivityCues ? Promise.resolve() : loading ||= new Promise((ok, no) => {
	const s = document.createElement('script'); s.src = '/voice/cues.js?v=3'; s.onload = ok; s.onerror = () => { loading = null; no(new Error('cues.js did not load')); }; document.head.append(s);
}));
// made and resumed on the slider's pointerdown (a real activation on iOS; a touchmove's input event is not) and again here
const unlock = () => { try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume().catch(() => {}); } catch {} };
const lsPut = (k, v) => { try { localStorage[k] = v; } catch {} }; // old private-mode Safari throws
function browserPreview(volume) {
	unlock(); if (!audio) return;
	loadCues().then(() => window.ActivityCues.preview?.(audio, { volume, perc: Number(localStorage.voiceCuePerc ?? 50) })).catch(() => {});
}
const lsNum = (k, d) => { const v = Number(localStorage[k]); return localStorage[k] != null && localStorage[k] !== '' && Number.isFinite(v) ? v : d; };

export function cueSoundsPref({ h, NATIVE, NV, nativePost, S }) {
	const appKnows = !NATIVE || typeof NV.cueVolume === 'number'; // an older iPhone app does not take it from here
	const vol = () => (NATIVE ? NV.cueVolume : Math.max(0, Math.min(100, lsNum('voiceCueVol', DEFAULT_VOL))));
	const on = () => (NATIVE ? NV.sounds !== false : localStorage.voiceThink !== '0');
	const out = h('output', { class: 'cue-vol-val range-val', 'aria-hidden': 'true' });
	const range = h('input', { type: 'range', min: '0', max: '100', step: '5', class: 'cue-vol range-in', 'aria-label': 'Conversation sounds volume' });
	const box = h('input', { type: 'checkbox', class: 'cue-on' });
	// the same sounds for the open chat outside conversation mode (Ben, 2026-12-08: "toggle on sounds for chat even out of conversation
	// mode in global settings"; picked "open chat only"): js/chat-sounds.js, this browser's own (localStorage chatSounds, also in the app's page)
	const chatBox = h('input', { type: 'checkbox', class: 'cue-chat' });
	chatBox.addEventListener('change', () => {
		lsPut('chatSounds', chatBox.checked ? '1' : '0');
		if (chatBox.checked) import('/js/chat-sounds.js').then((m) => m.initChatSounds({ NV, status: S?.status }).unlock(), () => {}); // inside the click: audio may start
		else window.buildTaps?.status && import('/js/chat-sounds.js').then((m) => m.initChatSounds().stop(), () => {});
	});
	const paint = () => { chatBox.checked = (() => { try { return localStorage.chatSounds === '1'; } catch { return false; } })(); chatBox.disabled = !on(); range.value = String(vol()); out.textContent = `${vol()} %`; box.checked = on(); range.disabled = !on(); range.setAttribute('aria-valuetext', `${vol()} percent`); };
	let last = 0, trail = 0;
	const preview = () => {
		clearTimeout(trail); const wait = last + PREVIEW_MS - performance.now();
		if (wait > 0) { trail = setTimeout(preview, wait); return; } // the last position always plays
		last = performance.now();
		if (!on() || !range.isConnected) return; // the sheet closed meanwhile
		const v = Number(range.value); // the dragged value (a state push from the app may have rewritten NV.cueVolume meanwhile)
		if (NATIVE) nativePost({ t: 'prefs', cueVolume: v, preview: true }); else browserPreview(v);
	};
	range.addEventListener('input', () => {
		const v = Number(range.value);
		if (NATIVE) { NV.cueVolume = v; nativePost({ t: 'prefs', cueVolume: v }); } else lsPut('voiceCueVol', String(v));
		out.textContent = `${v} %`; range.setAttribute('aria-valuetext', `${v} percent`); preview();
	});
	if (!NATIVE) { range.addEventListener('pointerdown', unlock); box.addEventListener('pointerdown', unlock); }
	box.addEventListener('change', () => {
		if (NATIVE) { NV.sounds = box.checked; nativePost({ t: 'prefs', sounds: box.checked }); } else lsPut('voiceThink', box.checked ? '1' : '0');
		paint(); if (box.checked) { last = 0; preview(); }
	});
	paint();
	const app = window.buildNative?.platform === 'android' ? 'Android app' : 'iPhone app', where = NATIVE ? `this ${app}` : 'this browser';
	return [h('h3', null, `Conversation sounds (${where})`),
		!appKnows ? h('div', { class: 'sub' }, `This version of the ${app} cannot take it from here yet: use App settings below, or install the latest app.`)
			: [h('label', { class: 'row gap-2 ai-c mt-2 mb-2' }, box, h('span', null, 'Play sounds while Claude works')),
				h('div', { class: 'row cue-vol-row gap-3 ai-c mt-2 mb-2' }, h('span', null, 'Volume'), range, out),
				h('label', { class: 'row gap-2 ai-c mt-2 mb-2' }, chatBox, h('span', null, 'Also outside conversation mode (the open chat)')),
				h('div', { class: 'sub' }, `The soft sounds conversation mode plays while Claude thinks, reads, runs a tool or waits on you, and the chord before it answers. Drag to hear the level. Applies at once, also mid-conversation; each device has its own. Outside conversation mode they follow the chat on screen, at the same volume.`)]];
}
