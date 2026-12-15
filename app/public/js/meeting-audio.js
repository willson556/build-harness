/* Kept meeting audio on the pages (Ben, 2026-12-01: "add keeping audio"; server: lib/meeting-audio.mjs, notes in docs/features/meeting.md).
   - keepAudioPref(): the App Settings block "Keep meeting audio".
   - meetingAudio(ctx): the Meetings page's part: a play button on the lines that have a clip (a long press or right click opens
     "Play from here"), one player for the whole page, the audio bar (Re-transcribe with progress, Delete audio).
   Nothing happens at load; the player element is made on the first play. */
import { h, api, toast, fail } from '/js/core.js';

export function keepAudioPref({ prefs, radioList, TAB, again }) {
	const on = prefs.keepAudio !== false;
	return [h('h3', null, 'Keep meeting audio'), radioList('Keep meeting audio', [
		{ value: 'keep', name: 'Keep it (default)', desc: 'Each spoken line is saved as a small audio clip, so you can play it back and re-transcribe it later.', on },
		{ value: 'drop', name: 'Do not keep it', desc: 'Only the words are kept, as before.', on: !on }],
		(it) => api('PUT', '/api/prefs', { keepAudio: it.value === 'keep', tab: TAB }).then(() => { toast(it.value === 'keep' ? 'Meeting audio is kept.' : 'Meeting audio is not kept.'); again(); }, fail)),
	h('div', { class: 'sub' }, 'Kept on this machine and in its state backups: about 8 MB per hour of speech. Each meeting panel can override this with its Audio switch. Recording people may need their consent (in California, for example, all parties must agree). Applies to new lines, on all your browsers.'),
	...convoAudioPref({ prefs, radioList, TAB, again })];
}
// Conversation audio (Ben, 2026-12-08: "all my speech audio is retained", then "make audio retention switchable"; build's lib/voice-audio.mjs):
// every utterance conversation mode hears is kept with the log of what build made of it. The disk use is fetched when Settings opens.
function convoAudioPref({ prefs, radioList, TAB, again }) {
	const on = prefs.keepVoiceAudio !== false, use = h('div', { class: 'sub' }, 'Kept on this machine and in its state backups, about 15 MB per hour of speech. Costs the phone nothing extra: the server keeps the copy it already gets for speech-to-text.');
	api('GET', '/api/voice/state').then((j) => { const k = j?.kept; if (k) use.textContent += ` So far: ${k.files} recording${k.files === 1 ? '' : 's'}, ${k.bytes >= 1e6 ? (k.bytes / 1e6).toFixed(1) + ' MB' : Math.round(k.bytes / 1e3) + ' kB'} (build's state folder, voice/audio).`; }, () => {});
	return [h('h3', null, 'Keep conversation audio'), radioList('Keep conversation audio', [
		{ value: 'keep', name: 'Keep it (default)', desc: 'Each thing you say in conversation mode is saved as a small clip beside the log of what build did with it (message, command, echo), so mishearings can be replayed and fixed.', on },
		{ value: 'drop', name: 'Do not keep it', desc: 'Only the words go on, as before. Clips already kept stay until deleted.', on: !on }],
		(it) => api('PUT', '/api/prefs', { keepVoiceAudio: it.value === 'keep', tab: TAB }).then(() => { toast(it.value === 'keep' ? 'Conversation audio is kept.' : 'Conversation audio is not kept.'); again(); }, fail)),
	use];
}

