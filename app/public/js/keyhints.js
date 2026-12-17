// Number hints on the sidebar's identicons while Control is held (Ben, 2026-11-30, task board: "Holding control should show number
// hot keys hints after 1.2 seconds over the identicons"). ⌃1-9 opens the Nth chat of the list as drawn (S.visible, see the keyboard
// map in app.js); holding Control alone for HOLD_MS puts 1-9 over the first nine rows' identicons (`.ident[data-key]`, drawn in
// app.css), and they stay while Control is down, so ⌃3 then ⌃5 can be read off as he goes. A key other than Control before the
// time is up (⌃F, ⌃N, …) cancels it, so ordinary shortcuts never flash the hints; once shown, ⌃digits and ⌃↑↓ keep them and any
// other key hides them. Letting go of Control, a click, leaving the window, an open sheet or a popped-out window (which holds one
// chat, ⌃digits do nothing there) hides or skips them. A feed repaint rebuilds rows, so while shown a MutationObserver on the list
// puts the numbers back on the new rows. Wired from app.js; nothing runs at load.
// Since 2026-12-16 (Ben's task board: Ctrl+Shift+number, "make the shortcut numbers visible on the rows (a discreet hint while the
// modifier is held)"; Control on a Mac too) the same numbers show while ⌃⇧ is held: the chord js/shortcuts.js reads.
import { $ } from '/js/core.js';
export const HOLD_MS = 500; // was 1200 (Ben, 2026-11-30: "change it to .5")
export function initKeyHints({ S, POPOUT }) {
	if (POPOUT) return; // one chat, no list, no ⌃1-9 or ⌃⇧1-9
	let timer = 0, shown = false, mo = null, raf = 0;
	const list = () => $('sessions');
	function paint() {
		raf = 0;
		const box = list(); if (!box) return;
		for (const el of box.querySelectorAll('.ident[data-key]')) el.removeAttribute('data-key');
		const rows = new Map([...box.querySelectorAll('.srow[data-id]')].map((r) => [r.dataset.id, r]));
		(S.visible || []).slice(0, 9).forEach((s, i) => rows.get(s?.id)?.querySelector('.ident')?.setAttribute('data-key', String(i + 1)));
	}
	// a working chat's living mark redraws inside .ident every frame: those records are not a repaint of the list
	function show() {
		timer = 0;
		if (!$('sheet').hidden || document.hidden) return;
		shown = true; list()?.classList.add('keyhints'); paint();
		if (!mo && list()) { mo = new MutationObserver((recs) => { if (shown && !raf && recs.some((r) => !r.target.closest?.('.ident'))) raf = requestAnimationFrame(paint); }); mo.observe(list(), { childList: true, subtree: true }); }
	}
	function hide() {
		clearTimeout(timer); timer = 0;
		if (!shown) return;
		shown = false; mo?.disconnect(); mo = null; cancelAnimationFrame(raf); raf = 0;
		const box = list(); box?.classList.remove('keyhints');
		for (const el of box?.querySelectorAll('.ident[data-key]') || []) el.removeAttribute('data-key');
	}
	// the held chords that show the numbers: ⌃ alone and ⌃⇧
	const held = (e) => e.ctrlKey && !e.metaKey && !e.altKey;
	const MODS = new Set(['Control', 'Shift']);
	addEventListener('keydown', (e) => {
		if (MODS.has(e.key)) {
			if (e.repeat || timer || shown || !held(e)) return;
			timer = setTimeout(show, HOLD_MS);
			return;
		}
		if (timer) { clearTimeout(timer); timer = 0; } // a ⌃ / ⌃⇧ shortcut, not a hold
		if (shown && !(held(e) && (/^Digit[1-9]$/.test(e.code) || (!e.shiftKey && (e.code === 'ArrowUp' || e.code === 'ArrowDown'))))) hide();
	}, true);
	addEventListener('keyup', (e) => { if (!held(e)) hide(); }, true); // letting go of Shift with ⌃ still down keeps them: ⌃ alone shows them too
	addEventListener('pointerdown', hide, true);
	addEventListener('blur', hide);
	document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); });
}
