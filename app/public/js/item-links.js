// Links to one item of a transcript (Ben, 2026-12-10: "should also allow for deep linking to a specific transcript item both public and
// private links"). Loaded on first use (a deep link opened, or an item's menu): nothing at boot, nothing at load.
//   ref    his message: its uuid; a reply: <uuid>.<n> (the n-th text block of that assistant message, the pin key with a dot); a tool
//          step: its tool use id (toolu_…). Pins key replies as <uuid>:<n>: both forms are read.
//   private link   <origin>/#/s/<chat id>/<ref>   (app.js routeTo: S.deep, then land() once the history is in, js/session.js)
//   public link    <the chat's public link>#<ref> (public/share/share.js lands on it among what the link shows, nothing else)
// land(): finds the item (loading every earlier stretch when it is not drawn yet), opens the turn's fold and the step, scrolls it to the
// middle and flashes it (.pinflash). itemMenu(): the menu of a reply (its ⋯ button, right-click) or a step (right-click, long press):
// Copy message (a reply's text, js/reply-text.js), Copy link, Copy public link, Share public link, and (js/share-items, when loaded) Share
// this reply publicly.
import { api, toast, h } from '/js/core.js';
import { copyText, shareOut, makeChatLink, afterMade } from '/js/share-sheet.js';
import { replyText } from '/js/reply-text.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseRef(raw) {
	let s = String(raw || ''); try { s = decodeURIComponent(s); } catch {}
	const m = /^([0-9a-f-]{36})(?:[.:](\d{1,3}))?$/i.exec(s);
	if (m && UUID.test(m[1])) return m[2] == null ? { kind: 'msg', uuid: m[1], ref: m[1] } : { kind: 'reply', uuid: m[1], n: Number(m[2]), ref: `${m[1]}.${Number(m[2])}` };
	if (/^[A-Za-z][\w-]{5,100}$/.test(s)) return { kind: 'step', id: s, ref: s };
	return null;
}
// the ref of a transcript element (his message, a reply, a step), or null
export function refOf(el) {
	if (!el) return null;
	if (el.matches('.step[data-step]')) return parseRef(el.dataset.step)?.ref || null;
	const p = el.dataset.pin; if (!p) return null;
	return parseRef(p)?.ref || null;
}
const esc = (s) => (window.CSS?.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
export function elOf(root, ref) {
	const r = parseRef(ref); if (!r) return null;
	if (r.kind === 'msg') return root.querySelector(`.user[data-pin="${esc(r.uuid)}"]`);
	if (r.kind === 'reply') return root.querySelector(`[data-pin="${esc(`${r.uuid}:${r.n}`)}"]`) || (r.n === 0 ? root.querySelector(`.prose[data-pin^="${esc(r.uuid)}:"]`) : null);
	return root.querySelector(`.step[data-step="${esc(r.id)}"]`);
}
export const privateUrl = (chat, ref) => `${location.origin}/#/s/${chat}/${ref}`;

// open what hides the item: its turn's fold, and a step's own detail
export function unfold(el) {
	const g = el.closest('.group');
	if (g && !g.classList.contains('open')) g.querySelector(':scope > .gchip')?.click();
	if (el.matches('.step')) { const d = el.querySelector(':scope > .detail'); if (d?.hidden) el.querySelector(':scope > .shead')?.click(); }
	for (const c of el.querySelectorAll(':scope .clamp')) c.classList.remove('clamp');
}
export function flash(el) { el.classList.remove('pinflash'); void el.offsetWidth; el.classList.add('pinflash'); setTimeout(() => el.classList.remove('pinflash'), 1800); }

/* env: { S, $log, app (stuck), paintJump, loadOlder }. Called once the chat's history is in (js/session.js caughtup) or at once when the
   chat is already open. Earlier stretches are loaded one at a time until the item turns up (not the whole history: a phone's memory). */
export async function land(ref, { S, $log, app, paintJump, loadOlder }) {
	const id = S.current, r = parseRef(ref);
	if (!r) return toast('That link does not point at a message.');
	let el = elOf($log, r.ref);
	if (!el && S.older) toast('Finding the message\u2026');
	for (let n = 0, stuckN = 0; !el && S.older && n < 400 && stuckN < 50 && S.current === id; n++) {
		const was = S.older; await loadOlder();
		if (S.older === was) { stuckN++; await new Promise((ok) => setTimeout(ok, 120)); } else stuckN = 0; // busy (a stretch already loading) or held back: wait a moment
		el = elOf($log, r.ref);
	}
	if (S.current !== id) return;
	if (!el) return toast(r.kind === 'step' ? 'That step is no longer in this chat\u2019s history.' : 'That message is no longer in this chat\u2019s history.');
	unfold(el);
	// the scroll events of the stretches just loaded (each kept the reader at the end) arrive a frame later and would set `stuck` again,
	// and the end-follower would pull the view back down: let them land first, then leave the end and go to the item
	await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
	const go = () => { app.stuck = false; paintJump?.(); el.scrollIntoView({ block: 'center' }); }; // not smooth: its first scroll event would be near the end
	go(); flash(el);
	setTimeout(() => { const L = $log, atEnd = L.scrollHeight - L.scrollTop - L.clientHeight < 4, r = el.getBoundingClientRect(), b = L.getBoundingClientRect(); if (el.isConnected && atEnd && (r.bottom < b.top || r.top > b.bottom)) go(); }, 250); // pulled back to the end after all: once more
}

// the chat's public link, asked for when a menu opens so a pick a moment later can copy in the same tap (Safari loses the gesture after an await)
const SHARES = { at: 0, p: null, v: null, gen: 0 };
export function shareInfo(fresh = false) {
	// the last answer stays until the new one lands (a quick pick on a slow phone still works); a later ask always wins over an earlier one
	if (fresh || !SHARES.p || Date.now() - SHARES.at > 10_000) { SHARES.at = Date.now(); const g = ++SHARES.gen; SHARES.p = api('GET', '/api/share').then((r) => { if (g === SHARES.gen) SHARES.v = r; return SHARES.v; }, () => { if (g === SHARES.gen) SHARES.v = null; return SHARES.v; }); }
	return SHARES.p;
}
const linkOf = (chat) => { const r = SHARES.v; const l = r?.links?.find((x) => x.id === chat && x.url); return l ? { url: l.url, on: r.enabled } : null; };

/* the link actions for one item: { name, desc, run }. title(): the chat's title (the share sheet's title, as link previews show it) */
export function linkActions(chat, ref, { what = 'message', title = () => '' } = {}) {
	shareInfo(true); // asked again each time a menu opens: it usually answers before a pick, so a link stopped elsewhere is not copied
	const pub = () => { const l = linkOf(chat); return l ? `${l.url}#${ref}` : null; };
	// no link yet: ask to make the chat's public link, then copy or share it (Ben, 2026-12-14: "clicking share should prompt to make a public link")
	const noLink = async (share) => {
		if (!SHARES.v) { await shareInfo(true); if (pub()) return toast('This chat has a public link now. Pick it again.'); if (!SHARES.v) return toast('Could not check the public link. Try again.'); }
		const l = await makeChatLink(chat, { on: Boolean(SHARES.v?.enabled) }); if (!l) return;
		shareInfo(true); afterMade(`${l.url}#${ref}`, { title: title(), share });
	};
	// each run() reaches the clipboard or the share sheet without an await first: Safari allows them only inside the tap itself
	return [
		{ name: `Copy link to this ${what}`, desc: 'Opens this chat at this spot, for you (needs build\u2019s sign-in)', run: () => copyText(privateUrl(chat, ref)) },
		{ name: 'Copy public link to it', desc: 'The chat\u2019s public link, opening at this spot (asks to make one if the chat has none)', run: () => { const u = pub(); if (!u) return noLink(false); copyText(u, linkOf(chat).on ? 'Public link copied.' : 'Copied. Public links are off in App Settings, so it does not open yet.'); } },
		{ name: 'Share public link\u2026', desc: 'The share sheet (Messages, Mail, AirDrop\u2026) with the public link to this spot (asks to make one if the chat has none)', run: () => { const u = pub(); if (!u) return noLink(true); shareOut({ url: u, title: title() }); } },
	];
}

/* a reply's text on the clipboard (task board, 2026-12-15: "Copy message"): plain text made from its Markdown, as ⌥C copies the last
   reply. Called inside the tap (no await before the clipboard); where the page may not use the async clipboard (an old browser, an
   iframe) a hidden text box and the browser's own Copy, else a toast saying so (never the whole reply in a toast). */
export function copyMessage(el) {
	const t = replyText(el);
	if (!t) return toast('This reply has no text to copy.');
	const fall = () => { const ta = h('textarea', { class: 'clip-ghost', readonly: '' }); ta.value = t; document.body.append(ta); ta.select(); ta.setSelectionRange(0, t.length); let ok = false; try { ok = document.execCommand('copy'); } catch {} ta.remove(); toast(ok ? 'Message copied.' : 'Could not copy. Select the text and copy it.'); };
	if (!navigator.clipboard?.writeText) return fall();
	copyText(t, 'Message copied.', { quiet: true }).then((ok) => { if (!ok) fall(); });
}

/* the menu of a reply or a step. env: { S, keyList, closeSheet, title, extra(el, ref) -> more items } */
export function itemMenu(el, { S, keyList, closeSheet, title = () => '', extra = null }) {
	const ref = refOf(el), chat = S.current;
	if (!ref || !chat) return toast('This one has no link yet (it is still being written).');
	const kind = el.matches('.step') ? 'step' : 'reply';
	const items = [...(kind === 'reply' ? [{ name: 'Copy message', desc: 'This reply\u2019s text, as plain text', run: () => copyMessage(el) }] : []), ...linkActions(chat, ref, { what: kind, title }), ...(extra?.(el, ref, kind) || [])];
	const label = kind === 'step' ? (el.querySelector('.shead .sl')?.textContent || 'Step') : (el.textContent || 'Reply');
	keyList({ title: label.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Reply', items, onPick: (it) => { closeSheet(); it.run(); } });
}
