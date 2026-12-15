/* Zoom on a computer (Ben, 2026-12-08: "zoom gesture should work on the PiP desktop on web as well as mobile").
   The phone's local zoom (1-6x, a CSS transform on noVNC's container, desk.js zoomTo/panBy) from a computer's gestures, in every view
   of the desktop page (floating, docked, full, popped out):
     - Pinch on a trackpad: Chrome, Edge and Firefox send it as a wheel event with ctrlKey, Safari as gesturestart/change/end (its
       wheel events are ignored while a gesture runs, in case it sends both). Ctrl + mouse wheel zooms the same way. The point under
       the pointer stays put. A plain wheel still scrolls the desktop.
     - Pan while zoomed: the view follows the pointer into a band at the frame's edges (as the phone's trackpad mode does), only once
       the pointer has been inside the band-free middle since it came in or last zoomed, so crossing the edge on the way in (or
       pinching near it) does not move it. View only
       also pans with a drag or the wheel (the phone's one-finger pan); nothing reaches the desktop then.
     - Reset: the zoom chip (bottom right), pinching back out, or Reset zoom in settings.
   noVNC measures every mouse event against the canvas's on-screen box, which the zoom scales, so while zoomed a capture listener on
   window stops each real mouse and wheel event over the picture (or over noVNC's mouse-capture cover during a drag) and hands noVNC a
   copy at the unzoomed point (desk.js mapped()), the way the phone's touch layer does. Unzoomed nothing is touched.
   Not on touch screens (the touch layer there pinches) nor in Actual size (noVNC drags that viewport itself): desk.js zoomable(). */
