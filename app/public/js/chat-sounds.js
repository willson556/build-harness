// Activity sounds outside conversation mode (Ben, 2026-12-08: "we should be able to toggle on sounds for chat even out of conversation
// mode in global settings"; he picked "open chat only"). The same engine and set as conversation mode (public/voice/cues.js:
// thinking, reading, tool, question, background, finished, error; short turns play only start and end), driven by the chat on screen:
//   status (js/session.js setStatus → buildTaps.status): running → start cue then the open tool's state, requires_action or a waiting
//     question card → question, running → idle → finished (error when the turn's result was an error), idle with background tasks →
//     background, otherwise quiet; switching chats cuts everything (a chat you leave never plays its end on the next one)
//   live events (js/transcript.js render → buildTaps.live, not while catching up): tool_use / tool_result of the main agent (subagents'
//     inner steps are left out) keep the open calls, as the living mark colours them
// Conversation mode on this chat (its own bar, or the iPhone app's engine) plays its own sounds, so this stays quiet then.
// Switch: App Settings → Conversation sounds → "Also outside conversation mode" (localStorage chatSounds = '1', per device); volume and
// the master switch are the conversation ones (voiceCueVol, voiceThink). Loaded only when that switch is on (js/convo.js at start, or
// js/cue-settings.js when it is turned on); browsers start audio only after a touch, so the first tap anywhere unlocks it.
const READ_TOOL = /^(Read|NotebookRead|Grep|Glob|LS|ToolSearch)$/, ASK_TOOL = /^(AskUserQuestion|ExitPlanMode)$/, AGENT_TOOL = /^(Agent|Task|Workflow|SendMessage)$/;
const isNative = () => Boolean(window.webkit?.messageHandlers?.build); // the iPhone app's page: its master switch and volume are the app's (NV.sounds, NV.cueVolume)
let NVr = null; // the NV object handed in (js/convo.js)
export const chatSoundsWanted = () => { try { return localStorage.chatSounds === '1' && (isNative() && NVr ? NVr.sounds !== false && NVr.cueVolume !== 0 : localStorage.voiceThink !== '0'); } catch { return false; } };
// the engine reads its volume from localStorage.voiceCueVol: in the app, mirror the app's own setting there (this page's storage only)
const syncNative = () => { if (isNative() && NVr && typeof NVr.cueVolume === 'number') try { localStorage.voiceCueVol = String(NVr.cueVolume); } catch {} };
let started = null;
export function initChatSounds({ NV, status } = {}) {
	if (NV) NVr = NV;
	if (started) { if (status) started.status(status); return started; }
	let audio = null, engine = null, cur = '', prev = '', ours = false, tools = new Map(), errored = false, last = null, loading = null; // ours: this module sounded the current turn (only then an end cue)
	const loadCues = () => (window.ActivityCues ? Promise.resolve() : loading ||= new Promise((ok, no) => {
		const s = document.createElement('script'); s.src = '/voice/cues.js?v=3'; s.onload = ok; s.onerror = () => { loading = null; no(new Error('cues.js did not load')); }; document.head.append(s);
	}));
	const unlock = () => {
		if (!chatSoundsWanted()) return;
		syncNative();
		try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); if (audio.state !== 'running') audio.resume().catch(() => {}); } catch { return; }
		if (!engine) loadCues().then(() => { engine ||= window.ActivityCues.create({ getCtx: () => audio, enabled: () => chatSoundsWanted() && !convoHere() }); if (last) apply(last); }, () => {});
	};
	document.addEventListener('pointerdown', unlock, { capture: true, passive: true }); // a real activation (iOS); cheap when off or already running
	const convoHere = () => Boolean(last?.convo) || Boolean(NV && NV.phase && NV.phase !== 'off' && NV.id === last?.id);
	const kind = () => {
		const names = [...tools.values()], n = names[names.length - 1];
		if (names.some((x) => ASK_TOOL.test(x))) return 'question';
		return !n ? 'thinking' : AGENT_TOOL.test(n) ? 'background' : READ_TOOL.test(n) ? 'reading' : 'tool';
	};
	function apply(st) {
		if (!engine) return;
		syncNative();
		if (!chatSoundsWanted() || convoHere()) { engine.bargeIn(); ours = false; prev = st.state; return; } // not ours: no start mid-turn later, no end cue for a turn we did not sound
		const asking = st.state === 'requires_action' || Math.max(0, (st.asks || 0) - (st.secrets || 0)) > 0;
		if (st.state === 'running' && !asking) {
			if (prev !== 'running' && prev !== 'requires_action') { errored = false; engine.restAxes(); engine.turnStart(); }
			ours = true; engine.set(kind());
		} else if (asking) { ours = true; engine.set('question'); }
		else if ((prev === 'running' || prev === 'requires_action') && ours) { tools.clear(); ours = false; engine.finish(errored ? 'error' : 'finished'); }
		else if (st.bgTasks?.length) engine.set('background');
		else engine.hush();
		prev = st.state;
	}
	const api = {
		status(st) {
			if (!st?.id) return;
			if (st.id !== cur) { cur = st.id; tools.clear(); errored = false; ours = false; engine?.bargeIn(); prev = st.state; last = st; if (st.state === 'running' || st.state === 'requires_action') apply(st); return; } // a chat switched to mid-turn sounds from now on, with no start or end of the one left
			last = st; apply(st);
		},
		live(ev) {
			if (!last) return;
			if (ev.t === 'sub_think') { if (engine && last.state === 'running' && chatSoundsWanted() && !convoHere()) engine.thinkStream({ sub: 1, subCount: ev.parents || 1, chars: ev.chars || 0 }); return; } // a subagent thinking: its pace only (no text comes)
			if (ev.parent) return;
			if (ev.t === 'assistant') { let any = false; for (const b of ev.blocks || []) if (b.type === 'tool_use' && b.id) { tools.set(b.id, b.name || ''); any = true; } if (!any) return; }
			else if (ev.t === 'tool_result') { if (!tools.delete(ev.id)) return; }
			else if (ev.t === 'result') { errored = Boolean(ev.isError); return; }
			else if (ev.t === 'thinking_tokens' || (ev.t === 'delta' && ev.kind === 'thinking')) { if (engine && last.state === 'running' && chatSoundsWanted() && !convoHere()) engine.thinkStream(ev.t === 'thinking_tokens' ? { tokens: ev.tokens || 0 } : { text: ev.text || '' }); return; } // the thinking stream: pace (estimate) and words (text) for the sparkles, sentence accents
			else return;
			if (engine && last.state === 'running' && chatSoundsWanted() && !convoHere()) engine.set(kind());
		},
		unlock,
		stop() { engine?.bargeIn(); },
	};
	window.buildTaps = { status: api.status, live: api.live, debug: () => ({ state: engine?.state() ?? null, chat: cur, audio: audio?.state || null, grains: engine?.streamDebug?.().grains ?? 0, subs: engine?.streamDebug?.().subs ?? 0 }) }; // debug: tests' read-only view
	started = api;
	if (status) api.status(status);
	unlock(); // inside a click (turned on in Settings) this starts the audio at once; at page start it waits for the first tap
	return api;
}
