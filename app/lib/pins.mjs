/* Pins inside a chat (Ben, 2026-11-24: "pin a file or media link ... and specific messages"; layout A, per chat).
   Kept in the session's meta as `pins`: newest first, one entry per (kind, ref):
     file  ref = a path the file viewer opens (local, ~/…, or host:/path), folders included
     link  ref = an http(s) URL
     media ref = a picture attached to a message (/uploads/… or /cache/…)
     msg   ref = "<uuid>" for one of his messages, "<uuid>:<block>" for a text block of a reply; `who` user|claude
   `label` is what the pane shows when the thing itself is not at hand (a message's first words, a link's text). */
export const PIN_KINDS = ['file', 'link', 'media', 'msg'];
export const PIN_MAX = 200;
const REF_MAX = 2048, LABEL_MAX = 300;

// a pin op from the page: {kind, ref, on, label?, who?} → a clean op, or throws a message for a 400
export function cleanPinOp(b) {
	if (!b || typeof b !== 'object') throw new Error('pin: expected an object');
	const kind = String(b.kind || ''), ref = typeof b.ref === 'string' ? b.ref.trim() : '';
	if (!PIN_KINDS.includes(kind)) throw new Error('pin: unknown kind');
	if (!ref || ref.length > REF_MAX || /[\u0000-\u001f]/.test(ref)) throw new Error('pin: bad ref');
	if (kind === 'link' && !/^https?:\/\//i.test(ref)) throw new Error('pin: a link must be http(s)');
	if (kind === 'media' && !/^\/(?:uploads|cache)\//.test(ref)) throw new Error('pin: media must be an attached picture');
	if (kind === 'msg' && !/^[A-Za-z0-9-]{8,64}(?::\d{1,4})?$/.test(ref)) throw new Error('pin: bad message id');
	const op = { kind, ref, on: b.on !== false };
	if (typeof b.label === 'string' && b.label.trim()) op.label = b.label.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
	if (kind === 'msg') op.who = b.who === 'user' ? 'user' : 'claude';
	return op;
}

// the list after op (a new array; the input is left alone). Pinning again moves it to the top, keeping the label if none is given.
export function applyPin(list, op, now = Date.now(), max = PIN_MAX) {
	const cur = Array.isArray(list) ? list : [];
	const old = cur.find((p) => p.kind === op.kind && p.ref === op.ref);
	const rest = cur.filter((p) => p !== old);
	if (!op.on) return rest;
	const pin = { kind: op.kind, ref: op.ref, at: now };
	const label = op.label || old?.label; if (label) pin.label = label;
	if (op.who) pin.who = op.who;
	return [pin, ...rest].slice(0, max);
}

/* Items hidden from the files pane (Ben, 2026-11-25: "a hide button on the items in the file explorer (in this chat, links,
   media), and a hidden items section at the very bottom that allows for unhiding"). Per chat, in meta as `hides`, the same
   shape as a pin without messages: {kind: file|link|media, ref, label?, at}, newest first. */
export const HIDE_MAX = 200;
export function cleanHideOp(b) {
	const op = cleanPinOp(b);
	if (op.kind === 'msg') throw new Error('hide: only files, links and pictures can be hidden');
	return op;
}
export const applyHide = (list, op, now = Date.now()) => applyPin(list, op, now, HIDE_MAX);
