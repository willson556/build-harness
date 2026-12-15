// Cursor return (Ben, 2026-12-02 design review: "cursor focus should more aggressively return to chat current, sometimes it gets lost").
// On desktop the text cursor belongs in the open chat's message box (#input). restoreFocus() is the one place that decides whether it
// may go there; the paths that end something which had the focus (a sheet, a confirm, a toast button, Stop, a finished turn, the
// window coming back) call it, and a safety net catches whatever is left: focus that fell to <body>.
//   restoreFocus({ take })   take:false (default) moves focus only from <body>, the send button or a toast button;
//                            take:true also from any other non-text control (a button the user just clicked).
// Never: on a touch device (it would raise the phone keyboard), with no chat open, into a disabled box, behind another view, while a
// sheet or the confirm dialog is open, over a text field or the file viewer the user is in, over a [data-keep-focus] element, or over a text selection.
// Nothing runs at load; initFocus(ctx) installs the listeners once. The 'focus-return' event (document) is for modules that have no
// ctx (confirm.js, core.js's toast): they dispatch it and this listens.
const TEXT = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
export function initFocus(ctx) {
	const { S, $input, fine, chatShown } = ctx;
	const $ = (id) => document.getElementById(id);
	let down = false, queued = 0; // a button held on the page: a drag that may be selecting text must not have the cursor pulled into the box
	function may(take) {
		if (!fine || document.visibilityState !== 'visible' || down) return false;
		if (!S.current || $input.disabled || !$input.isConnected || !chatShown()) return false;
		if (!$('sheet').hidden || $('confirm')) return false;
		const a = document.activeElement;
		if (a === $input) return false; // already there
		if (a && a !== document.body && a !== document.documentElement) {
			if (a.matches?.(TEXT) || a.tagName === 'IFRAME' || a.closest?.('#viewer, [data-keep-focus]')) return false; // [data-keep-focus]: a list row whose menu the keyboard opened (js/row-menu-key.js)
			if (!take && !a.closest('#send, #toast')) return false;
		}
		return !String(getSelection() || '').trim();
	}
	function restoreFocus({ take = false } = {}) {
		if (!fine) return;
		requestAnimationFrame(() => { if (may(take)) $input.focus({ preventScroll: true }); });
	}
	const soon = () => { if (queued) return; queued = requestAnimationFrame(() => { queued = 0; if (may(false)) $input.focus({ preventScroll: true }); }); };
	// the safety net: focus that fell to <body> (a closed or removed control, a click on empty space) is put back on the next frame
	document.addEventListener('focusout', soon);
	addEventListener('blur', () => { down = false; }); // a release outside the window is never seen
	document.addEventListener('pointerdown', () => { down = true; }, true);
	for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, () => { down = false; setTimeout(soon, 0); }, true);
	// a control removed while it had the focus fires no focusout in Chrome: a slow look catches that (a few property reads)
	setInterval(() => { if (document.activeElement === document.body) soon(); }, 1500);
	// typing with nothing focused: the first key goes into the box instead of nowhere
	document.addEventListener('keydown', (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || (e.key.length !== 1 && e.key !== 'Backspace')) return;
		if (document.activeElement === document.body && may(false)) $input.focus({ preventScroll: true });
	}, true);
	// coming back to the window or tab (Ben, 2026-11-16): the same rules, the box is where he was or nowhere
	addEventListener('focus', () => setTimeout(soon, 0));
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(soon, 0); });
	document.addEventListener('focus-return', (e) => restoreFocus({ take: e.detail?.take !== false })); // detail.take:false = soft (a finished turn)
	return { restoreFocus };
}
