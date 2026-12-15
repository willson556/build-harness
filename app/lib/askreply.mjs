// Send a message to a chat and read back that chat's whole reply to it (Ben, 2026-11-18: "send message with reply" for the
// concierge, which used to see only a chat's last line). The message carries a marker, `ask <id>`, in its first line; the
// reply is every text block Claude wrote after that user message, up to the end of the turn that answered it. Used by the
// control-socket routes POST /api/sessions/<id>/ask and GET /api/sessions/<id>/reply (server.mjs) and the buildctl tool
// send with reply: true (tools/build-mcp.mjs; send_message_with_reply before 2026-12-11).
import { randomBytes } from 'node:crypto';
import { USER_NAME, cap } from './site.mjs';
import { openSync, statSync, readSync, closeSync } from 'node:fs';

export const ASK_ID = /^[a-z0-9]{10}$/;
export const newAskId = () => randomBytes(8).toString('base64url').replace(/[^a-z0-9]/gi, '').toLowerCase().padEnd(10, '0').slice(0, 10);
export const marker = (ask) => `ask ${ask}`;
// the line in front of the text, so the chat knows who wrote it and that its answer goes back
export const askText = (ask, text, from, job) => job
	// a scheduled job waking this chat (cjob's `session = "<id>"` jobs, Ben 2026-12-01): its run records the reply as the run's result
	? `[Scheduled job "${job}" (cjob) via build tools; ${marker(ask)}. Your reply to it is recorded as that job's result, so answer it in full in your reply.]\n${text}`
	: `[Message sent from another build chat${from ? ` ${from}` : ''} via build tools; ${marker(ask)}. Your reply to it is returned to that chat, so answer it in full in your reply.]\n${text}`;
export const JOB_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/; // cjob's NAME_RE

const MAX_REPLY = 60_000;

// From a session's event log: where the ask landed and what was said after it.
// -> { delivered, done, failed, error, text, blocks, at }
// `from` (anchorMidTurn) = the event the reply starts after, when that is not the ask's own user event
export function replyAfter(events = [], ask, { from } = {}) {
	const m = `via build tools; ${marker(ask)}.`; // the id is random, so anywhere in the text (a meeting brief may sit ahead of it in a rebuilt log)
	const at = events.findIndex((e) => e.t === 'user' && typeof e.text === 'string' && e.text.includes(m));
	if (at < 0) return { delivered: false, done: false, text: '', blocks: 0, at };
	// `cut` = how many of the parts came before the turn's last tool call: those are narration written while it worked ("I'll start
	// from master", "Fixing the test"), the rest is its final answer (Ben, 2026-11-30: the reply card showed the narration)
	const parts = []; let done = false, failed = false, error = null, cut = 0;
	for (let i = (from ?? at) + 1; i < events.length; i++) {
		const e = events[i];
		if (e.t === 'assistant' && !e.parent && !e.synthetic) for (const b of e.blocks || []) { if (b.type === 'text' && b.text?.trim()) parts.push(b.text.trim()); else if (b.type === 'tool_use') cut = parts.length; }
		else if (e.t === 'result') { done = true; failed = Boolean(e.isError || e.preempted); if (failed) error = e.preempted ? 'cut short: another chat interrupted this turn with a message of its own (preempt); the reply so far is incomplete' : e.text || (e.errors || []).join('; ') || e.subtype || 'the turn failed'; break; }
		else if (e.t === 'error' && !error) error = e.text || 'error';
		// a log rebuilt from the transcript has no result events: the next message that started a turn of its own ends this one
		// (a word typed into the running turn, `midTurn`, does not)
		else if (e.t === 'user' && !e.midTurn) { done = true; break; }
	}
	const clip = (t) => t.length > MAX_REPLY ? `${t.slice(0, MAX_REPLY)}\n[... cut at ${MAX_REPLY} characters]` : t;
	// no text after its last tool call (it ended on a tool): its last text block stands as the answer
	if (cut >= parts.length) cut = Math.max(0, parts.length - 1);
	// the two parts share one cap, the final answer first, so the note stays as long as the whole reply could be
	const text = clip(parts.join('\n\n')), final = clip(parts.slice(cut).join('\n\n'));
	const room = MAX_REPLY - final.length, early = parts.slice(0, cut).join('\n\n');
	const narration = room <= 0 || !early ? '' : early.length > room ? `${early.slice(0, room)}\n[... cut at ${room} characters]` : early;
	return { delivered: true, done, failed, error, text, final, narration, split: cut > 0, blocks: parts.length, at };
}

/* An ask delivered INTO a running turn (the default since 2026-11-19) is logged when build sends it, but the CLI only takes it
   in at its next step: with the result of the tool that is running (a `queued_command` attachment in the transcript, chained
   by parentUuid to that tool result), or, if the turn ended first, as the prompt of a new turn. Text written in between is
   not the reply, and the result of a turn that never saw it must not end it. The live stream does not say when it was taken
   in (no replay of mid-turn messages, SDK 0.3.325), so the transcript is read: -> the event index the reply starts after,
   or null while the CLI has not taken it in. Cached on the user event; a miss is retried when the file has grown. */
