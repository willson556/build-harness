/* Follow my mouse (Ben, 2026-12-07: "I meant that the mouse would follow on movements, rather than just click, so that mouseover doesn't
   interrupt the mouse"; his picks on the card: off by default, and on a phone Follow on makes a one-finger drag hover).
   Off: a pointer move with no button held never reaches the desktop, so passing over the viewer cannot close a menu, fire a hover or move
   the pointer from under Claude; clicks, drags and wheel turns still go (each carries its own position, so a click lands where it is made).
   On: the remote pointer follows every movement (noVNC's own behaviour). Filtered at noVNC's outlet (rfb._sendMouse), so every input path
   is covered. Trackpad mode on a phone always moves the pointer: that is what it is for. Kept per browser (localStorage desk-follow). */
export function initFollow({ $, TOUCH, PAD, onChange }) {
	const F = { on: localStorage.getItem('desk-follow') === '1', last: 0 };
	const passes = () => F.on || (TOUCH && PAD.on);
	function paint() {
		for (const b of [$('track'), $('trackbtn')]) {
			if (!b) continue;
			b.classList.toggle('on', F.on); b.setAttribute('aria-pressed', String(F.on));
			b.title = F.on ? `Follow is on: the remote pointer moves with your ${TOUCH ? 'finger (a drag hovers)' : 'mouse'}. Tap: clicks only` : `Clicks only: moving over the desktop does not move its pointer. Tap: follow your ${TOUCH ? 'finger (a drag hovers)' : 'mouse'}`;
		}
	}
	return {
		attach(rfb) {
			F.last = 0;
			const send = rfb._sendMouse?.bind(rfb);
			if (send) rfb._sendMouse = (x, y, mask) => { const idle = !mask && !F.last; F.last = mask; if (idle && !passes()) return; return send(x, y, mask); };
		},
		toggle() { F.on = !F.on; localStorage.setItem('desk-follow', F.on ? '1' : '0'); paint(); onChange?.(); return F.on; },
		paint,
		get on() { return F.on; }
	};
}
