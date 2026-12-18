// Question cards and secret forms whose turn is no longer in the conversation Claude resumes from (Ben, 2026-12-18, task board:
// a card posted by a turn that a rewind or an edit dropped stayed open, so the sidebar said "waiting for you" and the message box
// "A question is waiting for your answer" while Claude, which no longer had the card in its context, said there was none).
// A card is in Claude's context when its posted result (the tool_result of AskUserQuestion / request_secret: "Question card
// posted…", "Secret form posted…") is in the active chain of the transcript. An open card (meta asks/secrets, lib/asks.mjs)
// posted after the chain starts whose result is not in it is withdrawn, like cancel_question / cancel_secret: state `withdrawn`
// with a reason and `by: 'build'` (the card says "Withdrawn", not "Withdrawn by Claude"), the card folds to "Withdrawn…", a call still waiting on it returns, and Claude is not told (it never saw it).
// Called by an in-place rewind (the chain up to the kept message), by loadHistory (every load after a restart or an outside
// write, the rewind point applied) and when a process starts on an existing transcript with cards open (a process that died
// between posting a card and writing its result). Left alone: cards posted before the chain starts (compacted away: the summary
// carries them, and an answer names the questions), a subagent's secret forms (their result is in the subagent's transcript),
// and cards opened after the check began (`before`: a new process may post one while the transcript is read), a form whose id is
// build's own fallback (`secret-…`: no tool-use id came with the call, so no result can carry it), and everything in Windows host
// mode (CLAUDE_RUNNER tcp://), where the transcript build reads may be a mirror that lags the host's own (lib/host-history.mjs).
import { withdrawAsk, withdrawSecret, asksOf, secretsOf } from './asks.mjs';
import { winRunner } from './config.mjs';

export const STALE_REASON = 'Its turn was rewound or edited away, so Claude no longer has this card';
export const GONE_REASON = 'This card is no longer in Claude\'s conversation (its turn was rewound or edited away, or Claude stopped before it got there)';
export const LOST_REASON = 'Claude stopped before this card reached its conversation, so it no longer has it';

// the tool-use ids whose result is in these transcript messages
export function chainResults(msgs) {
	const ids = new Set();
	for (const m of msgs || []) { const c = m?.message?.content; if (Array.isArray(c)) for (const b of c) if (b?.type === 'tool_result' && b.tool_use_id) ids.add(b.tool_use_id); }
	return ids;
}
// the open cards of chat `sid` that this chain does not carry: [{ id, kind: 'ask' | 'secret' }]
// since: when the chain starts (default: its first message's time; none = nothing is judged); before: only cards opened earlier
export function staleCards(mgr, sid, msgs, { since, before = Infinity } = {}) {
	since ??= Date.parse(msgs?.[0]?.timestamp);
	if (!Number.isFinite(since) || winRunner()) return [];
	const have = chainResults(msgs), out = [];
	const judged = (id, x) => x?.state === 'open' && !id.startsWith('secret-') && (x.at || 0) >= since && (x.at || 0) < before && !have.has(id);
	for (const [id, a] of Object.entries(asksOf(mgr, sid))) if (judged(id, a)) out.push({ id, kind: 'ask' });
	for (const [id, f] of Object.entries(secretsOf(mgr, sid))) if (!f?.agent && judged(id, f)) out.push({ id, kind: 'secret' });
	return out;
}
// withdraw them; answers how many were. A form Ben is saving right now is left (withdrawSecret refuses it).
export function withdrawStale(mgr, v, msgs, { reason = GONE_REASON, ...opts } = {}) {
	let n = 0;
	const stale = staleCards(mgr, v.id, msgs, opts);
	for (const c of stale) {
		try { if (c.kind === 'ask' ? withdrawAsk(mgr, v, c.id, reason, { by: 'build' }) : withdrawSecret(mgr, v, c.id, reason, { by: 'build' })) n++; } catch { /* being saved: its outcome arrives as usual */ }
	}
	// what is still open was judged against this chain and kept: a process start need not read the transcript again for it (checkOnStart)
	if (!winRunner() && Number.isFinite(opts.since ?? Date.parse(msgs?.[0]?.timestamp))) v.cardsOk = new Set(openIds(mgr, v.id).filter((id) => !stale.some((c) => c.id === id) && openAt(mgr, v.id, id) < (opts.before ?? Infinity)));
	if (n) console.log(`[cards] ${v.id.slice(0, 8)} withdrew ${n} open card${n === 1 ? '' : 's'} Claude no longer has (${reason})`);
	return n;
}
// A process about to start on this chat's transcript, with cards open: read the chain it will resume (cut at the rewind point,
// as loadHistory does) and withdraw what it lacks. In the background; only cards opened before the read began are judged.
// read: () => the chain's messages (ChatManager passes getSessionMessages in the chat's account).
export async function checkOnStart(mgr, v, { resumeAt, read } = {}) {
	const open = openIds(mgr, v.id);
	if (!open.length || open.every((id) => v.cardsOk?.has(id))) return 0; // none, or every one already found in the chain (withdrawStale)
	const before = Date.now();
	try {
		let msgs = await read();
		if (resumeAt) { const i = msgs.findIndex((m) => m.uuid === resumeAt); if (i < 0) return 0; msgs = msgs.slice(0, i + 1); }
		return withdrawStale(mgr, v, msgs, { before, reason: LOST_REASON });
	} catch { return 0; }
}
// the open cards this module judges (not a subagent's forms), and when one was opened
const openIds = (mgr, sid) => [...Object.entries(asksOf(mgr, sid)), ...Object.entries(secretsOf(mgr, sid)).filter(([, f]) => !f?.agent)].filter(([, x]) => x?.state === 'open').map(([k]) => k);
const openAt = (mgr, sid, id) => (asksOf(mgr, sid)[id] || secretsOf(mgr, sid)[id])?.at || 0;
