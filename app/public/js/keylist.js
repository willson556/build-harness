// The keyboard list for sheets (keyList), loaded by js/sheets.js the first time a list opens, so page boot never parses it (2026-11-30).
// openSheet and `fine` (a fine pointer: show the key hints) are handed in by sheets.js. Nothing runs at load.
import { h } from '/js/core.js';
/* How well a one-word filter fits a name, -1 = not at all (keyList `fuzzy`). The letters must appear in order; a contiguous run beats
   scattered letters, the start of the name or of a word (after - _ . / space, or a lower-to-upper case step) beats the middle, and a
   shorter name wins a tie. "bh" -> build-harness, "har" -> build-harness, "mpl" -> maple-agent. */
export function fuzzyScore(q, name) {
	const n = String(name || ''), low = n.toLowerCase(); q = String(q || '').toLowerCase();
	if (!q) return 0;
	const at = low.indexOf(q);
	if (at >= 0) return 1000 - (at === 0 ? 0 : /[-_. /]/.test(n[at - 1]) || (/[a-z]/.test(n[at - 1]) && /[A-Z]/.test(n[at])) ? 100 : 300) - Math.min(n.length, 99);
	let score = 500, j = 0, prev = -2, loose = 0; // loose: letters that are neither next to the last one nor at a word start
	for (const c of q) {
		const k = low.indexOf(c, j); if (k < 0) return -1;
		const start = k === 0 || /[-_. /]/.test(n[k - 1]) || (/[a-z]/.test(n[k - 1]) && /[A-Z]/.test(n[k]));
		if (k !== prev + 1 && !start) loose++;
		score += k === prev + 1 ? 15 : start ? 10 : -Math.min(k - j, 20);
		prev = k; j = k + 1;
	}
	if (loose > Math.floor(q.length / 3)) return -1; // "ae" is not apple; "thr" is third, "mpl" is maple
	return score - Math.min(n.length, 99) > 0 ? score - Math.min(n.length, 99) : -1; // a weak scatter in a long name is no match
}
/* a keyboard list for sheets (Ben, 2026-11-16: the New session dialog fully by keyboard). Focus stays in a filter box
   (or on the list when there is none); ↑↓ move the highlight, Enter picks, digits 1-9 pick directly without a filter,
   Backspace in an empty filter goes back. Mouse and touch pick by click as before.
   An item with `pin` stays in a filtered list whatever is typed (and shows `typed(text)` as its description); the highlight
   still goes to the first real match. `onMiss(text)` is called when the typed text has reached a second word and matches
   no item: it was never a name from the list. onPick gets the typed text as a second argument for a pinned item it did not match.
   A pinned item with `raw` always gets the typed text, and shows `typed(text)` whenever something is typed (Move's new-folder row).
   Folder lists (Ben, 2026-11-30: "typing a project folder or path starts doing path completion or fuzzy matching projects"):
   `fuzzy` ranks the items for a ONE-word filter by fuzzyScore() on the name (in order, so "bh" finds build-harness; the best first);
   more words keep the plain every-word-contained rule, so a sentence still misses and reaches onMiss. `complete` = { test(text),
   fetch(text) -> Promise<items> }: while test() holds, the items fetched for the text (debounced, a stale answer dropped) replace the
   filtered list under the pinned rows, and onMiss stays quiet. An item with `fill` gets a › button, and Tab on the highlighted one puts
   `fill` in the box (completing into that folder, which fetches again). `cls` adds a class to the sheet's box (the row menu's).
   Move (Ben, 2026-12-16: "move dialogue should show 2 different fields -- profile and project"): `head` = an element shown between the
   title and the filter box (Move's profile switch). An item with `quiet` (a nested project) is left out until something is typed, is
   matched on `match` (its own folder name) instead of its name for a one-word filter, and at most QUIET_MAX of them show. */
