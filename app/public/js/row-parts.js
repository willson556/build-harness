// The parts of a sidebar row that hold the pin, the time with the archive button, and the profile/folder chip (sessionRow in sidebar.js).
/* Row cleanup (task board, 2026-12-01: "the hover pin isn't in the same spot as the pinned icon", "the colored project/profile pills are
   noisy, but I still want to see them", "make the row heights more consistent"; Ben picked B, "one chip", from the prototype at
   a design prototype page). The pin has ONE place on every row, just left of the time on the title line: a pinned
   row shows it in the accent, hovering any other row (mouse) shows it there too. On hover the time gives way to the archive ✕ in its
   own place (timeSlot), so the tag line has no buttons. On a phone there is no hover: only a pinned row shows the pin. */
/* Taller rows (Ben, 2026-12-04: "2 rows of text ... remove the pin icon and the x to archive. make swipe right archive on desktop as
   well. move time to under identicon"): no pin on any row (Pinned is its own section; ⌃P and the row menu pin), no archive ✕ (swipe
   right archives, the mouse and the trackpad too: sidebar.js row gestures, js/row-wheel.js). The time sits under the mark (app.css
   "Taller rows"); a row in the Archived fold keeps its ↩ there on hover. */
import { h, ago } from '/js/core.js';
export function rowParts({ S, fine, acctTag, unarchive }) {
	function timeSlot(s) {
		const btn = fine && s.archivedRow ? h('span', { class: 'row-archive row-unarchive', role: 'button', tabindex: '0', 'aria-label': 'Unarchive this chat', title: 'Unarchive (back in the list)', onclick: (e) => { e.stopPropagation(); unarchive(s); }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); unarchive(s); } } }, '↩') : null;
		return h('span', { class: 'tslot' }, h('span', { class: 'when' }, ago(s.last)), btn);
	}
	// the profile and the folder as ONE quiet chip, "personal / build-harness", each word in its own colour (the tags keep their classes and styles)
	function whereTag(s, fc) { const a = S.accounts.length > 1 && s.account ? acctTag(s.account) : null; if (a) a.title = `Profile: ${s.account}`; return tagPair(a, s.project || 'Home', fc); } // the profile shows as a dot here (app.css), so its name is the tooltip
	return { timeSlot, whereTag };
}
// the chip itself: a profile tag (or null) and the folder name in its colour; the chat header uses it too (session.js, Ben 2026-12-01: "make the top bar use the same pill style")
export function tagPair(acct, project, fc) {
	return h('span', { class: 'tagpair' }, acct, acct && project ? h('i', { class: 'tsep', 'aria-hidden': 'true' }, '/') : null, project ? h('span', fc ? { class: 'tag projtag', style: '--fc:' + fc } : { class: 'tag' }, project) : null);
}
