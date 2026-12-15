/* Hidden build/Claude Code notes (Ben 2026-12-02 design review, P1-1): build and the CLI append `<system-reminder>...</system-reminder>`
   text for the model only (move note, mode switch, refusal note, meeting transcript, follow update). One generic rule keeps
   them out of every place that shows Ben's own words: a block that is only reminders shows nothing, and reminders glued to
   the start or end of real text are cut off. Reminders in the middle of real text stay (he may be quoting one).
   String scans, not regexes: a whitespace-heavy transcript line must stay linear (reviewer, 2026-12-02). */
const OPEN = '<system-reminder>', CLOSE = '</system-reminder>';
export function stripReminders(text) {
	let t = String(text ?? '');
	if (!t.includes(OPEN)) return t.trim();
	for (;;) {
		t = t.trim();
		if (t.startsWith(OPEN)) { const e = t.indexOf(CLOSE); const n = t.indexOf(OPEN, OPEN.length); if (e < 0 || (n >= 0 && n < e)) break; t = t.slice(e + CLOSE.length); continue; }
		if (t.endsWith(CLOSE)) { const s = t.lastIndexOf(OPEN); const c = t.lastIndexOf(CLOSE, t.length - CLOSE.length - 1); if (s < 0 || c > s) break; t = t.slice(0, s); continue; }
		break;
	}
	return t;
}