let klSeq = 0; // ids for aria-activedescendant, one per list
const QUIET_MAX = 8;
export function keyList({ title, items, onPick, filter = false, placeholder = 'Type to filter', onBack = null, sel = 0, onType = null, initial = '', onMiss = null, hintExtra = null, fuzzy = false, complete = null, cls = '', head = null, enter = 'start' }, { openSheet, fine }) {
	const q = filter ? h('input', { class: 'field kfilter', type: 'text', placeholder, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': placeholder }) : null;
	const list = h('div', { class: 'optlist', role: 'listbox', tabindex: filter ? '-1' : '0', 'aria-label': title });
	let shown = items, real = true, extra = null, extraFor = '', cseq = 0, ctimer = 0, held = false; // held: Enter pressed before the folders for the text came
	const pathy = (text) => Boolean(complete && text && complete.test(text));
	const fill = (it) => { if (!q || !it?.fill) return; q.value = it.fill; q.focus(); q.setSelectionRange(q.value.length, q.value.length); q.dispatchEvent(new Event('input')); };
	const lid = `kl-${++klSeq}`;
	const paint = (typing = false) => {
		const text = (q?.value || '').trim(), words = text.toLowerCase().split(/\s+/).filter(Boolean);
		const one = fuzzy && words.length === 1 && !pathy(text);
		const score = (it) => (it.raw || it.inert ? -1 : one && !it.pin ? Math.max(fuzzyScore(words[0], it.match ?? it.name), !it.quiet && (it.desc || '').toLowerCase().includes(words[0]) ? 1 : -1) : words.every((w) => `${it.name} ${it.desc || ''}`.toLowerCase().includes(w)) ? 1 : -1);
		const match = (it) => (it.ext ? !it.inert : score(it) >= 0);
		if (pathy(text)) { shown = [...items.filter((it) => it.pin && it.raw), ...(extraFor === text ? extra : (extra || []).map((it) => ({ ...it, inert: true, stale: true, fill: null }))).map((it) => ({ ...it, ext: true }))]; real = true; } // only the answer for THIS text is pickable (an older one stays, dimmed, till it comes); a path is no quick thought
		else {
			const sc = new Map(words.length ? items.map((it) => [it, score(it)]) : []);
			shown = words.length ? items.filter((it) => it.pin || sc.get(it) >= 0) : items.filter((it) => !it.quiet);
			if (one) shown = [...shown.filter((it) => it.pin), ...shown.filter((it) => !it.pin).sort((a, b) => sc.get(b) - sc.get(a))]; // stable: ties keep the list's order
			let nq = 0; shown = shown.filter((it) => !it.quiet || nq++ < QUIET_MAX);
			real = shown.some(match);
		}
		if (typing) sel = Math.max(0, shown.findIndex(match));
		sel = Math.max(0, Math.min(sel, shown.length - 1));
		list.replaceChildren(...(shown.length ? shown.map((it, i) => { const own = match(it), desc = !own && it.typed ? it.typed(text) : it.desc; return h('div', { id: `${lid}-${i}`, class: 'optc' + (i === sel ? ' hl' : '') + (it.stale ? ' stale' : ''), role: 'option', 'aria-selected': String(i === sel), onclick: () => onPick(it, own ? '' : text) },
			!filter && i < 9 ? h('kbd', { class: 'kn' }, String(i + 1)) : null, h('b', null, it.name), desc ? h('span', { class: 'od' }, desc) : null,
			it.fill ? h('button', { class: 'kfill', type: 'button', tabindex: '-1', title: 'Complete into this folder (Tab)', 'aria-label': `Open ${it.name}`, onclick: (e) => { e.stopPropagation(); fill(it); } }, '›') : null); })
			: [h('div', { class: 'empty' }, pathy(text) && extraFor !== text ? 'Looking…' : 'Nothing matches.')]));
		const hl = list.querySelector('.optc.hl'); hl?.scrollIntoView({ block: 'nearest' });
		if (hl) list.setAttribute('aria-activedescendant', hl.id); else list.removeAttribute('aria-activedescendant'); // (Ben's task board, 2026-12-14: keyboard everywhere)
	};
	const ask = () => {
		const text = (q?.value || '').trim(); clearTimeout(ctimer);
		held = false;
		if (!pathy(text)) { cseq++; extra = null; extraFor = ''; return; }
		const my = ++cseq;
		ctimer = setTimeout(async () => {
			let got; try { got = await complete.fetch(text); } catch { got = []; }
			if (my !== cseq || !list.isConnected) return; // typed on, or the sheet closed
			extra = got || []; extraFor = text; paint(true);
			if (held) { held = false; list.querySelector('.optc.hl')?.click(); }
		}, 110);
	};
	const keys = (e) => {
		if (e.isComposing) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (shown.length) { sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length; paint(); } }
		else if (e.key === 'Home' && !filter) { e.preventDefault(); sel = 0; paint(); }
		else if (e.key === 'End' && !filter) { e.preventDefault(); sel = shown.length - 1; paint(); }
		else if (e.key === 'Enter') { e.preventDefault(); const t = (q?.value || '').trim(); if (pathy(t) && extraFor !== t) held = true; else list.querySelector('.optc.hl')?.click(); }
		else if (e.key === 'Tab' && !e.shiftKey && shown[sel]?.fill) { e.preventDefault(); fill(shown[sel]); }
		else if (e.key === 'Tab' && !e.shiftKey && complete && q) e.preventDefault(); // a row with nothing to complete (or folders still coming): Tab stays in the box, never leaves the sheet
		else if (!filter && /^[1-9]$/.test(e.key) && shown[Number(e.key) - 1]) { e.preventDefault(); list.querySelectorAll('.optc')[Number(e.key) - 1]?.click(); }
		else if (onBack && (e.key === 'Backspace' || e.key === 'ArrowLeft') && (!q || !q.value)) { e.preventDefault(); onBack(); }
		// a list with no filter box: a letter is the start of what you meant to type in the NEXT step
		else if (onType && !filter && e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); onType(e.key); }
	};
	(q || list).addEventListener('keydown', keys);
	q?.addEventListener('input', (e) => { ask(); paint(true); if (onMiss && !real && !e.isComposing && /\S\s/.test(q.value) && !pathy(q.value.trim())) onMiss(q.value); });
	const hint = h('div', { class: 'sub khint' }, ['↑↓ choose', `Enter ${enter}`, complete ? 'Tab completes a folder' : null, !filter ? '1–9 pick' : null, onType ? 'or just start typing a quick thought' : null, hintExtra, onBack ? '⌫ back' : null, 'Esc close'].filter(Boolean).join(' · '));
	openSheet(h('div', { class: 'keylist' + (cls ? ' ' + cls : '') }, h('h2', null, title), head, q, list, fine ? hint : null));
	if (q && initial) q.value = initial;
	if (q && initial) ask();
	paint(); requestAnimationFrame(() => { (q || list).focus(); if (q && initial) q.setSelectionRange(q.value.length, q.value.length); });
}
