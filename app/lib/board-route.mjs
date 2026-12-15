/* The unified router's search stage (Ben, 2026-12-11: "let's unify according to the plan, except for #4, concierge may still
   re-route"; plan in docs/features/task-board.md "One router").
   Before: three routers. The Quick thought box guessed locally ("Where it could go", lib/find.mjs guessTarget over every chat), the
   Concierge decided again, and the board's Haiku call placed the work a third time looking only at the 25 newest chats, so an
   on-topic chat older than those was invisible to it.
   Now the board's router (lib/board.mjs sort/triage) starts from the box's own search: makeFind() (lib/find.mjs, one instance built in
   server.mjs and shared with GET /api/find) runs on the thought, its on-topic chats are added to the recent candidates (at most
   CAND_SEARCH, the guess first), and its guess goes into the prompt as the prior. reuseBlock() still re-checks the final pick.
   The search is time-boxed (FIND_MS); slow, failing or absent, the router works on the recent chats alone, as before. */

export const CAND_SEARCH = 8, FIND_MS = 2500, SEM_MS = 800; // SEM_MS: the meaning half's own box, so a slow model load keeps the word hits

// the shared search on a thought, or null (no search wired, nothing to search, an error, or slower than `ms`)
export async function searchFor(finder, text, account, ms = FIND_MS) {
	if (typeof finder !== 'function') return null;
	const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
	if (!q) return null;
	let t;
	const late = new Promise((res) => { t = setTimeout(() => res(null), ms); t.unref?.(); });
	try { const r = await Promise.race([Promise.resolve().then(() => finder(q, account || null, { semMs: SEM_MS })), late]); return r && !r.error ? r : null; }
	catch { return null; }
	finally { clearTimeout(t); }
}

// the recent candidates plus the search's on-topic chats not already among them: the guessed chat first, then the fused ranking,
// never the concierge or a job run, at most `max` more. Each added row is the full list row (the same shape candidates() uses),
// passed through `live` (the board's own store lookup) and marked `found`.
export function mergeFound(recent, found, live = (r) => r, max = CAND_SEARCH) {
	if (!found?.chats?.length || !Array.isArray(found.rows)) return recent;
	const have = new Set(recent.map((r) => r.id)), byId = new Map(found.rows.map((r) => [r.id, r]));
	const g = found.guess?.kind === 'continue' ? found.guess.chat?.id : null;
	const hit = new Map(found.chats.map((c) => [c.id, c]));
	const ids = [...(g ? [g] : []), ...found.chats.filter((c) => !c.concierge && !c.job).map((c) => c.id)];
	const out = [...recent], seen = new Set();
	for (const id of ids) {
		if (out.length - recent.length >= max) break;
		if (have.has(id) || seen.has(id) || !byId.has(id)) continue;
		seen.add(id);
		const r = byId.get(id);
		const h = hit.get(id), m = h?.snip?.text ? String(h.snip.text).replace(/\s+/g, ' ').slice(0, 200) : null; // already secret-scanned (lib/find.mjs cleanSnip)
		out.push({ ...live(r), found: true, ...(m ? { matched: m } : {}), ...(r.archivedRow ? { archived: true } : {}) });
	}
	return out;
}

// the router's "concierge" outcome (lib/board.mjs sort): his thought goes to the Concierge chat as a Quick thought with the router's
// reason, and the card is done (state 'concierge'; the Concierge chat is kept as conciergeChat, never as the card's session, so the card
// never follows that chat's turns). A failed hand-off sorts it again by the rules: a new chat.
export async function handOff(board, c, p) {
	const why = String(p.reason || 'a question, not work for a chat').replace(/\s+/g, ' ').slice(0, 200);
	try {
		const r = await board.toConcierge({ text: c.text, account: c.acctSet ? c.account : undefined, via: 'sent through the task board', note: `(The router sent this to you rather than to a chat: ${why})` });
		return board.touch(c, { col: 'done', state: 'concierge', conciergeChat: r?.session || null, proposal: p, title: p.title || c.title, finishedAt: Date.now(), result: `Sent to the Concierge: ${why}` });
	} catch (e) { console.error('[board] concierge hand-off failed, a new chat instead:', e.message); return board.sort(c, { rules: true }); }
}

// the guess as the dispatcher's prompt shows it (one JSON-able object), or null
export function guessPrior(guess) {
	if (!guess) return null;
	if (guess.kind === 'continue' && guess.chat?.id) return { kind: 'continue', chat: guess.chat.id, title: guess.chat.title || null };
	if (guess.kind === 'new') return { kind: 'new', project: guess.project || 'Home', ...(guess.blocked ? { ruledOut: { chat: guess.blocked.id, title: guess.blocked.title, why: guess.blocked.why } } : {}) };
	return null;
}

// the one line a Quick thought carries to the Concierge: what the box guessed, so the two agree unless the Concierge sees better
export function guessText(guess) {
	const t = (s) => String(s || 'Untitled').replace(/\s+/g, ' ').slice(0, 80);
	if (guess?.kind === 'continue' && guess.chat?.id) return `(The box guessed: continue in “${t(guess.chat.title)}” ${guess.chat.id})`;
	if (guess?.kind === 'new') return `(The box guessed: a new chat in ${guess.project || 'Home'}${guess.blocked ? `; “${t(guess.blocked.title)}” ${guess.blocked.id} was ruled out: ${guess.blocked.why}` : ''})`;
	return '';
}
