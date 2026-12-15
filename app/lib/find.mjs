/* The Quick thought search (Ben, 2026-12-10, task board: "make the quick thought box also a general search box ... options for opening
   relevant chats or sending the typed text to them"; design: docs/research/2026-12-10-quick-search-workshop.md on branch
   quick-search-workshop; his picks: box on top, Enter always the quick thought, Undo only, a local guess for "where it could go", ⌘K).
   Pure functions, no I/O: routes/search.mjs (GET /api/find) feeds them the word index's and the meaning index's answers.

   fuseChats(): one list from the two indexes by reciprocal-rank fusion, then multipliers for what Ben most likely wants first:
     waiting on him (a question card, an approval) x1.35, working now x1.25, pinned x1.12, archived x0.6 (Ben, 2026-12-10: archived
     chats in every search, ranked lower and tagged), a scheduled job run x0.7 unless its title matched.
   Each row says why it matched (title, project, text, close spelling, meaning) and carries one snippet with every secret-looking value
   replaced (lib/secret-scan.mjs redactText), never the value or a prefix of it.
   guessTarget(): the chat the concierge would most likely hand the text to, by the dispatcher's own rules (lib/board.mjs reuseBlock):
   a "continue in" candidate, or a new chat in its project with the reason the best match was ruled out. A guess, labelled as one.
   makeFind(): the whole search (word + meaning index, fused, the guess) as one function, built once in server.mjs and shared by
   GET /api/find and the board's router (lib/board-route.mjs), so the box's guess and the router's first stage cannot drift
   (Ben, 2026-12-11: "let's unify according to the plan, except for #4, concierge may still re-route"). Its I/O comes in as arguments. */
import path from 'node:path';
import { redactText } from './secret-scan.mjs';
import { reuseBlock } from './board.mjs';

export const RRF_K = 20;
export const PRIOR = { waiting: 1.35, working: 1.25, pinned: 1.12, archived: 0.6, job: 0.7 };
const WHY = [[1, 'title'], [2, 'project'], [4, 'text'], [8, 'typo']];

// a list row's state, in the box's words
export function stateOf(r) {
	if (r.state === 'requires_action' || (r.asks || 0) > 0) return 'waiting';
	if (r.state === 'running' || r.queued || r.bg || r.starting) return 'working';
	return r.state === 'asleep' ? 'asleep' : 'idle';
}

// A snippet is cut from the text before it gets here, so a key cut in half at either end no longer looks like a key to the scanner (review,
// 2026-12-10: "sk-ant-api03-Ab3d…" at the cut). So the half-word at a cut is dropped before the scan, never guessed at: the word index says
// where it cut inside a word (cutA / cutB, lib/search.mjs snippet()); a meaning snippet is the first SEM_SNIP characters of its text.
const SEM_SNIP = 230;
export function cleanSnip(snip) {
	if (!snip) return null;
	const isStr = typeof snip === 'string';
	let text = isStr ? snip : String(snip.text || ''), at = isStr ? -1 : snip.at, len = isStr ? 0 : snip.len;
	const cutA = !isStr && snip.cutA, cutB = isStr ? text.length >= SEM_SNIP : snip.cutB;
	if (cutA) { const k = text.search(/\s/); if (k >= 0 && (at < 0 || k < at)) { text = '…' + text.slice(k); if (at >= 0) at -= k - 1; } }
	if (cutB) { const k = text.search(/\s\S*$/); if (k > 0 && (at < 0 || k >= at + len)) text = text.slice(0, k) + ' …'; }
	text = text.trim() === text ? text : (() => { const lead = text.length - text.trimStart().length; if (at >= 0) at -= lead; return text.trim(); })();
	const term = at >= 0 ? text.slice(at, at + len) : '';
	const red = redactText(text);
	if (!term) return { text: red, at: -1, len: 0 };
	if (red === text) return { text, at, len };
	const k = red.indexOf(term);
	return { text: red, at: k, len: k >= 0 ? term.length : 0 };
}

/* rows: the chats looked through (chat.searchRows: list rows, archived ones with archivedRow); words: the word index's hits
   [{id, score, why, snip, fuzzy}] best first; meaning: the meaning index's hits [{id, score, snip}] best first (or none).
   -> [{id, title, project, account, state, pinned, archived, job, concierge, last, why: [...], by, snip, score}] best first */
