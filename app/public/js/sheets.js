// The sheet framework: openSheet / closeSheet (one bottom sheet on a phone, a centred dialog from 900 px), the swipe-down that dismisses it,
// optBtn, keyList (the keyboard list, loaded on first use from js/keylist.js) and radioList (the arrow-key radio list). Moved verbatim out of app.js
// (Stage 5 of the architecture roadmap, 2026-11-27) like settings.js and viewer.js: pure helpers come from core.js, the few app-level pieces
// it needs are handed in by app.js (ctx), and initSheets() hands back what every other module takes through its own ctx. The sheet's state
// (who opened it, the element to refocus, the opening count a swipe's delayed close belongs to) lives here; the others read it through `SH`
// (SH.owner, SH.gen), never copied. The Esc key and the scrim click stay in app.js beside the other global key handlers.
import { h, $, toast } from '/js/core.js';
import { icon } from '/js/icons.js';
import { swipeClose, atTop } from '/js/swipe-away.js';
/* A menu row that discloses its details (Ben 2026-12-10, the chat's settings: "discrete concise menu listings to disclose more"):
   an icon, a short label, a one-line state and a chevron; a tap, click, Enter or Space opens its body under it (aria-expanded), again
   closes it. Rows sit in a .mlist (one bordered group, design guide 9: menus). body() is built on opening and again on refresh() while
   open; set(state) changes the state line. Nothing happens at load. */
