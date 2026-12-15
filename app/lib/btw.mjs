// /btw side questions (Ben, 2026-12-04, task board: "build should support side chats with /btw"). A quick question about the
// chat that sees its whole context, answers in a card beside the transcript, never interrupts the running turn and never adds
// to the chat's history. This is Claude Code's own /btw: the Agent SDK's Query has an (as yet undocumented, 0.3.325)
// `askSideQuestion(question, { history, signal })` that sends the CLI the `side_question` control request. The CLI answers from
// a fork of the conversation's context with no tools, in parallel with a turn that is running, and writes nothing to the
// transcript (checked 2026-12-04: idle 1.2 s, mid-turn 2.6 s while a Bash step carried on, two at once both answered, a
// resumed process answers from the old context). Follow-ups pass the earlier side Q&A as `history`.
// A chat with no claude process (asleep) is woken the way voice pre-warm does it (ChatManager.prewarm): no turn, no tokens,
// no working slot; the idle sweep puts it back to sleep later. Notes: docs/features/sidebar-and-keyboard.md, "/btw".
import { getSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { inAccount } from './chat.mjs';

export const BTW_MAX = 4000; // characters in a side question
export const BTW_HISTORY = 12; // earlier side Q&A pairs passed along
const BTW_TIMEOUT_MS = 180_000;

const fail = (status, message) => Object.assign(new Error(message), { status });

// what the page sent as history, cut to size: [{ question, response }] strings only, the newest BTW_HISTORY pairs
export function cleanHistory(h) {
	if (!Array.isArray(h)) return [];
	return h.filter((p) => p && typeof p.question === 'string' && typeof p.response === 'string' && p.question.trim() && p.response.trim())
		.slice(-BTW_HISTORY).map((p) => ({ question: p.question.slice(0, BTW_MAX), response: p.response.slice(0, 20_000) }));
}

// mgr: the ChatManager; v: the chat's View. Resolves { answer, synthetic } (answer null when the CLI had none).
export async function askBtw(mgr, v, { question, history = [], signal } = {}) {
	question = String(question || '').trim();
	if (!question) throw fail(400, 'Type a question after /btw.');
	if (question.length > BTW_MAX) throw fail(413, `A side question is at most ${BTW_MAX} characters.`);
	if (!v.live) {
		if (v.moving || v.switching || mgr.store.session(v.id)?.pendingMove) throw fail(409, 'This chat is moving or switching logins. Ask again in a moment.');
		if (mgr.mayRun && !mgr.mayRun(v.cwd)) throw fail(403, 'This instance may only run sessions inside its scratch folder.');
		if (mgr.restartBlocks?.(v)) throw fail(409, 'build is about to restart for an update. Ask again in a minute.');
		if (!v.waking) { // a chat with nothing said yet has nothing to ask about (and waking it would only start an empty process)
			const onDisk = await inAccount(v.account, () => getSessionInfo(v.id, { dir: v.cwd })).catch(() => null);
			if (!onDisk) throw fail(409, 'Nothing has been said in this chat yet, so there is nothing to ask about.');
		}
	}
	const live = await mgr.ensureLive(v);
	if (typeof live.q?.askSideQuestion !== 'function') throw fail(501, 'This version of the Claude Agent SDK has no side questions.');
	if (!live.working) live.lastActivity = Date.now(); // counts as use: the idle sweep leaves it up while the card is read
	const ac = new AbortController(), stop = () => ac.abort();
	signal?.addEventListener('abort', stop, { once: true });
	const timer = setTimeout(stop, BTW_TIMEOUT_MS); timer.unref?.();
	try {
		const r = await live.q.askSideQuestion(question, { history: cleanHistory(history), signal: ac.signal });
		return { answer: r?.response ?? null, synthetic: Boolean(r?.synthetic) };
	} catch (err) {
		const msg = String(err?.message || err);
		if (ac.signal.aborted && !signal?.aborted) throw fail(504, 'The side question took too long. Try again, or ask in the chat.');
		if (/side_question_busy/i.test(msg)) throw fail(409, 'Another side question is still being answered here. Try again in a moment.');
		if (live.ended || v.live !== live) throw fail(409, 'The chat went to sleep or restarted while answering. Ask again.');
		throw fail(502, `The side question failed: ${msg.slice(0, 200)}`);
	} finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}