export function fuseChats({ rows, words = [], meaning = [], limit = 12 }) {
	const byId = new Map(rows.map((r) => [r.id, r])), acc = new Map();
	const add = (id, rank, from, extra) => {
		if (!byId.has(id)) return;
		const a = acc.get(id) || { id, rrf: 0, from: new Set(), whyBits: 0, snip: null, sem: 0 };
		a.rrf += 1 / (RRF_K + rank); a.from.add(from); Object.assign(a, extra(a)); acc.set(id, a);
	};
	words.forEach((h, i) => add(h.id, i, 'words', (a) => ({ whyBits: a.whyBits | (h.why || 0), snip: h.snip || a.snip })));
	meaning.forEach((h, i) => { if (!String(h.id).includes(':')) add(h.id, i, 'meaning', (a) => ({ sem: Math.max(a.sem, h.score || 0), snip: a.snip || (h.snip ? String(h.snip) : null) })); });
	const out = [];
	for (const a of acc.values()) {
		const r = byId.get(a.id), st = stateOf(r), titleHit = Boolean(a.whyBits & 1);
		let s = a.rrf;
		if (st === 'waiting') s *= PRIOR.waiting; else if (st === 'working') s *= PRIOR.working;
		if (r.pinned) s *= PRIOR.pinned;
		if (r.archivedRow) s *= PRIOR.archived;
		if (r.job && !titleHit) s *= PRIOR.job;
		const why = WHY.filter(([b]) => a.whyBits & b).map(([, w]) => w);
		if (a.from.has('meaning') && !titleHit) why.push('meaning');
		out.push({ id: r.id, title: r.title, project: r.project, account: r.account, cwd: r.cwd, state: st, pinned: Boolean(r.pinned), archived: Boolean(r.archivedRow), job: r.job ? String(r.job) : null, concierge: Boolean(r.concierge), last: r.last || 0, mark: r.mark || null, why, by: a.from.size === 2 ? 'both' : [...a.from][0], sem: a.sem, snip: cleanSnip(a.snip), score: Math.round(s * 10000) / 10000 });
	}
	out.sort((x, y) => y.score - x.score || y.last - x.last);
	return out.slice(0, limit);
}

/* the local guess at where the concierge would send the text. chats: fuseChats()'s answer; rows: the list rows (for the dispatcher's
   checks); words: how many words were typed; account: the profile picked in the box, or null.
   -> null (too little to go on) | { kind: 'continue', chat: {...} } | { kind: 'new', project, cwd, account, blocked?: { id, title, why } } */
export function guessTarget({ chats, rows, words, account = null, minSem = 0.6 }) {
	if (words < 2 || !chats.length) return null;
	const byId = new Map(rows.map((r) => [r.id, r]));
	// on topic: found by meaning too (or close in meaning), or its title has the words; not the concierge itself, not a job run
	const cand = chats.find((c) => !c.concierge && !c.job && (c.by === 'both' || c.sem >= minSem || c.why.includes('title')));
	if (!cand) return null;
	const r = byId.get(cand.id) || {};
	const block = reuseBlock({ ...r, archived: Boolean(r.archivedRow), concierge: Boolean(r.concierge), origin: r.origin || 'terminal' }, { cwd: r.cwd, account: account || r.account });
	const { id, title, project, account: acct, state, last } = cand;
	if (!block) return { kind: 'continue', chat: { id, title, project, account: acct, state, last } };
	return { kind: 'new', project: project || (r.cwd ? path.basename(r.cwd) : null), cwd: r.cwd || null, account: account || acct, blocked: { id, title, why: block } };
}

// projects whose name has every typed word (or starts with it): [{name, cwd, account, chats}] most chats first
export function matchProjects(rows, words, limit = 3) {
	if (!words.length) return [];
	const seen = new Map();
	for (const r of rows) {
		if (r.archivedRow || r.job || !r.project || !r.cwd) continue;
		const k = `${r.account}\x1f${r.project}`, p = seen.get(k) || { name: r.project, cwd: r.cwd, account: r.account, chats: 0 };
		p.chats++; seen.set(k, p);
	}
	const low = (s) => String(s).toLowerCase();
	return [...seen.values()].filter((p) => words.every((w) => low(p.name).split(/[^a-z0-9]+/).some((t) => t.startsWith(w)) || low(p.name).includes(w)))
		.sort((a, b) => b.chats - a.chats).slice(0, limit);
}

// the Quick thought search as one call: { chats, projects, guess, rows, pending, meaning, ms } | { error }. rows (every list row, for
// the router's candidates) never goes out over HTTP (routes/search.mjs drops it). deps: chat.searchRows, the word index (search.query),
// the meaning index or null, and the row mappers and tokenizer the route used to own.
export function makeFind({ chat, search, searchRow, semantic = null, semRow, tokens }) {
	return async function find(q, account, { semMs = 0 } = {}) { // semMs: the router's time box for the meaning half (the box waits for it)
		const t0 = Date.now(); q = String(q || '').trim().slice(0, 200);
		const ws = [...new Set(tokens(q))].slice(0, 8);
		if (!ws.length) return { chats: [], projects: [], guess: null, rows: [], ms: 0 };
		const rows = await chat.searchRows(true);
		const [w, m] = await Promise.all([
			search.query(rows.map(searchRow), q, 60, { most: true, norm: true }),
			semantic && q.length >= 3 ? Promise.race([semantic.query(rows.map(semRow), q, 40), ...(semMs > 0 ? [new Promise((res) => setTimeout(() => res({ error: 'slow meaning search' }), semMs).unref?.())] : [])]).catch((e) => ({ error: String(e?.message || e) })) : { hits: [] }, // a slow meaning half (the model loading) never holds up the word half
		]);
		if (w.error) return { error: w.error };
		const chats = fuseChats({ rows, words: w.hits, meaning: m.error ? [] : (m.hits || []), limit: 12 });
		return { chats, projects: matchProjects(rows, ws), guess: guessTarget({ chats, rows, words: ws.length, account: account || null }), rows, pending: w.pending || 0, meaning: !m.error && Boolean(semantic), ms: Date.now() - t0 };
	};
}
