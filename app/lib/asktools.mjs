// Question-card tools for a chat's own Claude (Ben, 2026-11-19: "make question cards optionally block on a timer or
// indefinitely"; "outstanding question cards should be cancellable by the agent"). AskUserQuestion never blocks in build
// (lib/chat.mjs askPostedMsg): the card waits for Ben and his answer arrives later as a message. These two in-process MCP
// tools, on the same `build` server as run_script, let Claude choose otherwise per card:
//   wait_for_answer  holds the turn until Ben answers or declines the card, or until timeout_s runs out (none: until he
//                    answers). Meanwhile the chat is requires_action, like the old blocking card, and the card says Claude
//                    is waiting. The answer comes back as this tool's result, not as a message. After a timeout the card
//                    stays open and his answer arrives as a message as usual. A message he sends meanwhile ends the wait
//                    (ChatManager.message), so nothing is stuck behind a card Claude chose to wait on.
//   cancel_question  withdraws a card he has not answered yet; the card folds to "Withdrawn by Claude".
// Both default to the newest open card of the chat. Auto-allowed in every permission mode (ASK_TOOLS in the session's
// allowedTools): they only touch the chat's own cards.

// cancel_secret (Ben, 2026-11-30: "build agent should be able to cancel waiting for secret prompt") does the same for a secret
// form (request_secret, lib/secrets.mjs): the card folds to "Withdrawn by Claude", Ben can no longer fill it in, and a
// request_secret call still waiting on it (wait_s, or a subagent's) returns at once. Only with the secret tool on.

import { tool } from '@anthropic-ai/claude-agent-sdk';
import { USER_NAME, USER_S, cap } from './site.mjs';
import { z } from 'zod';
import { withdrawSecret, openSecretIds } from './asks.mjs';
import { secretToolOn } from './secrets.mjs';

export const ASK_TOOLS = ['mcp__build__wait_for_answer', 'mcp__build__cancel_question', 'mcp__build__cancel_secret'];
export const MAX_WAIT_S = 7 * 24 * 3600; // a timeout_s over this counts as "until he answers"
// The CLI's own wall-clock limit for one MCP call (MCP_TOOL_TIMEOUT, default 1e8 ms ≈ 28 h) is raised for the build server
// to the most it takes, so "until he answers" really is (lib/chat.mjs sets it on the server entry)
export const SERVER_TIMEOUT_MS = 2147483647;

const text = (s, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: s }] });