export function meetingAudio({ openSheet, closeSheet, keyList }) {
	let el = null, cur = null; // cur: {mid, ns: [n…], i}
	const q = (n) => document.querySelector(`#mt-body .ln[data-n="${n}"]`);
	let scrolled = null; // the row last scrolled to: a repaint (re-transcribe progress) must not drag the page back to it
	const mark = () => {
		for (const x of document.querySelectorAll('#mt-body .ln.playing')) { x.classList.remove('playing'); x.querySelector('.mtg-play')?.setAttribute('aria-label', 'Play this line'); const b = x.querySelector('.mtg-play'); if (b) b.textContent = '▶'; }
		const row = cur && q(cur.ns[cur.i]); if (!row) return;
		row.classList.add('playing'); const b = row.querySelector('.mtg-play'); if (b) { b.textContent = '■'; b.setAttribute('aria-label', 'Stop'); }
		if (scrolled !== cur.ns[cur.i]) { scrolled = cur.ns[cur.i]; row.scrollIntoView({ block: 'nearest' }); }
	};
	function stop() { scrolled = null; if (el) { el.pause(); el.removeAttribute('src'); el.load?.(); } cur = null; mark(); }
	function step() {
		if (!cur || cur.i >= cur.ns.length) return stop();
		el.src = `/api/meetings/${cur.mid}/audio/${cur.ns[cur.i]}`; mark();
		el.play().catch(() => { if (cur) { cur.i++; step(); } }); // an unreadable clip: next one
	}
	function play(mid, ns) {
		if (!el) { el = new Audio(); el.preload = 'auto'; el.addEventListener('ended', () => { if (cur) { cur.i++; step(); } }); el.addEventListener('error', () => { if (cur) { cur.i++; step(); } }); }
		cur = { mid, ns, i: 0 }; step();
	}
	const clipsOf = (d) => (d.transcript || []).filter((l) => l.audio).map((l) => l.n);
	const playFrom = (d, l) => { const ns = clipsOf(d), i = ns.indexOf(l.n); if (i >= 0) play(d.mid, ns.slice(i)); };
	// the ▶ in front of a line: tap plays that line (tap again stops); long press or right click: Play from here
	function lineButton(d, l) {
		const b = h('button', { type: 'button', class: 'mtg-play', 'aria-label': 'Play this line', title: 'Play this line (long press: play from here)' }, '▶');
		const from = () => playFrom(d, l);
		let t = 0, held = false;
		b.addEventListener('click', (e) => { e.stopPropagation(); if (held) { held = false; return; } if (cur && cur.ns[cur.i] === l.n) stop(); else play(d.mid, [l.n]); });
		b.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(); });
		b.addEventListener('touchstart', () => { held = false; clearTimeout(t); t = setTimeout(() => { held = true; menu(); }, 500); }, { passive: true });
		for (const ev of ['touchend', 'touchmove', 'touchcancel']) b.addEventListener(ev, () => clearTimeout(t), { passive: true });
		function menu() { keyList({ title: 'Play', items: [{ name: 'Play from here', desc: 'This line and the ones after it, in order', run: from }, { name: 'Play this line', run: () => play(d.mid, [l.n]) }], onPick: (it) => { closeSheet(); it.run(); }, cls: 'rowmenu' }); }
		return b;
	}
	// progress polling lives outside the repaint: a quiet reload that finds nothing new repaints nothing, so a timer armed by the bar alone would stop.
	// One timer at a time; it re-arms itself while the shown meeting is re-transcribing, and ends when it is not, when the page is hidden
	// (coming back reloads, which repaints the bar and starts it again) or when the meeting view is gone (`current()` -> null).
	let pollT = 0;
	function poll(reload, current) {
		clearTimeout(pollT);
		pollT = setTimeout(async () => {
			pollT = 0;
			if (document.hidden || current()?.retranscribe?.state !== 'running') return;
			try { await reload({ quiet: true }); } catch {}
			if (current()?.retranscribe?.state === 'running') poll(reload, current);
		}, 1500);
	}
	function bar(d, { reload, current }) {
		const n = d.audioLines || 0, rt = d.retranscribe, running = rt?.state === 'running';
		if (running && !pollT) poll(reload, current);
		if (!n && !rt) return h('div', { class: 'mtg-audio sub', hidden: true });
		const call = (fn, ok) => async () => { try { await fn(); if (ok) toast(ok); } catch (e) { fail(e); } reload(); };
		const parts = [h('span', { class: 'mtg-aud-n' }, n ? `Audio kept for ${n} line${n === 1 ? '' : 's'}` : 'No audio kept')];
		if (n && !running) {
			parts.push(h('button', { class: 'bd-btn', type: 'button', id: 'mtg-playall', onclick: () => (cur ? stop() : play(d.mid, clipsOf(d))) }, '▶ Play all'));
			parts.push(h('button', { class: 'bd-btn', type: 'button', id: 'mtg-retr', disabled: d.live, title: d.live ? 'End the meeting first' : 'Run every kept clip through speech recognition again', onclick: call(() => api('POST', `/api/meetings/${d.mid}/retranscribe`, {})) }, 'Re-transcribe'));
			parts.push(h('button', { class: 'bd-btn', type: 'button', id: 'mtg-delaud', onclick: () => deleteSheet(d, reload) }, 'Delete audio'));
		}
		if (running) parts.push(h('span', { class: 'mtg-aud-prog', role: 'status' }, `Re-transcribing ${rt.done}/${rt.total}`), h('button', { class: 'bd-btn', type: 'button', id: 'mtg-retr-cancel', onclick: call(() => api('POST', `/api/meetings/${d.mid}/retranscribe`, { cancel: true })) }, 'Stop'));
		else if (rt?.state === 'done' || rt?.state === 'cancelled') {
			parts.push(h('span', { class: 'mtg-aud-prog', role: 'status' }, `${rt.state === 'done' ? 'Re-transcribed' : 'Stopped after'} ${rt.done} line${rt.done === 1 ? '' : 's'}: ${rt.changed} changed${rt.failed ? `, ${rt.failed} failed` : ''}.`));
			if (rt.changed) parts.push(h('button', { class: 'bd-btn pri', type: 'button', id: 'mtg-retr-minutes', onclick: call(() => api('POST', `/api/meetings/${d.mid}/minutes`, {}), 'Minutes written.') }, 'Write minutes'));
		} else if (rt?.state === 'failed') parts.push(h('span', { class: 'mtg-aud-prog err', role: 'alert' }, `Re-transcribing stopped: ${rt.error || 'it failed'}`));
		return h('div', { class: 'mtg-audio' }, ...parts);
	}
	function deleteSheet(d, reload) {
		openSheet(h('div', { class: 'setsheet' }, h('h2', null, 'Delete this meeting’s audio?'),
			h('div', { class: 'sub' }, 'The recordings of its lines are removed from this machine for good. The transcript and minutes stay. You can no longer play it back or re-transcribe it.'),
			h('div', { class: 'namerow' }, h('button', { class: 'btn sm', type: 'button', id: 'mtg-delaud-yes', onclick: async () => { closeSheet(); stop(); try { const r = await api('DELETE', `/api/meetings/${d.mid}/audio`); toast(`Deleted ${r.deleted} clip${r.deleted === 1 ? '' : 's'}.`); } catch (e) { fail(e); } reload(); } }, 'Delete audio'), h('button', { class: 'btn sm', type: 'button', onclick: closeSheet }, 'Keep'))));
	}
	return { lineButton, playFrom, bar, stop, sync: mark, playing: () => cur?.mid || null };
}

// The App Settings block "Meeting insights" (Ben, 2026-12-02; server: lib/meeting-insights.mjs). Lives here beside keepAudioPref so the page loads no extra module.
export function insightsPref({ prefs, radioList, TAB, again }) {
	const on = prefs.meetingInsights !== false;
	return [h('h3', null, 'Meeting insights'), radioList('Meeting insights', [{ value: 'on', name: 'On (default)', on }, { value: 'off', name: 'Off', on: !on }],
		(it) => api('PUT', '/api/prefs', { meetingInsights: it.value === 'on', tab: TAB }).then(() => { toast(`Meeting insights ${it.value}.`); again(); }, fail)),
	h('div', { class: 'sub' }, 'During a meeting the watcher looks things up in the project’s notes, past meetings and files, and on the web for public facts. Answers wait behind the Ideas button and never pop up. Roughly 2 cents per lookup, at most 15 an hour. Off: the watcher still knows the project’s background.')];
}
