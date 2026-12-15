// A sidebar row's menu from the keyboard (Ben's task board, 2026-12-11: "add a keyboard shortcut for when a chat is selected from key
// navigation in sidebar to open the same right click menu"). With a chat row focused in the list (← from the message box, then ↑↓),
// ⌥Enter (Alt+Enter; MENU_KEY), Shift+F10 or the menu key opens rowMenu(), the menu a right-click or a phone's press-and-hold
// opens. A Mac has no menu key, hence ⌥Enter (Ben's pick of Space, Shift+Enter and ⌥Enter). Chrome off a Mac also fires contextmenu for Shift+F10 and the menu key: sidebar.js's contextmenu listener skips
// one that comes within a second of a keyboard open (RG.kbMenu), so the menu is not opened twice. Out of sidebar.js, which may not grow.
// Esc (or a pick that leaves the row) puts the focus back on the row, not in the message box. Nothing runs at load: initRowMenuKey(ctx)
// adds a keydown listener on #sessions and a capture contextmenu one on document.
import { $ } from '/js/core.js';
export const MENU_KEY = (e) => e.key === 'Enter' && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey; // ⌥Enter / Alt+Enter (Ben's pick, 2026-12-11), beside ⌃/⌘Enter's pop-out; Enter and Space still open the chat
export function initRowMenuKey({ RG, rowMenu, headMenu }) { // headMenu: the same keys on a section or project header open its menu (2026-12-14, keyboard everywhere)
	const box = $('sessions');
	const rowOf = (e) => { const row = e.target.closest?.('.srow'); return row && row._s ? row : null; };
	// the menu closed, its sheet hands the focus back to the row: it stays there (js/focus.js leaves a [data-keep-focus] element alone)
	// instead of going on to the message box, so ↑↓ go on through the list; leaving the row after that ends it
	const keep = (row) => {
		const sh = $('sheet'); row.dataset.keepFocus = '1';
		if (!row._keepOn) { row._keepOn = true; row.addEventListener('focusout', () => { if (sh.hidden) delete row.dataset.keepFocus; }); } // leaving the row, not for its menu
		let done = false;
		const mo = new MutationObserver(() => {
			if (!sh.hidden || done) return;
			// two frames after the menu (and any sheet a pick opened from it) is closed: closeSheet's focus return and js/focus.js's
			// restoreFocus have run. Focus anywhere but the row (a pick that moved it): the mark goes now; on the row, when the focus leaves it
			requestAnimationFrame(() => requestAnimationFrame(() => {
				if (!sh.hidden || done) return; done = true; mo.disconnect();
				if (document.activeElement !== row) delete row.dataset.keepFocus;
			}));
		});
		mo.observe(sh, { attributes: true, attributeFilter: ['hidden'] });
	};
	box.addEventListener('keydown', (e) => {
		const row = rowOf(e), hd = !row && headMenu && e.target.closest?.('.secthead, .projhead'); if ((!row && !hd) || e.isComposing || e.ctrlKey || e.metaKey) return;
		if (!MENU_KEY(e) && (e.altKey || !(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)))) return;
		if (hd) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) { RG.kbMenu = Date.now(); keep(hd); headMenu(hd); } return; }
		e.preventDefault(); e.stopPropagation();
		if (!e.repeat) { RG.kbMenu = Date.now(); keep(row); rowMenu(row._s); }
	});
	// the contextmenu that Shift+F10 / the menu key fire after their keydown lands on whatever has the focus by then (Firefox: the menu
	// just opened), where nothing cancels it and the browser's own menu would open over ours: cancel it anywhere for a second
	document.addEventListener('contextmenu', (e) => { if (Date.now() - (RG.kbMenu || 0) < 1000) e.preventDefault(); }, true);
}
