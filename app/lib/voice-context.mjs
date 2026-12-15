/* The context packet for the voice command model (voice intents stage 2, 2026-12-08; proposal section 3.3). What the model sees besides
   the utterance and the chat list, so "that chat", "it", "the one you just made" and "no, the other one" can resolve:
   - the open chat: its state, and the waiting card's kind and first line when there is one
   - the end of Claude's last reply (about 400 characters) and the chats its last turn linked to or dispatched (ids found in its text
     and tool results that are in the list)
   - what is on screen, as the page reported it with the utterance (viewer file, desktop, pane)
   - the last voice command and how long ago
   All from memory (the chat's own event log); no IO. */
import { speakable } from './voice-text.mjs';

const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const text = (x) => (typeof x === 'string' ? x : x == null ? '' : JSON.stringify(x));

// the chats the conversation just pointed at, newest mention first: ids in Claude's replies, its tool calls and their results, and the
// chats build's status updates name ("[Status update from build ...]" quotes their titles), over the last few turns (2026-12-08 incident:
// "switch to that chat" after a status update named the chat, while the reply itself had no link). textOnly: links in Claude's own words
// in its last turn only (a soft "open it"; a list_chats result names every chat).
const STATUS = /^\s*\[Status update from build/;
export function linkedChats(v, rows, { textOnly = false } = {}) {
	const ids = new Set(rows.map((r) => r.id)), byTitle = new Map(), seen = [], evs = v.events || [];
	for (const r of rows) { const k = String(r.title || '').trim().toLowerCase(); if (!byTitle.has(k)) byTitle.set(k, r.id); } // newest of same-named chats
	const add = (list) => { for (const id0 of list) { const id = id0.toLowerCase(); if (id !== v.id && ids.has(id) && !seen.includes(id)) seen.push(id); } };
	const known = (s) => [...new Set((s.match(UUID_G) || []).map((x) => x.toLowerCase()).filter((x) => ids.has(x) && x !== v.id))];
	let turns = 0;
	for (let i = evs.length - 1, n = 0; i >= 0 && n < 160; i--) {
		const ev = evs[i]; if (ev.parent) continue; n++; // subagents' own events are not the conversation
		if (ev.t === 'user') {
			const t = text(ev.text);
			if (STATUS.test(t)) { if (!textOnly) add([...t.matchAll(/^- "([^"\n]{3,160})"/gm)].reverse().map((q) => byTitle.get(q[1].trim().toLowerCase())).filter(Boolean)); continue; } // the reported chats: each line's heading, newest last
			if (ev.midTurn || ev.synthetic) continue;
			if (n > 1 && (textOnly || ++turns >= 3)) break; // the start of the last turn (textOnly), or of the third one back
			continue;
		}
		const last = turns === 0; // older turns: Claude's own words only; tool calls and results count in the last turn
		const s = ev.t === 'assistant' ? (ev.blocks || []).filter((b) => b.type === 'text' || (!textOnly && last)).map((b) => text(b.text ?? b.input)).join(' ') : ev.t === 'tool_result' && !textOnly && last ? text(ev.content ?? ev.text) : '';
		const k = known(s); if (k.length > 2 && (ev.t !== 'assistant' || !last)) continue; // a listing (list_chats) names many chats: none of them is "that chat"
		add(k.reverse()); // the last mention in an event is the newest
	}
	return seen.map((id) => rows.find((r) => r.id === id));
}
// the waiting card in v, if any: { kind, text }
export function waitingCard(v, kind = null) { // kind: only a card of that type
	const pend = v.live?.pending; if (!pend?.size) return null;
	for (let i = (v.events?.length || 0) - 1, n = 0; i >= 0 && n < 60; i--, n++) {
		const ev = v.events[i];
		if ((ev.t === 'question' || ev.t === 'permission' || ev.t === 'plan') && (!kind || ev.t === kind) && pend.has(ev.reqId)) {
			const t = ev.t === 'question' ? (ev.questions || [])[0]?.question : ev.t === 'permission' ? `${ev.tool}: ${text(ev.input?.command || ev.input?.description || ev.input).slice(0, 160)}` : 'a plan to approve';
			return { kind: ev.t, reqId: ev.reqId, text: String(t || '').slice(0, 200), ev };
		}
	}
	return null;
}
// -> { lines: string for the prompt, linked: [rows] }
export function contextFor(voice, v, rows, { screen, last } = {}) {
	const label = (id) => { const i = rows.findIndex((r) => r.id === id); return i >= 0 ? `c${i + 1}` : null; };
	const st = v.live ? (v.live.working ? 'working' : v.live.pending?.size ? 'waiting for an answer' : 'idle') : 'idle';
	const card = waitingCard(v), linked = linkedChats(v, rows).slice(0, 5);
	const reply = speakable(voice.lastReplies(v, 1)[0] || '').slice(-400);
	const out = [`Open chat: ${label(v.id) || 'not in the list'}, ${st}${card ? `; waiting card (${card.kind}): ${card.text}` : ''}`];
	if (reply) out.push(`The assistant's last reply ended: ${JSON.stringify(reply)}`);
	if (linked.length) out.push(`Chats the conversation just linked to, started or reported on (newest first): ${linked.map((r) => label(r.id)).join(', ')}`);
	if (screen) out.push(`On screen: ${String(screen).slice(0, 200)}`);
	if (last && Date.now() - last.at < 120_000) out.push(`Last voice command, ${Math.round((Date.now() - last.at) / 1000)} s ago: ${last.name}${last.to ? ` (opened ${label(last.to) || 'a chat'})` : ''}`);
	return { lines: out.join('\n'), linked };
}
