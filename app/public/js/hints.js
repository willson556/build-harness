// Gesture hints (Ben, 2026-12-02, design review P4-2: "gestures are undiscoverable on the phone"; he said yes to hints). One small pill
// per gesture that has no button, shown ONCE per browser (localStorage `hints-seen`), phone only (touch screen under 900 px):
//   files   swipe left in a chat -> the Files pane           shown the first time a chat with files is open
//   brody   pull the chat list down -> search                shown the first time the sidebar opens
//   rewind  hold a message -> the rewind sheet               shown after his 3rd sent message
//   stash   hold the send arrow -> stash the draft           shown after his 6th, while there is text in the box
// Never more than one at a time, never while a reply is running (chat hints), a sheet or the keyboard is up, or a toast shows. Tap the pill
// or do the gesture and it goes; it also fades by itself after 7 s (and still counts as seen). The Settings button "Show gesture hints
// again" clears the memory (resetHints). Nothing runs at load beyond initHints's observers; the check timer runs only while a hint is
// still unseen and the page is visible.
import { h, $, lsGet, lsSet } from '/js/core.js';
const KEY = 'hints-seen', COUNT = 'hints-sends', SHOW_MS = 7000, CHECK_MS = 3000, DELAY_MS = 1200;
const TEXT = { files: 'Swipe left for this chat’s files', brody: 'Pull the list down to search', rewind: 'Hold a message to rewind', stash: 'Hold ↑ to stash this message' };
const ORDER = ['brody', 'files', 'rewind', 'stash'];
export function initHints({ S, $app, wide, POPOUT, chatShown, hasFiles }) {
	const touch = matchMedia('(pointer: coarse)');
	const on = () => !POPOUT && touch.matches && !wide.matches;
	const seenSet = () => { try { return new Set(JSON.parse(lsGet(KEY) || '[]')); } catch { return new Set(); } };
	const mark = (name) => { const s = seenSet(); s.add(name); lsSet(KEY, JSON.stringify([...s])); };
	let cur = null, pill = null, hideT = 0, timer = 0, pending = 0;
	const sends = () => Number(lsGet(COUNT)) || 0;
	const root = document.documentElement;
	// is this hint's moment now? (the quiet checks apply to all of them; chat hints also want an idle chat)
	const quiet = () => document.visibilityState === 'visible' && $('sheet').hidden && $('toast').hidden && !$app.classList.contains('viewing') && !root.classList.contains('kb') && !(window.visualViewport?.scale > 1.02); // not pinch-zoomed (a fixed pill could be off screen); never over the file viewer or a media overlay (the sidebar's pill sat on a CSV table's headers and took their taps, 2026-12-17)
	const idle = () => chatShown() && !!S.current && S.status && S.status.state !== 'running' && S.status.state !== 'requires_action' && !S.sending;
	const ready = {
		brody: () => $app.classList.contains('drawer-open') && !$('sesswrap').classList.contains('brody-open') && $('sessions').children.length > 0,
		files: () => !$app.classList.contains('drawer-open') && idle() && !$app.classList.contains('viewing') && hasFiles(),
		rewind: () => !$app.classList.contains('drawer-open') && idle() && sends() >= 3 && !!document.querySelector('#log .user .bubble'),
		stash: () => !$app.classList.contains('drawer-open') && idle() && sends() >= 6 && !!$('input').value.trim() && !$('send').disabled,
	};
	function hide() { clearTimeout(hideT); pill?.remove(); pill = null; cur = null; schedule(); }
	function show(name) {
		cur = name; mark(name);
		pill = h('button', { class: `hint-pill h-${name}`, type: 'button', role: 'status', onclick: hide }, TEXT[name]);
		document.body.append(pill);
		hideT = setTimeout(hide, SHOW_MS);
	}
	// the gesture done (or the screen changed under the pill): it goes
	function still() { if (cur && (!quiet() || (cur !== 'brody' && !idle()))) hide(); } // an emptied box does not take the stash pill away: it was seen
	function pump() {
		timer = 0;
		if (!on()) return;
		if (cur) return still();
		if (!quiet()) return;
		const seen = seenSet(), name = ORDER.find((n) => !seen.has(n) && ready[n]());
		if (!name) return;
		if (pending) return;
		pending = setTimeout(() => { pending = 0; if (!cur && on() && quiet() && !seenSet().has(name) && ready[name]()) show(name); }, DELAY_MS); // it must still be true a moment later
	}
	function schedule() {
		if (timer || !on() || document.visibilityState !== 'visible' || ORDER.every((n) => seenSet().has(n))) return;
		timer = setTimeout(function tick() { pump(); timer = 0; schedule(); }, CHECK_MS);
	}
	// the gestures themselves, seen from the page's own state
	const done = (name) => { if (cur === name) hide(); else if (!seenSet().has(name) && on()) mark(name); };
	const mo = new MutationObserver(() => {
		if ($app.classList.contains('viewing')) done('files');
		if (cur === 'brody' && !$app.classList.contains('drawer-open')) hide();
		if (cur && cur !== 'brody' && $app.classList.contains('drawer-open')) hide();
		if (!cur && on()) { clearTimeout(timer); timer = 0; pump(); schedule(); } // the sidebar opening should not wait for the next tick
	});
	mo.observe($app, { attributes: true, attributeFilter: ['class'] });
	new MutationObserver(() => { if ($('sesswrap').classList.contains('brody-open')) done('brody'); }).observe($('sesswrap'), { attributes: true, attributeFilter: ['class'] });
	$('sq').addEventListener('focus', () => done('brody'));
	new MutationObserver(() => { if (!$('sheet').hidden) { done('rewind'); still(); } }).observe($('sheet'), { attributes: true, attributeFilter: ['hidden'] });
	new MutationObserver(() => { if ($('send').classList.contains('holding')) done('stash'); }).observe($('send'), { attributes: true, attributeFilter: ['class'] });
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(); else if (cur) hide(); });
	addEventListener('resize', still);
	schedule();
	return {
		noteSent() { if (!on()) return; lsSet(COUNT, String(Math.min(sends() + 1, 99))); },
		resetHints() { lsSet(KEY, ''); lsSet(COUNT, ''); hide(); },
	};
}
