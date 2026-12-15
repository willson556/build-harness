// View history: ⌘← back, ⌘→ forward through the views this tab has shown (Ben, 2026-11-30, task board: "ctrl-left and right should
// navigate through view history", then "actually should be command left right"; Windows and Linux have no ⌘ and Win+arrows belong to
// the system, so there it is Ctrl+← Ctrl+→). In a text field with text in it the keys stay the caret's (line start/end on a Mac, word
// steps elsewhere); an empty field, the list or the page steps. A sheet keeps its keys; the terminal and desktop frames get no page
// keys at all; a popped-out window holds one chat and does nothing. The page moves between views with replaceState (go(): one browser history entry per chat made
// iOS's edge swipe walk back through chats), so the browser keeps no history of them; this list does. A view is a route: a chat
// (#/s/<id>), home (#/), the board, jobs, the terminal, agents, a desktop, a file opened by its own route. The file viewer over a
// chat is not a view (it has Alt+← for its own files): a step to another chat shows that chat's viewer (each chat keeps its own,
// js/viewer-split.js); the other views hide it, as their own buttons do, and it is back with its chat. Like a browser: a new view after stepping
// back drops the forward part; the same view twice in a row is one entry; at most MAX entries. Kept per tab in sessionStorage
// (`viewHistory`), so a reload or a deploy's self-reload keeps it. A step whose view sends the page somewhere else (a chat that
// is gone, a desktop that names its number) puts where it landed in that entry's place. Wired from app.js: route() and openTermHere() call note(), the keyboard
// listener below steps; nothing runs at load.
import { $ } from '/js/core.js';
const KEY = 'viewHistory', MAX = 100;
const norm = (h) => (!h || h === '#' ? '#/' : h);
export function initViewHistory({ go, toast, POPOUT }) {
	let list = [], at = -1, stepping = false;
	try {
		const v = JSON.parse(sessionStorage.getItem(KEY) || 'null');
		if (v && Array.isArray(v.list)) { list = v.list.filter((x) => typeof x === 'string' && x.startsWith('#/')).slice(-MAX); at = Math.min(list.length - 1, Math.max(0, Number(v.at) | 0)); }
	} catch {}
	const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify({ list, at })); } catch {} };
	// the page now shows `hash`; replace: in place of the current entry, not as a new one (a chat found gone sends the page home
	// after its step or click has finished; a desktop frame names its desktop)
	function note(hash, replace = false) {
		hash = norm(hash);
		if (list[at] === hash) return;
		if (stepping || (replace && at >= 0)) { // the stepped-to view went elsewhere: remember where, still one entry per view in a row
			list[at] = hash;
			if (list[at - 1] === hash) { list.splice(at, 1); at--; } else if (list[at + 1] === hash) list.splice(at, 1);
		} else { list.splice(at + 1); list.push(hash); if (list.length > MAX) list.splice(0, list.length - MAX); at = list.length - 1; }
		save();
	}
	// d = -1 back, +1 forward; false when there is nothing that way
	function step(d) {
		const to = at + d;
		if (to < 0 || to >= list.length) { toast(d < 0 ? 'Nothing further back.' : 'Nothing further forward.'); return false; }
		at = to; save();
		stepping = true;
		try { go(list[at]); } finally { stepping = false; }
		return true;
	}
	const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
	addEventListener('keydown', (e) => {
		if ((e.code !== 'ArrowLeft' && e.code !== 'ArrowRight') || e.altKey || e.shiftKey || e.isComposing || POPOUT) return;
		if (MAC ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
		if (!$('sheet').hidden) return;
		const t = e.target, field = t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName));
		if (field && (t.value ?? t.textContent)) return; // the caret's keys while there is text to move through
		e.preventDefault(); if (!e.repeat) step(e.code === 'ArrowRight' ? 1 : -1);
	});
	return { noteView: note, stepView: step };
}