export function askTools(live) {
	const mgr = live.mgr, v = live.view;
	const which = (card_id) => (card_id ? String(card_id).trim() : mgr.latestAsk(v.id));
	const tools = [
		tool('wait_for_answer', `Wait for ${USER_S} answer to a question card you posted with AskUserQuestion, holding your turn until they answer. In build, AskUserQuestion returns at once and their answer normally arrives later as a new message; do NOT call this just because you have nothing else to do (then end your turn: their answer starts your next one). Call it only when you were told to wait for their answer, or you are in the middle of something that cannot be stopped and picked up again later. With timeout_s it waits at most that long: if they have not answered by then the card stays open, you get "still open" back, and their answer will arrive later as a message as usual. Without timeout_s it waits until they answer or decline, however long that takes. Returns their answers (with any notes), or that they declined to answer, or that the card was already settled. Defaults to your newest open card.`, {
			card_id: z.string().optional().describe('The card id from the AskUserQuestion result ("Card id: …"). Default: your newest open card.'),
			timeout_s: z.number().optional().describe(`Most seconds to wait. Omit to wait until ${USER_NAME} answers.`)
		}, async ({ card_id, timeout_s }, extra) => {
			const id = which(card_id);
			if (!id) return text('No open question card in this chat to wait for.', true);
			const s = Number(timeout_s);
			const ms = Number.isFinite(s) && s > 0 && s <= MAX_WAIT_S ? Math.max(1, s) * 1000 : 0;
			const r = await mgr.waitAsk(v, id, { ms, signal: extra?.signal });
			if (r.state === 'unknown') return text(`There is no question card ${id} in this chat.`, true);
			if (r.state === 'answered') return text(r.text || `${cap(USER_NAME)} answered card [${id}]: ${JSON.stringify(r.answers || {})}${r.note ? `. Note: ${r.note}` : ''}`);
			if (r.state === 'declined') return text(`${cap(USER_NAME)} declined to answer card [${id}]${r.note ? `, saying: ${r.note}` : ''}. Do not ask the same questions again. Carry on without the answers if you can, choosing what seems most sensible and saying what you chose; if you cannot, say in a line what you would need and stop.`);
			if (r.state === 'withdrawn') return text(`Card [${id}] was withdrawn (cancel_question), so there is no answer to wait for.`);
			if (r.state === 'dismissed') return text(`${cap(USER_NAME)} closed card [${id}] without answering. Do not ask the same questions again; carry on without the answers if you can.`);
			if (r.state === 'open' && r.timedOut) return text(`Card [${id}] is still open: ${cap(USER_NAME)} did not answer within ${+(ms / 1000).toFixed(1)} s. It keeps waiting for them; their answer will arrive later as a message beginning "${cap(USER_NAME)} answered your question card". Carry on with what does not depend on it, or end your turn saying what you are waiting for.`);
			if (r.state === 'open' && r.interrupted) return text(`${cap(USER_NAME)} sent you a message instead of answering card [${id}]; it comes next. The card stays open, and their answer will arrive later as a message. Read their message and do what it asks.`);
			if (r.replaced) return text(`Another wait on card [${id}] took over.`, true);
			return text(`Stopped waiting for card [${id}]. It is still open; their answer will arrive later as a message.`, true);
		}, { alwaysLoad: true }),
		tool('cancel_question', `Withdraw a question card you posted with AskUserQuestion that ${USER_NAME} has not answered yet, when it no longer matters (you found the answer yourself, the plan changed, or you are about to ask a better question). The card closes in their chat marked as withdrawn, and no answer will come for it. Defaults to your newest open card; all: true withdraws every open card of this chat.`, {
			card_id: z.string().optional().describe('The card id from the AskUserQuestion result ("Card id: …"). Default: your newest open card.'),
			all: z.boolean().optional().describe('Withdraw every open card of this chat'),
			reason: z.string().optional().describe('A few words on why, shown on the card')
		}, async ({ card_id, all, reason }) => {
			const ids = all ? Object.entries(mgr.asksOf(v.id)).filter(([, a]) => a?.state === 'open').map(([k]) => k) : [which(card_id)].filter(Boolean);
			if (!ids.length) return text('No open question card in this chat to withdraw.', true);
			const done = [], not = [];
			for (const id of ids) (mgr.withdrawAsk(v, id, reason) ? done : not).push(id);
			if (!done.length) { const a = mgr.asksOf(v.id)[ids[0]]; return text(a ? `Card [${ids[0]}] is no longer open (${a.state}); nothing to withdraw.` : `There is no question card ${ids[0]} in this chat.`, true); }
			return text(`Withdrew ${done.length === 1 ? `card [${done[0]}]` : `${done.length} cards (${done.join(', ')})`}.${not.length ? ` Not open any more: ${not.join(', ')}.` : ''} No answer will come for ${done.length === 1 ? 'it' : 'them'}.`);
		}, { alwaysLoad: true })
	];
	if (secretToolOn()) tools.push(tool('cancel_secret', `Withdraw a secret form you posted with request_secret that ${USER_NAME} has not filled in yet, when you no longer need it (the plan changed, a wrong path or label, or you are about to post a better one). The card closes in their chat marked as withdrawn, nothing is saved, and a request_secret call still waiting on it returns at once. Defaults to your newest open form; all: true withdraws every open form of this chat.`, {
		form_id: z.string().optional().describe('The form id in brackets from the request_secret result ("Secret form posted. [id]"). Default: your newest open form.'),
		all: z.boolean().optional().describe('Withdraw every open secret form of this chat'),
		reason: z.string().optional().describe('A few words on why, shown on the card')
	}, async ({ form_id, all, reason }) => {
		const open = openSecretIds(mgr, v.id);
		const ids = all ? open : [form_id ? String(form_id).trim().replace(/^\[|\]$/g, '') : open[0]].filter(Boolean);
		if (!ids.length) return text('No open secret form in this chat to withdraw.', true);
		const done = [], not = [], busy = [];
		for (const id of ids) { try { (withdrawSecret(mgr, v, id, reason) ? done : not).push(id); } catch (e) { if (e.status !== 409) throw e; busy.push(id); } }
		const also = `${not.length ? ` Not open any more: ${not.join(', ')}.` : ''}${busy.length ? ` ${cap(USER_NAME)} is saving ${busy.join(', ')} right now; its result will arrive as usual.` : ''}`;
		if (!done.length) {
			if (busy.length) return text(`${cap(USER_NAME)} is saving form [${busy[0]}] right now, so it cannot be withdrawn; its result will arrive as usual.`, true);
			const f = mgr.secretsOf(v.id)[ids[0]];
			return text(f ? `Form [${ids[0]}] is no longer open (${f.state}); nothing to withdraw.` : `There is no secret form ${ids[0]} in this chat.`, true);
		}
		return text(`Withdrew ${done.length === 1 ? `secret form [${done[0]}]` : `${done.length} secret forms (${done.join(', ')})`}.${also} Nothing was saved, and no answer will come for ${done.length === 1 ? 'it' : 'them'}.`);
	}, { alwaysLoad: true }));
	return tools;
}
