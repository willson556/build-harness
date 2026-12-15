// Arrow keys on a tab strip (Ben's task board, 2026-12-14: keyboard everywhere): ←/→ (wrapping), Home and End move to a tab and press it,
// only while focus is ON a tab. The painters set the roving tabindex (selected 0, the rest -1). Nothing runs at load.
export function tabKeys(list, sel) {
	list.addEventListener('keydown', (e) => {
		if (e.altKey || e.ctrlKey || e.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
		const t = e.target.closest?.(sel), all = [...list.querySelectorAll(sel)], i = t ? all.indexOf(t) : -1;
		if (i < 0) return;
		const n = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length;
		e.preventDefault(); e.stopPropagation(); all[n].click();
		const L = list.isConnected ? list : document.querySelector(list.id ? `#${list.id}` : `.${list.classList[0]}`); // a repaint may have replaced the strip
		(L?.querySelectorAll(sel)[n] || all[n]).focus();
	});
}
// Arrow keys between cards that sit in a list or a grid (jobs, memory): ←/→ the previous/next card, ↑/↓ the card above/below in the nearest column, Home/End.
export function cardKeys(e, el, sel) {
	if (e.target !== el || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
	const all = [...document.querySelectorAll(sel)].filter((x) => x.offsetParent), i = all.indexOf(el);
	if (i < 0) return;
	const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, vert = e.key === 'ArrowDown' || e.key === 'ArrowUp', down = e.key === 'ArrowDown';
	let to = e.key === 'Home' ? all[0] : e.key === 'End' ? all.at(-1) : e.key === 'ArrowRight' ? all[i + 1] : e.key === 'ArrowLeft' ? all[i - 1] : null;
	if (vert) { // the nearest row above/below, then the card closest across
		let best = null, bd = 1e9;
		for (const c of all) { const q = c.getBoundingClientRect(); if (down ? q.top < r.bottom - 2 : q.bottom > r.top + 2) continue; const dy = down ? q.top - r.bottom : r.top - q.bottom, d = dy * 1e3 + Math.abs(q.left + q.width / 2 - cx); if (d < bd) { bd = d; best = c; } }
		to = best;
	}
	e.preventDefault(); if (to) { to.focus(); to.scrollIntoView({ block: 'nearest' }); }
}

// a clamped block opens on a click, and now on Enter / Space too (Ben's task board, 2026-12-14: keyboard everywhere)
export function clampAttrs(cls) {
	const flip = (el) => { el.classList.toggle('clamp'); el.setAttribute('aria-expanded', String(!el.classList.contains('clamp'))); };
	return { class: cls, role: 'button', tabindex: '0', 'aria-expanded': 'false', onclick: (e) => flip(e.currentTarget), onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); flip(e.currentTarget); } } };
}
