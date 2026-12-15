// A subagent's thinking, as a pace only (Ben, 2026-12-08, activity sounds' subagent sparkle: public/voice/cues.js thinkStream({sub})).
// lib/chat.mjs pump() hands every stream event of a subagent (parent_tool_use_id set) here; a thinking_delta adds its LENGTH to a
// counter on the Live, flushed as one {t: 'sub_think', chars, parent} event (not stored) at most every 150 ms. The text is never
// forwarded: it is not needed for a pace. The timer is cleared with the turn (clearSubThink) so nothing fires after it.
export function subThinkPace(live, view, parent, e) {
	if (e?.type !== 'content_block_delta' || e.delta?.type !== 'thinking_delta' || !e.delta.thinking) return;
	live.subThink = (live.subThink || 0) + e.delta.thinking.length;
	(live.subParents ||= new Set()).add(parent); // how many subagents think in this window (the page's density steps)
	live.subThinkTimer ||= setTimeout(() => {
		live.subThinkTimer = null; const n = live.subThink, parents = live.subParents?.size || 1; live.subThink = 0; live.subParents = null;
		if (n && view.live === live) view.emit({ t: 'sub_think', chars: n, parent, parents }, { store: false });
	}, 150);
}
export function clearSubThink(live) { clearTimeout(live.subThinkTimer); live.subThinkTimer = null; live.subThink = 0; live.subParents = null; }
