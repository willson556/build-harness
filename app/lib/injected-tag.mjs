/* build's own messages in a chat (public/js/injected.js has the kinds and the classifier): the server's record of them.
   chat.message(v, { src }) keeps the kind on the queued item; when it is sent, lib/chat.mjs puts `src` on the live `user` event and
   remembers it here by the message's uuid in the session's meta (`inj`), so a reload tells it from the user's own message without
   reading its text. The newest INJ_KEEP are kept; older ones (and transcripts from before 2026-12-11) fall back to the text's lead. */
import { injected, previewLine, KINDS, quickThought } from '../public/js/injected.js';
import { tailText } from './transcripts.mjs';

export const INJ_KINDS = KINDS;
const INJ_KEEP = 80;
// a queued item's tag, kept or restored ({} when it has none): the kind and a status note's chat ids, line by line
export const injItem = (src, srcChats) => (KINDS.includes(src) ? { src, ...(Array.isArray(srcChats) ? { srcChats: srcChats.slice(0, 20).map((c) => (typeof c === 'string' ? c : null)) } : {}) } : {});
// the session meta's `inj` with this message added (oldest dropped past INJ_KEEP)
export function injRemember(map, uuid, item) {
	const next = { ...(map || {}), [uuid]: item.srcChats ? [item.src, item.srcChats] : [item.src] };
	const keys = Object.keys(next); for (const k of keys.slice(0, Math.max(0, keys.length - INJ_KEEP))) delete next[k];
	return next;
}
// a user event read back from disk: { src, srcChats } when build put it there, from the record or the text's lead; {} for the user's own
export function injTag(map, uuid, text) {
	const r = uuid && map?.[uuid];
	if (Array.isArray(r) && KINDS.includes(r[0])) return { src: r[0], ...(Array.isArray(r[1]) ? { srcChats: r[1] } : {}) };
	const inj = injected(text); return inj ? { src: inj.kind } : {};
}
// the sidebar preview of a user event: build's own message reads as what it is, his as "You: …"
export function userPreview(e) {
	const inj = injected(e.text, e.src, e.srcChats);
	return inj ? tailText(previewLine(inj)) : 'You: ' + tailText(e.text || 'image');
}

/* Quick thoughts (public/js/injected.js): the session meta's `qts` keeps each one's record by uuid (the newest QT_KEEP), so a reload
   strips the exact lead and hint it was sent with; older ones fall back to the text's lead. */
const QT_KEEP = 40;
export function qtRemember(map, uuid, qt) {
	const next = { ...(map || {}), [uuid]: { lead: qt.lead, via: qt.via, ...(qt.profile ? { profile: qt.profile } : {}), ...(qt.note ? { note: qt.note } : {}) } };
	const keys = Object.keys(next); for (const k of keys.slice(0, Math.max(0, keys.length - QT_KEEP))) delete next[k];
	return next;
}
// a user event read back from disk: { text: his words, qt } for a Quick thought, else null
export const qtTag = (map, uuid, text) => quickThought(text, (uuid && map?.[uuid]) || null);
