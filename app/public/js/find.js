// Find in the open chat (⌃F): the bar above the transcript, the hits painted as CSS highlights over #log's text, stepping and wrapping,
// closed <details> opened when a hit is stepped onto. Moved verbatim out of app.js (the app.js split, wave 3, 2026-11-27) like
// transcript.js and sidebar.js: its top level only declares and imports; the listeners on the bar are set up when app.js calls
// initFind(). The keyboard map stays in app.js and calls what initFind returns. Everything it takes exists before its init runs
// (chatShown is a const above it in app.js, loadAllOlder and focusSearch come from initSession and initSidebar), so it all comes by value.
import { $ } from '/js/core.js';
export function initFind(ctx) {
const { S, $log, $input, chatShown, focusSearch, loadAllOlder } = ctx;
/* ⌃F: find in the open chat (Ben, 2026-11-17: "control f should be find in specific chat, control shift f should be find chat").
   A bar above the transcript; matches are Ranges over #log's text, painted with CSS.highlights (no DOM change, so live
   re-renders are safe), re-found when the transcript changes. Enter / ⇧Enter (or the arrows) step, Esc closes. The first
   match picked is the first one in view (else the last above it). Text inside closed <details> counts; stepping onto one opens it. */
const FIND = { hits: [], i: -1, mo: null, t: 0 };
const FIND_HL = typeof Highlight === 'function' && typeof CSS !== 'undefined' && CSS.highlights;
function findOpen() {
	if (!S.current || !chatShown()) return focusSearch();
	const bar = $('findbar'), q = $('fq'), was = bar.hidden;
	bar.hidden = false; q.focus(); q.select();
	if (was) {
		FIND.mo = new MutationObserver(() => { clearTimeout(FIND.t); FIND.t = setTimeout(() => findRun(false), 250); });
		FIND.mo.observe($log, { childList: true, subtree: true, characterData: true });
		if (q.value.trim()) findRun(true);
		loadAllOlder(); // find covers the whole chat: the rest of a lazily loaded history comes in now (the observer re-finds)
	}
}
function findClose() {
	$('findbar').hidden = true; FIND.mo?.disconnect(); FIND.mo = null; clearTimeout(FIND.t);
	FIND.hits = []; FIND.i = -1; if (FIND_HL) { CSS.highlights.delete('chat-find'); CSS.highlights.delete('chat-find-cur'); }
	if (!$input.disabled) $input.focus({ preventScroll: true });
}
function findRun(jump) {
	const q = $('fq').value.trim().toLowerCase(), prev = FIND.hits[FIND.i];
	const hits = [];
	if (q) {
		const walk = document.createTreeWalker($log, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('[hidden], script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
		for (let n; (n = walk.nextNode());) {
			const t = n.data.toLowerCase(); if (t.length < q.length) continue;
			for (let k = t.indexOf(q); k >= 0; k = t.indexOf(q, k + q.length)) {
				if (k + q.length > n.length) break; // a case fold that changed the length
				const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + q.length); hits.push(r);
			}
		}
	}
	FIND.hits = hits;
	if (!hits.length) FIND.i = -1;
	else if (jump) {
		// the first match in view, else the last one above the view, else the first below
		const top = $log.getBoundingClientRect().top;
		const tops = hits.map((r) => findRect(r).top);
		let i = tops.findIndex((y) => y >= top - 2);
		if (i < 0) i = hits.length - 1; else if (i > 0 && tops[i] > $log.getBoundingClientRect().bottom) i--;
		FIND.i = i;
	} else if (prev) { // the transcript changed: stay on the same match if it still exists, else the nearest one
		const same = hits.findIndex((r) => r.startContainer === prev.startContainer && r.startOffset === prev.startOffset);
		FIND.i = same >= 0 ? same : Math.min(FIND.i, hits.length - 1);
	} else FIND.i = Math.min(Math.max(FIND.i, 0), hits.length - 1);
	findPaint(jump);
}
// a match inside a closed <details> has no box: measure its summary instead
function findRect(r) { const d = r.startContainer.parentElement?.closest('details:not([open])'); const el = d && !r.startContainer.parentElement.closest('summary') ? d : null; return el ? el.getBoundingClientRect() : r.getBoundingClientRect(); }
function findPaint(scroll) {
	const n = FIND.hits.length, cur = FIND.hits[FIND.i], q = $('fq').value.trim(), fnEl = $('fn');
	fnEl.textContent = !q ? '' : n ? `${FIND.i + 1} / ${n}` : 'No matches'; fnEl.classList.toggle('none', Boolean(q) && !n);
	$('fprev').disabled = $('fnext').disabled = !n;
	if (FIND_HL) {
		CSS.highlights.set('chat-find', new Highlight(...FIND.hits.filter((r) => r !== cur)));
		if (cur) CSS.highlights.set('chat-find-cur', new Highlight(cur)); else CSS.highlights.delete('chat-find-cur');
	}
	if (!cur || !scroll) return;
	for (let d = cur.startContainer.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) if (!d.open && !cur.startContainer.parentElement.closest('summary')) d.open = true;
	if (!FIND_HL) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(cur); }
	const box = $log.getBoundingClientRect(), r = cur.getBoundingClientRect();
	if (r.top < box.top + 40 || r.bottom > box.bottom - 40) $log.scrollTop += r.top - box.top - box.height / 2.5;
}
function findStep(d) { const n = FIND.hits.length; if (!n) return; FIND.i = (FIND.i + d + n) % n; findPaint(true); }
$('fq').addEventListener('input', () => findRun(true));
$('fq').addEventListener('keydown', (e) => {
	if (e.isComposing) return;
	if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); }
	else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); findStep(e.key === 'ArrowDown' ? 1 : -1); }
	else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.closedSheet = true; findClose(); }
});
$('fprev').addEventListener('click', () => { findStep(-1); $('fq').focus(); });
$('fnext').addEventListener('click', () => { findStep(1); $('fq').focus(); });
$('fclose').addEventListener('click', findClose);
return { findOpen, findClose };
}