export function initMouseZoom({ $, TOUCH, D, Z, zoomTo, panBy, mapped, viewEl, zoomable, reversed }) {
	if (TOUCH) return;
	const M = { at: null, armed: false, raf: 0, buttons: 0, pan: null, gesture: null };
	const CAP = 'noVNC_mouse_capture_elem';
	const inScreen = (t) => t instanceof Node && ($('screen').contains(t) || t.id === CAP);
	const PX = (e) => (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1); // lines / pages to pixels
	// where a copy goes: to the event's own target; during noVNC's drag capture to window (its emulated capture forwards from there to
	// the canvas) or, where the browser captures natively (document.releaseCapture), to the captured element itself
	const dest = (type, target) => (type !== 'mousedown' && document.captureElement ? (document.releaseCapture ? document.captureElement : window) : target);
	function send(type, e, at, target) {
		const p = mapped(at), to = dest(type, target);
		to?.dispatchEvent(new MouseEvent(type, { clientX: p.x, clientY: p.y, screenX: e.screenX, screenY: e.screenY, buttons: e.buttons, button: e.button, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true, view: window }));
	}
	// the edge band: how far into it the pointer is, -1..1 per axis (0 = the middle)
	function edge(at) {
		const s = $('screen').getBoundingClientRect(), bx = Math.max(12, Math.min(36, s.width * 0.1)), by = Math.max(12, Math.min(36, s.height * 0.1));
		const f = (p, lo, hi, b) => Math.max(-1, Math.min(1, p < lo + b ? (lo + b - p) / b : p > hi - b ? -(p - (hi - b)) / b : 0));
		return { x: f(at.x, s.left, s.right, bx), y: f(at.y, s.top, s.bottom, by) };
	}
	function tick() {
		M.raf = 0;
		if (Z.s <= 1 || !M.at || !M.armed || M.pan) return;
		const f = edge(M.at);
		if (!f.x && !f.y) return;
		const got = panBy(f.x * 12, f.y * 12);
		if (!got.x && !got.y) return; // the picture's own edge is in view
		// the picture moved under a still pointer: tell the desktop where the pointer now is (follow.js decides whether a bare move goes)
		if (D.control && D.rfb) { const c = $('screen').querySelector(':scope > div:not(.stale) canvas'); if (c) send('mousemove', { buttons: M.buttons, button: 0 }, M.at, c); }
		M.raf = requestAnimationFrame(tick);
	}
	const kick = () => { if (!M.raf && Z.s > 1) M.raf = requestAnimationFrame(tick); };

	for (const type of ['mousedown', 'mousemove', 'mouseup']) addEventListener(type, (e) => {
		if (!e.isTrusted) return; // our own copies (and noVNC's forwarded ones) go through untouched
		const at = { x: e.clientX, y: e.clientY }, captured = type !== 'mousedown' && document.captureElement;
		if (type === 'mousemove') {
			M.at = inScreen(e.target) ? at : null; M.buttons = e.buttons;
		}
		if (Z.s === 1 || !zoomable()) { M.armed = false; if (!e.buttons) M.pan = null; return; } // unzoomed: no layout reads, nothing touched
		if (type === 'mousemove' && M.at && !M.armed) { const f = edge(at); if (!f.x && !f.y) M.armed = true; }
		if (!captured && !viewEl()?.contains(e.target) && e.target?.id !== CAP) return; // the zoom chip, the bar, a sheet: theirs
		e.stopImmediatePropagation(); e.preventDefault();
		if (!D.control) { // view only: a drag moves the zoomed view
			if (type === 'mousedown' && e.button === 0) M.pan = at;
			else if (type === 'mousemove' && M.pan && (e.buttons & 1)) { panBy(at.x - M.pan.x, at.y - M.pan.y); M.pan = at; }
			else if (type === 'mouseup' || !(e.buttons & 1)) M.pan = null;
			return;
		}
		send(type, e, at, e.target);
		if (type === 'mousemove') kick();
	}, { capture: true });
	document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) { M.at = null; M.armed = false; } }); // the pointer left the page

	addEventListener('wheel', (e) => {
		if (!e.isTrusted || !inScreen(e.target)) return;
		if (e.ctrlKey) { // a trackpad pinch, or Ctrl + wheel
			if (!zoomable()) return;
			e.stopImmediatePropagation(); e.preventDefault(); // not the browser's page zoom, not the desktop
			if (M.gesture) return; // Safari: its gesture events zoom
			M.armed = false; // a zoom made with the pointer in the edge band does not start a pan: back to the middle first
			const d = Math.max(-25, Math.min(25, e.deltaY * PX(e)));
			zoomTo(Z.s * Math.exp(-d * 0.01), e.clientX, e.clientY);
			return;
		}
		if (Z.s === 1 || !zoomable()) return;
		e.stopImmediatePropagation(); e.preventDefault();
		if (!D.control) { panBy(-e.deltaX * PX(e), -e.deltaY * PX(e)); return; } // view only: the wheel moves the view
		const p = mapped({ x: e.clientX, y: e.clientY }), k = reversed() ? -1 : 1; // the copy skips the reverse-scrolling listener, so flip here
		e.target.dispatchEvent(new WheelEvent('wheel', { clientX: p.x, clientY: p.y, screenX: e.screenX, screenY: e.screenY, deltaX: e.deltaX * k, deltaY: e.deltaY * k, deltaMode: e.deltaMode, buttons: e.buttons, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true, view: window }));
	}, { capture: true, passive: false });

	// Safari's trackpad pinch. noVNC's touch gestures are CustomEvents with the same names (gesturestart/gestureend, with a detail) and
	// its canvas handler throws on Safari's own, so those are caught on window first; the page must not zoom either
	for (const type of ['gesturestart', 'gesturechange', 'gestureend']) addEventListener(type, (e) => {
		if (e instanceof CustomEvent) return; // noVNC's own
		e.preventDefault(); e.stopPropagation();
		if (type === 'gesturestart') { M.gesture = zoomable() && inScreen(e.target) ? { s0: Z.s } : null; return; }
		if (type === 'gestureend') { M.gesture = null; return; }
		if (!M.gesture || !(e.scale > 0)) return;
		M.armed = false;
		const x = Number.isFinite(e.clientX) ? e.clientX : M.at?.x, y = Number.isFinite(e.clientY) ? e.clientY : M.at?.y;
		zoomTo(M.gesture.s0 * e.scale, x, y);
	}, { capture: true, passive: false });
}