const TAIL = 8 << 20, OVERLAP = 2 << 20;
export function anchorMidTurn(v, ask, at, { read } = {}) {
	const ev = v.events[at];
	// cached as the event itself, not its index: emit() trims the oldest events of a long log, which shifts every index
	if (ev.anchorEv) { const i = v.events.indexOf(ev.anchorEv); if (i >= 0) return i; delete ev.anchorEv; }
	let raw = '';
	if (read) raw = read();
	else {
		const file = v.mgr?.pathFor?.(v.id, v.cwd, v.account);
		let size; try { size = statSync(file).size; } catch { return null; }
		if (ev.anchorSize === size) return null; // nothing written since the last look: no read at all
		// only what is new since the last look (plus an overlap, so an attachment and the tool result it hangs off stay together)
		const from = Math.max(0, size - TAIL, ev.anchorSize != null ? ev.anchorSize - OVERLAP : 0);
		try { raw = readRange(file, from, size); } catch { return null; }
		ev.anchorSize = size;
	}
	const m = `via build tools; ${marker(ask)}.`;
	const lines = []; const parentOf = new Map();
	for (const l of raw.split('\n')) {
		if (!l.includes('"uuid"')) continue;
		let o; try { o = JSON.parse(l); } catch { continue; }
		if (o.uuid) parentOf.set(o.uuid, o.parentUuid || null);
		if (l.includes(m)) lines.push(o);
	}
	const known = new Map(); for (let i = at + 1; i < v.events.length; i++) if (v.events[i].uuid) known.set(v.events[i].uuid, i);
	const climb = (u) => { for (let n = 0; u && n < 50; u = parentOf.get(u), n++) if (known.has(u)) return known.get(u); return null; };
	let anchor = null;
	for (const o of lines) {
		if (o.type === 'attachment' && o.attachment?.type === 'queued_command') anchor = climb(o.parentUuid); // taken in with a tool result
		else if (o.type === 'user' && !o.isMeta) {
			// the turn ended before it was seen and it started a turn of its own: the reply starts after the result of the turn
			// its line follows (its parent), which is not always the first result after it was sent (another message may have gone first)
			const k = climb(o.parentUuid) ?? at;
			const r = v.events.findIndex((e, i) => i > k && e.t === 'result');
			if (r >= 0) anchor = r;
		}
		if (anchor != null) break;
	}
	if (anchor == null) return null;
	ev.anchorEv = v.events[anchor]; return anchor;
}
function readRange(file, from, to) {
	const fd = openSync(file, 'r');
	try { const buf = Buffer.alloc(to - from); readSync(fd, buf, 0, to - from, from); return buf.toString('utf8'); }
	finally { closeSync(fd); }
}

// The ask's state in a live view: one of
//   replied  - the turn that took it ended; `reply` is all of it (`background: true` when a background job is still running
//              in that chat, whose result may come in a later turn)
//   waiting  - the chat is asking Ben something (a question card or an approval): `reply` so far, `question`
//   working  - still on it (`reply` so far)
//   queued   - not delivered yet (behind its current turn, a full slot or a restart)
//   held     - not delivered and stopped: Ben pressed Stop, or a send failed; it goes only when he sends it
//   failed   - the turn ended in an error, or the process stopped without finishing
//   unknown  - never seen in this chat (wrong id, or the log was rebuilt without it)
export function askState(v, ask, meta = {}) {
	let r = replyAfter(v.events, ask);
	if (r.delivered && v.events[r.at]?.midTurn) {
		const from = anchorMidTurn(v, ask, r.at);
		// not taken in yet: it waits for the chat's next step (a card it shows is not about this ask)
		if (from == null) return v.live ? { status: 'working', seen: false, reply: '' } : { status: 'failed', error: 'the chat stopped before it took the message in', reply: '' };
		r = replyAfter(v.events, ask, { from });
	}
	const live = v.live, state = live ? live.state() : 'asleep';
	const bg = live?.tasks ? [...live.tasks.values()].some((x) => x.background) : false;
	// reply = everything it wrote (the tools' contract); final / narration = the same split at its last tool call (replyNote)
	const base = { reply: r.text, ...(r.split ? { final: r.final, narration: r.narration } : {}) }; // narration may be '' (a final answer that fills the cap)
	if (!r.delivered) {
		const q = (v.queued || []).find((x) => typeof x.text === 'string' && x.text.includes(`via build tools; ${marker(ask)}.`));
		if (q) return { status: q.reason === 'held' ? 'held' : 'queued', reason: q.reason || null, reply: '' };
		// drain() has taken it off the queue and deliver() is waking the process: not logged yet
		if (v.starting) return { status: 'queued', reason: 'starting', reply: '' };
		return { status: 'unknown', reply: '' };
	}
	if (r.done) return r.failed ? { status: 'failed', error: r.error, ...base } : { status: 'replied', ...base, ...(bg ? { background: true } : {}) };
	if (state === 'requires_action') {
		const p = [...live.pending.values()][0] || {};
		return { status: 'waiting', question: p.kind === 'question' ? `a question card for ${USER_NAME}` : p.kind === 'permission' ? `an approval for ${USER_NAME}` : cap(USER_NAME), ...base };
	}
	if (state === 'running' || v.starting) return { status: 'working', ...base };
	// not working and no result event after it (a log rebuilt from the transcript has none): a turn that ended since counts
	if ((meta.lastResultAt || 0) >= (meta.lastUserAt || Infinity)) return { status: 'replied', ...base, ...(bg ? { background: true } : {}) };
	return { status: 'failed', error: r.error || 'the chat stopped without finishing its reply', ...base };
}
