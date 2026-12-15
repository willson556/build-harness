// The held row's whole preview with its menu (Ben, 2026-12-04: "preview on phone should be offset from where the touch is, probably
// display card above. and it should behave nice with the long press menu"). When the row menu opens on a phone (press and hold),
// a card with the chat's title and its full latest words (the row shows 2 lines of them) floats in the free space above the menu
// sheet: just above the held row when it fits there, else just below it, else at the bottom of the free space; never under the
// finger. It sits over the sheet's scrim and under the sheet, takes no touches, and goes when the sheet closes.
import { $, h } from '/js/core.js';
export function initRowPeek({ fine }) {
	let card = null, watch = null;
	function close() { watch?.disconnect(); watch = null; card?.remove(); card = null; }
	function peekCard(s) {
		close();
		if (fine || !s) return; // a phone's hold; a computer's right-click menu stays as it is
		const row = document.querySelector(`#sessions .srow[data-id="${CSS.escape(s.id)}"]`), sheet = $('sheet');
		if (!row || !sheet || sheet.hidden) return;
		const text = row.querySelector('.l2')?.textContent.trim(); if (!text) return;
		const chip = row.querySelector('.l3 .tagpair')?.cloneNode(true);
		card = h('div', { class: 'rowpeek', 'aria-hidden': 'true' }, h('div', { class: 'rp-t' }, row.querySelector('.name')?.textContent || s.title || ''), h('div', { class: 'rp-p' }, text), chip ? h('div', { class: 'rp-m' }, chip) : null);
		document.body.append(card);
		const vv = window.visualViewport, top0 = (vv?.offsetTop || 0) + 10, bottom0 = sheet.getBoundingClientRect().top - 10;
		const r = row.getBoundingClientRect(), gap = 8;
		card.style.maxHeight = Math.max(80, bottom0 - top0) + 'px';
		const ch = card.getBoundingClientRect().height;
		let y;
		if (r.top - gap - ch >= top0 && r.top - gap <= bottom0) y = r.top - gap - ch; // above the row: the finger is on the row
		else if (r.bottom + gap + ch <= bottom0) y = r.bottom + gap; // the row is near the top: below it, above the sheet
		else y = Math.max(top0, bottom0 - ch); // the row is under the sheet: the bottom of the free space
		card.style.top = Math.round(y) + 'px';
		watch = new MutationObserver(() => close());
		watch.observe(sheet, { attributes: true, attributeFilter: ['hidden'], childList: true }); // closed, or another sheet took its place (Rename, Move)
	}
	return { peekCard, closePeek: close };
}