export function discloseRow({ id = null, ico = null, label, state = '', body, onToggle = null, title = null }) {
	const st = h('span', { class: 'mstate' }, state), box = h('div', { class: 'mbody', hidden: true, id: id ? id + '-body' : null });
	const btn = h('button', { class: 'mrow', type: 'button', id, title, 'aria-expanded': 'false', 'aria-controls': box.id }, ico || h('span', { class: 'ico' }), h('b', null, label), st, h('span', { class: 'mchev' }, icon('chevRight', 16)));
	const el = h('div', { class: 'mitem' }, btn, box);
	const fill = () => { const b = body(); box.replaceChildren(...[].concat(b ?? []).filter((x) => x != null)); };
	const open = (on) => { btn.setAttribute('aria-expanded', String(on)); el.classList.toggle('open', on); box.hidden = !on; if (on) fill(); else box.replaceChildren(); onToggle?.(on); };
	btn.addEventListener('click', () => open(box.hidden));
	return { el, btn, box, open, isOpen: () => !box.hidden, set: (s) => { st.textContent = s; }, refresh: () => { if (!box.hidden) fill(); } };
}
export function initSheets(ctx) {
const { $app, fine, checkVersion, restoreFocus } = ctx;
$('sheet')?.addEventListener('keydown', wrapTab);
let sheetOwner = null, sheetReturn = null, sheetGen = 0, unswipe = null; // unswipe: swipeClose's reset (below) // sheetGen: which opening a swipe's delayed close belongs to
function openSheet(node, owner = null) {
	const sh = $('sheet'); sheetOwner = owner; sheetReturn = document.activeElement; sheetGen++; unswipe?.(); sh.classList.remove('dragging');
	sh.replaceChildren(h('button', { class: 'sheet-close', type: 'button', 'aria-label': 'Close', onclick: closeSheet }, icon('close')), node);
	sh.hidden = false; $('sheet-scrim').hidden = false; sh.scrollTop = 0; $app.inert = true;
	sh.focus({ preventScroll: true });
	// named by its heading (2026-12-14, Ben's task board: keyboard everywhere), and focus lands inside it when no sheet took it itself
	const hd = node.querySelector?.('h2'); if (hd) { hd.id ||= `sheet-h-${sheetGen}`; sh.setAttribute('aria-labelledby', hd.id); } else sh.removeAttribute('aria-labelledby');
	const gen = sheetGen;
	requestAnimationFrame(() => requestAnimationFrame(() => {
		if (!fine || gen !== sheetGen || sh.hidden || document.activeElement !== sh) return; // never on a touch screen: a text box there raises the keyboard
		const vis = (x) => x.getClientRects().length && !x.closest('[hidden], [inert]');
		const f = ['[autofocus]', 'input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled])', '[role=listbox], [role=radio][tabindex="0"]', 'button:not(.sheet-close):not(.danger):not(.no):not([disabled])'].map((q) => [...sh.querySelectorAll(q)].find(vis)).find(Boolean); // a field before a list before a button; never a destructive one
		f?.focus({ preventScroll: true });
	}));
}
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
function wrapTab(e) { // Tab at the last (Shift+Tab at the first) control of the open sheet wraps round, like js/confirm.js
	if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
	const sh = $('sheet'), set = [...sh.querySelectorAll(FOCUSABLE)].filter((x) => x.getClientRects().length && !x.closest('[hidden], [inert]')); if (!set.length) return;
	const a = document.activeElement, first = set[0], last = set.at(-1);
	if (e.shiftKey && (a === first || a === sh)) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
}
function closeSheet() { if ($('sheet').hidden) return; $('sheet').hidden = true; $('sheet').style.translate = ''; $('sheet-scrim').hidden = true; $app.inert = false; sheetOwner = null; const back = sheetReturn; sheetReturn = null; back?.focus?.({ preventScroll: true }); restoreFocus({ take: true }); checkVersion(); } // closing returns focus to the opener, then (desktop) on to the message box unless the opener was a text field
// Swipe down to dismiss (Sean, 2026-10-13: the grab handle promised it and only ✕ worked). Ben, 2026-11-17: "work more reliably so I
// don't have to grab the handle, and scrolling past the top swipes it away": the drag starts the moment the finger moves DOWN while
// everything under it is scrolled to the top, wherever on the sheet and however far into the touch. Since 2026-12-05 the gesture lives
// in js/swipe-away.js (swipeClose, shared with the file viewer) and works at every width (the desktop's centred dialog too) and with a
// trackpad's two-finger pull down from the top (Ben, task board).
{
	const sh = $('sheet');
	unswipe = swipeClose(sh, { on: () => true, down: (t) => atTop(t, sh), close: closeSheet, gen: () => sheetGen, moving: (on) => sh.classList.toggle('dragging', on) });
}
const optBtn = (on, title, desc, onclick) => h('button', { class: 'opt' + (on ? ' on' : ''), type: 'button', onclick }, h('span', { class: 'ol' }, h('b', null, title), desc ? h('span', null, desc) : null));

/* keyList lives in js/keylist.js and is loaded the first time a list opens (2026-11-30: with fuzzy matching and path completion it had
   grown, and every page boot parsed it; the perf check's warm-reload DOMContentLoaded went over). Same arguments; the sheet opens a
   moment later on the very first use, then at once (the module is cached). */
let keyListMod = null;
function keyList(opts) {
	keyListMod ||= import('/js/keylist.js');
	return keyListMod.then((m) => m.keyList(opts, { openSheet, fine })).catch((e) => { keyListMod = null; console.error('keyList', e); toast('Could not open that list. Try again.'); });
}

/* compact radio list, arrow-key navigable (Ben, 2026-11-16): one line per option, ↑↓ move focus, Enter/Space picks */
function radioList(label, items, onPick) {
	const btn = (it) => h('button', { class: 'optc' + (it.on ? ' on' : ''), type: 'button', role: 'radio', 'data-value': it.value, 'aria-checked': String(Boolean(it.on)), tabindex: it.on ? '0' : '-1', title: it.desc || '', onclick: () => onPick(it) },
		h('span', { class: 'rd' }), h('b', null, it.name), it.desc ? h('span', { class: 'od' }, it.desc) : null);
	const main = items.filter((it) => !it.older), older = items.filter((it) => it.older);
	const box = h('div', { class: 'optlist', role: 'radiogroup', 'aria-label': label },
		main.map(btn),
		older.length ? h('details', { class: 'older', open: older.some((it) => it.on) || null }, h('summary', null, `Older models (${older.length})`), older.map(btn)) : null);
	if (!items.some((it) => it.on)) box.querySelector('.optc')?.setAttribute('tabindex', '0');
	box.addEventListener('keydown', (e) => {
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
		const all = [...box.querySelectorAll('.optc')].filter((b) => !b.closest('details:not([open])')); // skip the folded older ones
		const i = all.indexOf(document.activeElement); if (i < 0) return;
		e.preventDefault();
		const to = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
		all.forEach((b) => b.setAttribute('tabindex', '-1')); all[to].setAttribute('tabindex', '0'); all[to].focus();
	});
	return box;
}
return { openSheet, closeSheet, optBtn, keyList, radioList, SH: { get owner() { return sheetOwner; }, get gen() { return sheetGen; } } };
}
