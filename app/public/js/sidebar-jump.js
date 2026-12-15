// The sidebar's two jump buttons (Ben, 2026-12-14: "in the sidebar, add a jump-to-top button styled like the transcript's
// jump-to-bottom button. Also add a more discreet jump-down-to-next-unread button").
// - To the top: the transcript's round .jump button (accent outline, centred), an up arrow, shown once the list is scrolled
//   more than half a screen down; it scrolls the list back to its start.
// - Next unread: a small quiet pill in the corner (the unread dot, how many, a down chevron), shown while an unread row
//   (`.srow.unread`: unread and not the open chat, set by sidebar.js rowMarks) is below what is in view, wholly or cut off at the foot; each press brings
//   the next one into view and puts the focus on it. Rows in a shut group or section are not drawn, so they are not counted
//   (the shut header shows its own count).
// Built at init, never at load; sync() runs after a paint (sidebar.js) and on the list's scroll, at most once a frame.
const SVG = (d, n) => `<svg viewBox="0 0 24 24" width="${n}" height="${n}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
export function initSidebarJump({ $, h }) {
	const list = $('sessions'), wrap = $('sesswrap');
	if (!list || !wrap) return { sync() {} };
	const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
	let below = [], raf = 0, late = 0;
	const top = h('button', { class: 'jump sjump', type: 'button', hidden: '', 'aria-label': 'To the top of the chat list', title: 'To the top of the list', html: SVG('M12 19V5M6 11l6-6 6 6', 20) });
	const n = h('span', { class: 'sun-n' });
	const next = h('button', { class: 'sunread', type: 'button', hidden: '' }, h('i', { class: 'sun-dot', 'aria-hidden': 'true' }), n, h('span', { class: 'sun-chev', html: SVG('M6 9l6 6 6-6', 12) }));
	top.addEventListener('click', () => { list.scrollTo({ top: 0, behavior: calm() }); if (document.activeElement === top) list.querySelector('.srow, .projhead, .secthead')?.focus({ preventScroll: true }); }); // the button hides at the top: the focus goes to the first row, not the page
	next.addEventListener('click', () => { if (raf) { cancelAnimationFrame(raf); } measure(); const r = below.find((x) => x !== document.activeElement); /* a second press mid-scroll: the next one, not the row just picked */ if (!r) return; r.scrollIntoView({ block: 'center', behavior: calm() }); r.focus({ preventScroll: true }); });
	wrap.append(top, next);
	function measure() {
		raf = 0;
		const box = list.getBoundingClientRect();
		top.hidden = list.scrollTop < Math.max(160, list.clientHeight / 2);
		below = [...list.querySelectorAll('.srow.unread:not(.fold-leaving *)')].filter((r) => r.getBoundingClientRect().bottom > box.bottom + 1); // not wholly in view below the fold: one cut off at the foot counts
		next.hidden = !below.length;
		if (below.length) { const t = String(below.length); if (n.textContent !== t) n.textContent = t; const say = `Next unread chat (${t} below)`; if (next.title !== say) { next.title = say; next.setAttribute('aria-label', say); } }
	}
	const sync = () => { if (!raf) raf = requestAnimationFrame(measure); clearTimeout(late); late = setTimeout(sync1, 500); }; // and once more after a fold's motion settles
	const sync1 = () => { if (!raf) raf = requestAnimationFrame(measure); };
	list.addEventListener('scroll', sync1, { passive: true });
	addEventListener('resize', sync1, { passive: true });
	return { sync };
}
