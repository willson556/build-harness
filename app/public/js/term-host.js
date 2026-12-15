// Terminal host of the page (#/term): the TM state, showTerm() and the frame's messages and shortcut. The terminal itself is the
// separate page /terminal/ (xterm.js) that this puts in a frame. Moved verbatim out of app.js (Stage 5 of the architecture roadmap,
// 2026-11-26); openTermHere(), which also switches the other views off, stays in app.js and is handed in.
import { h, $ } from '/js/core.js';
export function initTerm(ctx) {
const { $app, S, go, focusBox, syncViewSel, loadSessions, openTermHere } = ctx;
/* ---------- terminal (Ben, 2026-11-18: "add a terminal tunnel to build"; server: lib/term.mjs) ----------
   #/term replaces the chat pane like the board and jobs, with /terminal/ framed in it: xterm.js on tmux sessions that outlive
   build's restarts. A frame of its own so the shell gets every key (⌃B, ⌃R, Esc…) and none of build's shortcuts fire there.
   The frame is made on first open and kept, so leaving and coming back does not re-attach. ⌃` toggles it from anywhere;
   "Terminal" in a chat's settings opens a new one in that chat's folder and account. */
const TM = { on: false, last: null, frame: null };
function showTerm(on, opts = {}) {
	const fresh = !!(opts.session || opts.fresh || opts.tunnel || opts.desktop); // start a new terminal (in that chat's folder and account, or home; or a tunnel machine's shell; or a shell pointed at a desktop)
	if (on === TM.on && !fresh) { if (on) TM.frame?.focus(); return; }
	TM.on = on;
	$('termview').hidden = !on; $app.classList.toggle('terming', on); $('open-term').classList.toggle('on', on); syncViewSel();
	if (on) {
		TM.last = S.current || TM.last; $app.classList.remove('drawer-open');
		if (!TM.frame) {
			const q = new URLSearchParams({ embed: '1' }); if (fresh) q.set('new', '1'); if (opts.session) q.set('session', opts.session); if (opts.tunnel) q.set('tunnel', opts.tunnel); if (opts.desktop) q.set('desktop', opts.desktop);
			TM.frame = h('iframe', { src: `/terminal/?${q}`, title: 'Terminal', allow: 'clipboard-write' });
			$('termview').append(TM.frame);
		} else TM.frame.contentWindow?.postMessage(fresh ? { t: 'term', a: 'new', session: opts.session, tunnel: opts.tunnel, desktop: opts.desktop } : { t: 'term', a: 'show' }, location.origin); // 'new' also un-hides
		setTimeout(() => { TM.frame?.focus(); TM.frame?.contentWindow?.postMessage({ t: 'term', a: 'focus' }, location.origin); }, 30);
	} else { TM.frame?.contentWindow?.postMessage({ t: 'term', a: 'hide' }, location.origin); focusBox(); }
}
const termBack = () => go(TM.last ? `#/s/${TM.last}` : '#/');
$('open-term').addEventListener('click', () => (TM.on ? termBack() : go('#/term')));
addEventListener('message', (e) => {
	if (e.origin !== location.origin || !TM.frame || e.source !== TM.frame.contentWindow || e.data?.t !== 'term') return;
	if (e.data.a === 'close') termBack();
	if (e.data.a === 'menu') { $app.classList.add('drawer-open'); loadSessions(); }
});
// ⌃` toggles the terminal; ⌃⇧` opens a new terminal tab (Ben, 2026-11-25), in the open chat's folder and account (from the
// board, jobs or no chat: home). Inside the terminal both are handled by the frame (terminal/term.js), so they never reach here.
addEventListener('keydown', (e) => {
	if (e.code !== 'Backquote' || !e.ctrlKey || e.metaKey || e.altKey || !$('sheet').hidden) return;
	e.preventDefault(); if (e.repeat) return; // held down, it would flip back and forth
	if (e.shiftKey) { if (TM.on) TM.frame?.contentWindow?.postMessage({ t: 'term', a: 'tab' }, location.origin); else openTermHere(S.current); } // already in the terminal (focus on the app around it): as its + button
	else TM.on ? termBack() : go('#/term');
}, true);
return { TM, showTerm, termBack };
}
