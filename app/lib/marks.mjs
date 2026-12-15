// A chat's mark on the server: what meta `mark` may hold (cleanMark), what the page gets (markOf), and a new chat's colour (HueBag).
// A new chat's colour (Ben, 2026-12-05: "new chats should not share colours ... consecutive chats should differ, and no two open or
// recent chats should share a colour until the palette is used up"; then "some randomness would be good"). A chat's mark colour used
// to be hashed from its id, so two chats in a row could look the same. Now every new chat draws its hue once, at creation, from a
// shuffled bag of the twelve identicon hues and keeps it in its meta (`autoHue`), so it is the same on every page and day.
// A new chat takes a random hue the current round has not used, nor an open chat while that leaves a choice; when the round has used
// all twelve, a new one starts, still avoiding the last few chats so the boundary does not repeat a neighbour. The round is kept in
// memory; after a restart it is read back from the newest chats (the run whose hues are all different), so no state file is needed. Chats made
// before this keep the colour hashed from their id (their `autoHue` is never set), and a hue picked in the chat's Mark box wins.
// IDENT_HUES and identHash match public/js/marks.js (test/marks.test.mjs checks they do).
export const IDENT_HUES = [4, 28, 46, 78, 140, 168, 190, 212, 238, 268, 300, 334];
export const identHash = (id) => { let hsh = 2166136261; for (let i = 0; i < id.length; i++) { hsh ^= id.charCodeAt(i); hsh = Math.imul(hsh, 16777619); } return hsh >>> 0; };
const BOUNDARY = 4; // a new round still avoids the last few chats' hues

// the colour a chat shows (as the page works it out in marks.js identHue): its picked hue, else the one it was given, else the hash
export function hueOf(id, meta) {
	if (Number.isInteger(meta?.mark?.hue)) return meta.mark.hue;
	if (Number.isInteger(meta?.autoHue)) return meta.autoHue;
	return IDENT_HUES[identHash(id) % IDENT_HUES.length];
}

// the current round as far as the chats show it: the newest chats whose hues are all different (walking back, it ends at the first repeat)
export function roundOf(recent = []) {
	const round = new Set();
	for (let i = recent.length - 1; i >= 0 && !round.has(recent[i]) && round.size < IDENT_HUES.length; i--) round.add(recent[i]);
	return round.size >= IDENT_HUES.length ? new Set() : round; // a full round: the next chat starts a new one
}

// recent: hues of the newest chats, newest LAST; open: hues of chats open (awake) right now; round: the hues this round has used.
// Tries, in order, to avoid: the round, the last few chats and the open chats; then the round and the last few; then the round;
// then just the chat before. rand: () => [0, 1)
export function pickHue(recent = [], open = [], rand = Math.random, round = roundOf(recent)) {
	const last = recent.slice(-BOUNDARY);
	for (const avoid of [[...round, ...last, ...open], [...round, ...last], [...round], recent.slice(-1)]) {
		const c = IDENT_HUES.filter((x) => !avoid.includes(x));
		if (c.length) return c[Math.floor(rand() * c.length) % c.length];
	}
	return IDENT_HUES[0];
}

// The newest chats and the current round, kept in memory as chat ids (no rescan per new chat): read once from the store, then each new
// chat is pushed on. Their hues are looked up when a new chat picks, so a colour changed in a Mark box counts at once.
export class HueBag {
	constructor(store, { keep = 24, rand = Math.random } = {}) { this.store = store; this.keep = keep; this.rand = rand; this.recent = null; this.round = null; }
	#hue(id) { return hueOf(id, this.store.session(id)); }
	// a chat that is in no list (a meeting host, a side chat, a scheduled job's run) or no longer in the store takes no colour from the bag
	static #shown(m) { return Boolean(m && !m.meetingOnly && !m.sideOf && m.origin !== 'job'); }
	#load() {
		this.recent = Object.entries(this.store.data.sessions || {}).filter(([, m]) => HueBag.#shown(m) && m.createdAt)
			.sort((a, b) => a[1].createdAt - b[1].createdAt).slice(-this.keep).map(([id]) => id);
		const hues = this.recent.map((id) => this.#hue(id)), n = roundOf(hues).size; // after a restart, the round as the chats show it
		this.round = n ? this.recent.slice(-n) : [];
	}
	// a hue for the new chat `id`; `open` = the ids of the chats open right now
	next(id, open = []) {
		if (!this.recent) this.#load();
		const shown = (x) => HueBag.#shown(this.store.session(x));
		this.recent = this.recent.filter(shown); this.round = this.round.filter(shown);
		if (this.round.length >= IDENT_HUES.length) this.round = []; // the bag is empty: refill it
		const hue = pickHue(this.recent.map((x) => this.#hue(x)), open.map((x) => this.#hue(x)), this.rand, new Set(this.round.map((x) => this.#hue(x))));
		this.round.push(id); this.recent.push(id); if (this.recent.length > this.keep) this.recent.shift();
		return hue;
	}
}

/* a chat's own mark (Ben, 2026-11-18: "allow for regenerating the identicon and selecting the color for a chat"): meta `mark` =
   {seed, hue}; seed redraws the pattern, hue (0-359) replaces the colour hashed from the id. Either may be absent (= from the id). */
export function cleanMark(m, old) {
	if (m === null) return null;
	if (!m || typeof m !== 'object' || Array.isArray(m)) throw Object.assign(new Error('bad mark'), { status: 400 });
	const out = { ...(markOf({ mark: old }) || {}) };
	if ('seed' in m) { if (m.seed == null || m.seed === '') delete out.seed; else if (typeof m.seed === 'string' && /^[A-Za-z0-9]{1,16}$/.test(m.seed)) out.seed = m.seed; else throw Object.assign(new Error('bad mark seed'), { status: 400 }); }
	if ('hue' in m) { if (m.hue == null) delete out.hue; else if (Number.isInteger(m.hue) && m.hue >= 0 && m.hue < 360) out.hue = m.hue; else throw Object.assign(new Error('bad mark hue'), { status: 400 }); }
	return Object.keys(out).length ? out : null;
}
// what the page gets: the chat's own seed and hue, else the hue it was given at creation (`autoHue`, HueBag above) with `auto: true`
// (its Mark box shows Auto lit, and Auto puts it back to that hue). Chats from before autoHue get neither: the page hashes the id.
export function markOf(meta) { const m = meta?.mark && typeof meta.mark === 'object' ? meta.mark : {}; const o = {}; if (typeof m.seed === 'string') o.seed = m.seed; if (Number.isInteger(m.hue)) o.hue = m.hue; else if (Number.isInteger(meta?.autoHue)) { o.hue = meta.autoHue; o.auto = true; } return Object.keys(o).length ? o : null; }
