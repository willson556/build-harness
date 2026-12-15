// Fold and unfold for the inline previews in a reply (Ben, 2026-12-06: "inline image and file previews should have a collapse and
// expand control, so Ben can fold a preview down to its name line and open it again"). Documents, code rows, PDFs and sheets were
// already <details> rows; pictures, audio and video get a bar of the same shape (`.inlbar`: chevron, name, Open). State is
// remembered per preview in localStorage (`inl-fold:<path>`: '1' folded, '0' open; PDFs and sheets keep their `pdf-folded:` key, now
// written as '0' on open too). A preview Ben never touched is "auto": open in the newest reply, folded in the older ones once the
// history has been drawn (settle(), called by the transcript when a chat finishes opening). Nothing runs at load.
import { h } from '/js/core.js';
const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const put = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
export const FOLD = 'inl-fold:';
export function initInlFold({ $log }) {
	// keep the header Ben pressed where it was: a folded or opened preview near the end of the log changes the scroll range, and the
	// browser would clamp scrollTop, moving everything on screen under his finger
	const keep = (el, fn) => { const t = el.getBoundingClientRect().top; fn(); const d = el.getBoundingClientRect().top - t; if (d) $log.scrollTop += d; };
	// a bar above a picture / audio / video that folds the rest of the holder
	function bar(holder, { key, name, kind, open }) {
		const saved = get(FOLD + key);
		const btn = h('button', { type: 'button', class: 'inlbar-t', 'aria-expanded': 'true', title: 'Fold or unfold this preview' }, h('span', { class: 'fn' }, name), h('span', { class: 'sub' }, kind));
		const set = (folded) => { holder.classList.toggle('folded', folded); btn.setAttribute('aria-expanded', String(!folded)); if (folded) holder.querySelectorAll('audio, video').forEach((m) => m.pause()); };
		btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const f = !holder.classList.contains('folded'); keep(btn, () => set(f)); delete holder.dataset.auto; put(FOLD + key, f ? '1' : '0'); });
		holder.prepend(h('div', { class: 'inlbar' }, btn, h('button', { type: 'button', class: 'inlopen', title: 'Open in the file viewer', onclick: open }, 'Open')));
		if (saved == null) holder.dataset.auto = '1'; else if (saved === '1') set(true);
	}
	// a <details> preview: `key` = remember its open state here; no key = the caller keeps its own (PDF, sheet) and passes `auto` (never touched)
	function details(det, key, auto) {
		const top = { t: 0 };
		det.firstElementChild?.addEventListener('click', () => { top.t = det.getBoundingClientRect().top; });
		// register this AFTER the caller's own toggle handler: it clears the quiet flag the others read
		det.addEventListener('toggle', () => { if (det._quiet) { det._quiet = false; return; } const d = det.getBoundingClientRect().top - top.t; if (top.t && d) $log.scrollTop += d; top.t = 0; if (key) put(FOLD + key, det.open ? '0' : '1'); });
		const saved = key ? get(FOLD + key) : auto ? null : 'own';
		if (saved === '0') det.open = true; // opened last time: opens again (its toggle handler loads it)
		else if (saved == null && !key) det.dataset.auto = '1'; // code and file rows start folded anyway: no marker
	}
	// the history is drawn: previews Ben never touched fold in every reply but the newest
	function settle() {
		const replies = $log.querySelectorAll('.reply'), last = replies[replies.length - 1];
		for (const r of replies) {
			if (r === last) continue;
			for (const el of r.querySelectorAll('[data-auto]')) {
				delete el.dataset.auto;
				if (el.matches('details')) { if (el.open) { el._quiet = true; el.open = false; } } // quiet: not Ben's choice, not remembered
				else if (el.matches('.inl')) { el.classList.add('folded'); el.querySelector('.inlbar-t')?.setAttribute('aria-expanded', 'false'); el.querySelectorAll('audio, video').forEach((m) => m.pause()); const d = el.querySelector('details[open]'); if (d) { d._quiet = true; d.open = false; } }
			}
		}
	}
	// Fold from a footer (the footer disappears with the body): fold the preview, then bring its header back into view if it is above the screen
	function collapse(holder) {
		const head = holder.matches('details') ? holder.firstElementChild : holder.querySelector('.inlbar-t, details > summary') || holder;
		if (holder.matches('details')) holder.open = false;
		else if (holder.querySelector('.inlbar-t')) holder.querySelector('.inlbar-t').click();
		else { const d = holder.querySelector('details[open]'); if (d) d.open = false; }
		const dy = head.getBoundingClientRect().top - $log.getBoundingClientRect().top;
		if (dy < 0) $log.scrollTo({ top: $log.scrollTop + dy - 8, behavior: 'instant' });
	}
	return { bar, details, settle, collapse };
}
