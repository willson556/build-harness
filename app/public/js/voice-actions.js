/* What a spoken command does on the chat page (voice intents stage 2, 2026-12-08; build's lib/voice-commands.mjs). Loaded by js/convo.js
   on the first voice action, never at boot. Two callers: the conversation bar's frame (voice/voice.js posts 'voice-command' and
   'voice-chip') and the iPhone app (window.buildNative.command(ev), the same events from its own stream).
   - pageAction({action: 'show', what}): files | desktop | board | list | close; ({action: 'search', q}): the sidebar's search (⌃G) with the words.
   - chip({text, heard, decision, undo, ms, session}): a small bar over the composer for the correction window: "Voice: Switching to X."
     with Undo (when the action has one) and Send as message (the words go to Claude instead), POST /api/voice/correct. */
import { h, $, api, toast, fail, goHash } from '/js/core.js';
import { icon } from '/js/icons.js';

const key = (init) => document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
export function pageAction(ev, { go, S }) {
	if (ev.action === 'search') {
		const q = String(ev.q || '').slice(0, 120); if (!q) return;
		key({ key: 'g', code: 'KeyG', ctrlKey: true }); // opens the search box (the drawer on a phone), as ⌃G does
		setTimeout(() => { const sq = $('sq'); if (!sq) return; sq.value = q; sq.dispatchEvent(new Event('input', { bubbles: true })); sq.focus(); }, 60);
		return;
	}
	if (ev.action !== 'show') return;
	const w = ev.what;
	if (w === 'files') { const v = $('viewer'); if (!(v && !v.hidden && v.querySelector('.fdir'))) $('files')?.click(); } // the files pane is the viewer showing .fdir; the button toggles it
	else if (w === 'desktop') { const p = $('deskpill'); if (p && !p.hidden) p.click(); else go('#/desk'); }
	else if (w === 'board') go('#/board');
	else if (w === 'list') { const m = $('menu'); if (m && m.offsetParent) m.click(); else key({ key: 'g', code: 'KeyG', ctrlKey: true }); }
	else if (w === 'close') { if (/^#\/(board|desk)/.test(location.hash) && S.current) go(`#/s/${S.current}`); else key({ key: 'Escape', code: 'Escape' }); }
}
let cur = null;
export function chip(ev, { S, following = () => false }) {
	cur?.el.remove(); clearTimeout(cur?.timer);
	const session = ev.session || S.current, done = () => { cur?.el.remove(); cur = null; };
	// a conversation follows the server's spoken switch on its own (its bar or the iPhone app); with none on this page, go there here (after a beat)
	const act = (how) => api('POST', `/api/voice/correct?session=${session}`, { decision: ev.decision, how }).then((r) => {
		if (!r.done) toast(r.said || 'That can no longer be changed.');
		else if (r.command === 'open' && /^[0-9a-f-]{36}$/i.test(r.id || '') && !following()) { const was = location.hash; setTimeout(() => { if (location.hash === was) goHash(`#/s/${r.id}`); }, 1500); } // no history entry (core.js goHash)
		done();
	}, fail);
	const el = h('div', { class: 'vchip', role: 'status' },
		h('span', { class: 'vchip-t' }, `Voice: ${ev.text || 'done'}`),
		ev.undo ? h('button', { type: 'button', class: 'pill-btn', onclick: () => act('undo') }, 'Undo') : null,
		ev.heard ? h('button', { type: 'button', class: 'pill-btn', title: `Send "${ev.heard}" to Claude instead`, onclick: () => act('message') }, 'Send as message') : null,
		h('button', { type: 'button', class: 'vchip-x', 'aria-label': 'Dismiss', title: 'Dismiss', onclick: done }, icon('close', 16)));
	document.body.append(el);
	cur = { el, timer: setTimeout(done, Math.max(3000, Number(ev.ms) || 20000)) };
}
