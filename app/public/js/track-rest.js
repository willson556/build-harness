// A carousel track that always comes to rest ON a card (Ben, 2026-12-18: "question carousel can often get stuck between cards on
// scrolling"). Used by the question cards (js/cards.js). The track is a CSS scroll-snap scroller; this decides when a scroll has
// really ended and makes sure it ended on a card, because the browser's own snap alone is not enough:
//  - it "rests" only once nothing moves it: no finger on the track (touchstart / touchend), no sideways wheel event for 0.3 s (a trackpad
//    pausing mid-gesture), 0.12 s without a scroll event, or `scrollend`. Before, 0.12 s without a scroll event counted, which also happens
//    while a finger rests mid-drag; the caller then changed the track (inert cards, its height) mid-scroll, which can stop Safari's snap
//    half way;
//  - resting between two cards (a snap the browser gave up on), it slides to the nearer one itself (smooth, then instant, at most 3 tries)
//    before calling rest(); while an arrow or a dot is sliding it to a card (o.aim() >= 0), that card is the one it makes sure of.
// snapRest(track, { xOf(i), count, smooth(), aim(), scroll(i), fix(i), rest(i | null), touch() }): aim() = the card a slide is heading for, else -1; scroll(i) while it moves (the nearest card),
// fix(i) when it slides to card i itself, rest(i) once it rests on card i, rest(null) when the track was taken off the page (it reports a
// scroll back to 0 then: not a swipe), touch() when a finger lands. Returns { nearest }. Does nothing at load.
export function snapRest(track, o) {
	let t, raf = 0, down = false, wheelAt = 0, fixes = 0;
	const nearest = () => { const x = track.scrollLeft; let best = 0; for (let j = 1; j < o.count; j++) if (Math.abs(o.xOf(j) - x) < Math.abs(o.xOf(best) - x)) best = j; return best; };
	const later = (ms) => { clearTimeout(t); t = setTimeout(landed, ms); };
	const landed = () => {
		clearTimeout(t); if (!track.isConnected) return o.rest(null);
		const wait = Math.max(down ? 150 : 0, wheelAt + 300 - Date.now()); if (wait > 0) return later(wait);
		const a = o.aim(), best = a >= 0 && a < o.count ? a : nearest(), x = Math.min(o.xOf(best), track.scrollWidth - track.clientWidth); // the last card's place, as far as the track can scroll (sub-pixel widths)
		if (Math.abs(track.scrollLeft - x) > 1.5 && fixes < 3) { fixes++; o.fix(best); track.scrollTo({ left: x, behavior: fixes > 1 ? 'instant' : o.smooth() }); return later(fixes > 1 ? 60 : 600); }
		fixes = 0; o.rest(best);
	};
	track.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; o.scroll(nearest()); }); later(120); }, { passive: true });
	track.addEventListener('scrollend', () => landed(), { passive: true });
	// targetTouches: the fingers on the track; a thumb resting elsewhere on the screen does not hold it
	track.addEventListener('touchstart', () => { down = true; fixes = 0; o.touch(); }, { passive: true });
	for (const e of ['touchend', 'touchcancel']) track.addEventListener(e, (ev) => { if (!ev.targetTouches?.length) { down = false; later(150); } }, { passive: true });
	track.addEventListener('wheel', (e) => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { wheelAt = Date.now(); fixes = 0; o.touch(); later(320); } }, { passive: true }); // touch(): a new gesture takes over from a slide under way
	return { nearest };
}
