/* Partly answered question cards, kept until they are sent (Ben, 2026-12-03, task board: "when Ben answers only some of the questions
   (or picks options and types notes) and then switches to another chat, the partial answers are lost … keep their selections and typed
   notes per card, across chat switches, reloads, and the phone app, until he submits or the card is withdrawn").
   Stored beside the message-box drafts in DATA/prefs.json, so every browser and the iPhone app get them the same way (GET /api/prefs, and
   the feed's { t: 'prefs', card } to the other open pages):
     cards: { '<chat id>:<card id>': { v, at } }
     v = { q: [{ s: [picked labels], o: 'Something else' text, n: note for that answer }], all: 'note to all', cur: question on screen }
         or null once the card is sent, declined, dismissed or settled (a tombstone for a week, so an older copy elsewhere cannot bring it back)
   Newest write wins on the server clock (`at`). Secret forms never come here: their values stay in the page's own field (public/js/cards.js). */
import { HttpError } from './http.mjs';

export const CARD_DRAFTS_MAX = 200, CARD_DRAFT_CHARS = 20_000;
const TOMB_MS = 7 * 86400_000, AGE_MS = 30 * 86400_000;
const KEY = /^[0-9a-f-]{36}:[\w-]{1,120}$/i;
const str = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');

// a draft as the page sent it → the stored shape, or null when nothing is picked or typed
export function cleanCardDraft(v) {
	if (v == null) return null;
	if (typeof v !== 'object' || Array.isArray(v) || !Array.isArray(v.q)) throw new HttpError(400, 'card draft is { q: [...], all, cur } or null');
	const q = v.q.slice(0, 30).map((x) => ({ s: Array.isArray(x?.s) ? [...new Set(x.s.filter((l) => typeof l === 'string').map((l) => l.slice(0, 500)))].slice(0, 40) : [], o: str(x?.o, 5000), n: str(x?.n, 5000) }));
	const all = str(v.all, 10_000), cur = Number.isInteger(v.cur) && v.cur >= 0 && v.cur < q.length ? v.cur : 0;
	if (!all.trim() && !q.some((x) => x.s.length || x.o.trim() || x.n.trim())) return null;
	const out = { q, all, cur };
	if (JSON.stringify(out).length > CARD_DRAFT_CHARS) throw new HttpError(413, `card draft is over ${CARD_DRAFT_CHARS} characters`);
	return out;
}

// PUT /api/prefs { card: { key, v } }: P is prefs.json's object, ev the feed event (both changed in place); no `card`, nothing done
export function cardDraftPut(P, b, ev, at) {
	if (b.card == null) return;
	const key = b.card?.key;
	if (typeof key !== 'string' || !KEY.test(key)) throw new HttpError(400, 'card.key is "<chat id>:<card id>"');
	const v = cleanCardDraft(b.card.v);
	const all = (P.cards ||= {}), t = Math.max(at, (all[key]?.at || 0) + 1); // strictly newer than the copy it replaces: two pushes in one millisecond stay ordered
	all[key] = { v, at: t }; ev.card = { key, v, at: t };
	const keys = Object.keys(all);
	for (const k of keys) if (at - all[k].at > (all[k].v ? AGE_MS : TOMB_MS)) delete all[k];
	const left = Object.keys(all);
	if (left.length > CARD_DRAFTS_MAX) for (const k of left.sort((x, y) => all[x].at - all[y].at).slice(0, left.length - CARD_DRAFTS_MAX)) delete all[k];
}
