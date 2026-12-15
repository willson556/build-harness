// Keyboard helpers shared by every shortcut handler, so the keys behave the same on Windows, Mac and Linux in Chrome, Firefox and
// Safari (Ben's task board, 2026-12-13: "Windows compatibility ... modifier keys, Ctrl vs Cmd, IME, layouts, key repeat"). Spec:
// docs/features/sidebar-and-keyboard.md "Every platform and layout". Nothing runs at load: initImeGuard() is called from app.js.
//
// - isMac(): a Mac or an iPad/iPhone with a keyboard. Decides ⌘ vs Ctrl and the symbols the labels use.
// - composing(e): an IME (Japanese, Chinese, Korean, dead-key accents on some systems) owns this key. Chrome and Firefox say so with
//   e.isComposing; Safari sends the Enter that ends a composition AFTER compositionend, with isComposing false and keyCode 229, so a
//   bare isComposing check sent the half-typed message there.
// - letter(e, 'F'): the letter shortcut by the character the key types, so Ctrl+M on AZERTY or Dvorak is the key labelled M
//   (e.code is the QWERTY position: on AZERTY KeyM is the comma key). Only when the key types no ASCII character (Russian, Greek,
//   a Mac's ⌥ symbols like ø, a dead key) does the position decide, so those layouts keep working too.
// - layoutChar(e): on a Mac, ⌥ is how many layouts type ASCII characters ([ ] { } | @ ~ on German, French, Swiss...). In a text
//   field, an ⌥ key that types one of those is the person typing, not a shortcut (⌥5 is [ on a German Mac). US ⌥ keys type
//   non-ASCII symbols (¡ ™ ø), so ⌥1-9, ⌥N, ⌥O keep working there. Windows' AltGr arrives as Ctrl+Alt, which every Ctrl shortcut
//   already refuses (they all check !altKey).
// - labels(): ⌃ ⌥ ⌘ ⇧ on a Mac, Ctrl+ Alt+ Shift+ elsewhere (Windows and Linux keyboards print the words, not the symbols).
let mac = null;
export const isMac = () => (mac ??= /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
export const composing = (e) => Boolean(e.isComposing || (e.keyCode === 229 && e.key === 'Enter')); // only Enter for 229: Android keyboards send 229 for ordinary keys
const ascii = (k) => typeof k === 'string' && k.length === 1 && k.charCodeAt(0) > 32 && k.charCodeAt(0) < 127;
export function letter(e, L) {
	return ascii(e.key) ? e.key.toLowerCase() === L.toLowerCase() : e.code === 'Key' + L.toUpperCase();
}
const field = (t) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName));
export function layoutChar(e) {
	return isMac() && e.altKey && !e.ctrlKey && !e.metaKey && ascii(e.key) && !/^[0-9a-z]$/i.test(e.key) && field(e.target);
}
export function labels() {
	const m = isMac();
	return { MAC: m, CTRL: m ? '⌃' : 'Ctrl+', ALT: m ? '⌥' : 'Alt+', CMD: m ? '⌘' : 'Ctrl+', SHIFT: m ? '⇧' : 'Shift+' };
}
// kl('⌃⇧S') → 'Ctrl+Shift+S' off a Mac, unchanged on one: for labels, tooltips and toasts written with the Mac symbols
export function kl(s) {
	if (isMac()) return s;
	return String(s).replace(/[⌃⌘]\/[⌃⌘]/g, '⌃').replace(/[⌃⌘]-click/g, 'Ctrl+click').replace(/⌃/g, 'Ctrl+').replace(/⌘/g, 'Ctrl+').replace(/⌥/g, 'Alt+').replace(/⇧/g, 'Shift+').replace(/↵/g, 'Enter');
}
// One capture listener on the window, registered first thing in app.js (before every init's handlers; listeners a module adds at its
// own import time, like the viewer's Esc, come earlier and check composing() themselves): while an IME composes, no build shortcut and
// no Enter-to-send sees the key at all (the IME still gets it: only propagation stops, not the default). Ctrl/⌘ chords pass: some IMEs
// report every key as 229 / 'Process' in a non-English mode, and letter() finds those by position. The terminal and desktop frames are
// documents of their own and keep their keys.
export function initImeGuard() {
	addEventListener('keydown', (e) => { if (composing(e) && !e.ctrlKey && !e.metaKey) e.stopImmediatePropagation(); }, true);
}
