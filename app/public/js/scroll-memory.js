// Scroll memory (Ben, 2026-11-25): each chat keeps its scroll spot, saved on leaving and put back at the cached draw and at `caughtup`.
// Moved verbatim out of app.js (wave 3): `R` and `stuck` are reached as `app.R` and `app.stuck`; loadOlder comes from initSession (a wrapper),
// convoOn from initConvo. The init's argument is `wiring`, not `ctx` as in the other modules: spRestore has a local `ctx` of its own (the
// lines kept in view above a first new block), and with that name the moved code would shadow the init's argument.
import { smooth } from '/js/core.js'; import { isMac } from '/js/keys.js';
export function initScrollMemory(wiring) {
const { app, S, $log, nearBottom, revealLog, scrollDown, paintJump, glowJump, convoOn, loadOlder, chatShown } = wiring;
/* Each chat keeps its scroll spot (Ben, 2026-11-25, task board: "chats should resume at the same scroll spot when I switch away and
   back, not jump to the bottom"). Every open went to the end: openSession() set `stuck` and both the cached draw and `caughtup` called
   scrollDown(true), and nothing remembered where he was. Now leaving a chat (another chat, home, a reload or hiding the page) saves
   either "at the end" or the first block on screen as an anchor: its `data-at` (the server's event time, the same on every draw of
   that event) and how far it sat from the top. A scrollTop would not do: the page only draws the latest stretch, so what is above
   changes between visits. Coming back, the cached copy and then `caughtup` put that block back at the same height (loading older
   stretches first when it is further up than what was drawn, showing the chat from the top of what is drawn meanwhile), and hold it there while pictures and fonts settle, until he scrolls.
   New messages while away: scrolled up, the spot is kept and ↓ glows; left at the end, the chat opens at the first new block (near
   the top, a little of what he had read above it), or simply at the end when all that is new fits on screen (SP_NEW_AT_END = true
   would always go to the end). Kept per browser (localStorage `scroll-pos`, 80 chats). */
const SP = { map: new Map(), KEY: 'scroll-pos', MAX: 80, want: null, wantId: '', quiet: 0, hold: null };
const SP_NEW_AT_END = false;
try { for (const [k, v] of JSON.parse(localStorage.getItem(SP.KEY) || '[]')) if (k && v) SP.map.set(k, v); } catch {}
const spShown = (el) => el.getClientRects().length > 0;
function spAnchor() { // where the reader is: at the end, or the first block on screen and how far it sits from the top; and the newest event drawn
	const lt = $log.getBoundingClientRect().top; let end = nearBottom(32), a = null, last = 0; // by distance: `stuck` can lag behind a jump made by the page on a touch screen
	for (const el of $log.querySelectorAll('[data-at]')) {
		if (el.closest('.live')) continue; // a streamed reply is stamped with this device's clock, not the server's
		const at = +el.dataset.at || 0; if (at > last) last = at;
		if (!a && !end && spShown(el)) { const r = el.getBoundingClientRect(); if (r.bottom > lt + 1) a = { at, off: Math.round(r.top - lt) }; }
	}
	return { end: end || !a, at: a?.at || 0, off: a?.off || 0, last, t: Date.now() };
}
function spSave() {
	const id = S.current;
	if (!id || !S.shown || !app.R || app.R.catching || app.R.target || $log.classList.contains('loading') || !$log.clientHeight || SP.wantId === id && SP.want) return; // not settled yet: keep what was saved before
	SP.map.delete(id); SP.map.set(id, spAnchor());
	while (SP.map.size > SP.MAX) SP.map.delete(SP.map.keys().next().value);
	try { localStorage.setItem(SP.KEY, JSON.stringify([...SP.map])); } catch {}
}
function spFind(at) { // the drawn block for that time: the same event, else the nearest one within a minute (a rebuilt log may differ by a few ms)
	for (const el of $log.querySelectorAll(`[data-at="${at}"]`)) if (spShown(el)) return el;
	let best = null, d = 60_001;
	for (const el of $log.querySelectorAll('[data-at]')) { if (el.closest('.live') || !spShown(el)) continue; const x = Math.abs(+el.dataset.at - at); if (x < d) { d = x; best = el; } }
	return best;
}
function spOldest() { for (const el of $log.querySelectorAll('[data-at]')) if (!el.closest('.live') && spShown(el)) return +el.dataset.at; return Infinity; }
function spFirstNew(last) { for (const el of $log.querySelectorAll('[data-at]')) if (spShown(el) && (el.closest('.live') || +el.dataset.at > last)) return el; return null; }
function spPlace(el, off) {
	app.stuck = false; SP.quiet = SP.placedAt = performance.now(); // a spot within 32 px of the end must not re-stick from the scroll event this causes
	$log.scrollTop += el.getBoundingClientRect().top - $log.getBoundingClientRect().top - off;
	paintJump();
	// pictures, the web font and late step text still change heights above it for a moment: keep the block where it was put
	const hold = (SP.hold = { el, off, id: S.current, t: performance.now() });
	const tick = () => {
		if (SP.hold !== hold) return;
		if (S.current !== hold.id || app.stuck || (S.scrollAt || 0) > hold.t || performance.now() - hold.t > 2500 || !el.isConnected) { SP.hold = null; return; }
		const dy = el.getBoundingClientRect().top - $log.getBoundingClientRect().top - off;
		if (Math.abs(dy) > 1) { $log.scrollTop += dy; SP.quiet = performance.now(); }
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}
for (const t of ['keydown', 'pointerdown']) document.addEventListener(t, () => { SP.hold = null; SP.quiet = 0; }, true); // his own keys or clicks take over
const spMoved = () => SP.placedAt > 0 && (S.scrollAt || 0) > SP.placedAt; // he scrolled since the cached copy was placed (typing in the box or a click does not count)
/* Called with the cached copy drawn (final = false) and at `caughtup` (final = true). Answers true when it placed the view (and showed
   it, or will once older stretches are in); false = the caller goes to the end as before. */
function spRestore(final) {
	const p = SP.want, id = S.current; if (!p || SP.wantId !== id) return false;
	if (final && convoOn(S.status)) { SP.want = null; SP.quiet = 0; return false; } // a spoken conversation follows the end
	if (final && spMoved()) { // he took over after the cached copy was shown: leave the view to him, following the end if that is where he went
		SP.want = null; SP.quiet = 0; revealLog();
		if (nearBottom(32)) scrollDown(true); else { paintJump(); if (spFirstNew(p.last)) glowJump(); }
		return true;
	}
	if (p.end) {
		if (!final) { app.stuck = false; SP.quiet = SP.placedAt = performance.now(); $log.scrollTop = $log.scrollHeight; paintJump(); revealLog(); return true; } // the old end until the rest is in
		SP.want = null; SP.quiet = 0;
		const n = SP_NEW_AT_END ? null : spFirstNew(p.last); if (!n) return false;
		const top = n.getBoundingClientRect().top - $log.getBoundingClientRect().top + $log.scrollTop, ctx = Math.min(56, $log.clientHeight * 0.12);
		if ($log.scrollHeight - top + ctx <= $log.clientHeight) return false; // what is new fits: the end, following as before
		spPlace(n, ctx); revealLog(); glowJump(); return true;
	}
	const el = spFind(p.at);
	if (el) { spPlace(el, p.off); revealLog(); if (final) { SP.want = null; if (spFirstNew(p.last)) glowJump(); } return true; }
	if (!final) { // further up than the cached copy reaches: show the copy from its top ("Loading earlier messages…") until caughtup can fetch the rest
		if (spOldest() > p.at) { app.stuck = false; SP.quiet = SP.placedAt = performance.now(); $log.scrollTop = 0; paintJump(); revealLog(); }
		return true;
	}
	if (S.older && spOldest() > p.at) { app.stuck = false; SP.quiet = performance.now(); $log.scrollTop = 0; paintJump(); revealLog(); spDig(id, p); return true; }
	SP.want = null; return false; // gone (rewound away, or older than the server keeps): the end
}
async function spDig(id, p) { // shown meanwhile at the top of what is drawn; older stretches keep the lines under the reader in place
	const until = Date.now() + 10_000, t0 = performance.now();
	while (S.current === id && S.older && spOldest() > p.at && Date.now() < until) {
		while (S.olderBusy || app.R?.catching || Date.now() < (S.olderWait || 0)) { await new Promise((r) => setTimeout(r, 50)); if (S.current !== id || Date.now() > until) break; }
		if (S.current !== id) return; const before = S.older; await loadOlder(); if (S.older === before) await new Promise((r) => setTimeout(r, 100));
	}
	if (S.current !== id || SP.want !== p) return;
	SP.want = null; if ((S.scrollAt || 0) > t0 || app.stuck) return; // he scrolled meanwhile (or went to the end): leave him there
	const el = spFind(p.at);
	if (el && spOldest() <= p.at + 60_000) { spPlace(el, p.off); if (spFirstNew(p.last)) glowJump(); } else scrollDown(true);
}

/* ⇧↑ / ⇧↓ scroll the transcript a little at a time (Ben, 2026-11-30, task board: "shift up and down should allow for fine scrolling
   through transcript"); plain ↑↓ at the message box's edge snap from one of his messages to the next. From the message box only while the
   selection cannot grow that way (an empty box, or the selection already at that end), so ⇧↑/⇧↓ still select text; from anywhere else
   that is not a text field (body, the transcript), only from the page itself or the transcript, unless something there already used the key. Held down, it keeps going. */
const FINE_PX = 48, fine = { to: null, at: 0 };
function fineKey(e, input) {
	// ⌘↓ goes to the end of the chat and follows it again, like the ↓ button (Ben's task board, 2026-11-30: "cmd down should scroll to the
	// bottom of the chat"); Ctrl+End on Windows/Linux, where Win+↓ is the system's and ⌘ does not exist). In the message box the cursor still moves to the end of the text as well (not prevented).
	if ((isMac() ? e.key === 'ArrowDown' && e.metaKey && !e.ctrlKey : e.key === 'End' && e.ctrlKey && !e.metaKey) && !e.shiftKey && !e.altKey && !e.isComposing && !e.defaultPrevented && S.current && chatShown()) {
		const f = document.activeElement; if (!input && f && f !== document.body && !$log.contains(f)) return false;
		if (input && !isMac() && input.selectionEnd !== input.value.length) return false; // Ctrl+End while editing a draft is the caret's; from the end of the text it goes on to the chat's end
		if (!input) e.preventDefault(); scrollDown(true); return true;
	}
	if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.defaultPrevented) return false;
	if (!S.current || !chatShown()) return false;
	const up = e.key === 'ArrowUp';
	const fe = document.activeElement; if (!input && fe && fe !== document.body && !$log.contains(fe)) return false; // not from the file viewer, the drawer or a button elsewhere
	if (input) { const a = input.selectionStart, b = input.selectionEnd, n = input.value.length, back = input.selectionDirection === 'backward'; if (up ? !(a === 0 && (a === b || back)) : !(b === n && (a === b || !back))) return false; }
	const max = $log.scrollHeight - $log.clientHeight, cur = fine.to != null && performance.now() - fine.at < 250 ? fine.to : $log.scrollTop; // a quick next press counts from where the last is heading
	const to = Math.max(0, Math.min(max, cur + (up ? -FINE_PX : FINE_PX)));
	if (Math.abs(to - $log.scrollTop) < 1 && Math.abs(to - cur) < 1) return false; // nothing to scroll (a short chat, or already at that end): leave following alone
	e.preventDefault(); S.scrollAt = performance.now(); // his own scrolling: a held restored spot lets go
	if (up) app.stuck = false;
	$log.scrollTo({ top: to, behavior: e.repeat || (up && nearBottom(40)) ? 'auto' : smooth() }); fine.to = to; // up from the end: at once, since a glide's first frames, still near the end, would set it following again
	fine.at = performance.now();
	paintJump(); return true;
}

return { SP, spAnchor, spSave, spFind, spOldest, spFirstNew, spPlace, spMoved, spRestore, spDig, fineKey };
}
