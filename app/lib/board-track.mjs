// Tracked sends (Ben, 2026-12-11: one buildctl `send` tool for every hand-off, "should track as a parameter"). A send to a chat
// named by the caller, or to a new chat in a project it chose, with track: true gets a board card like a dispatched thought but
// without the triage: straight to Doing on that chat, moved on by the chat's status line (Board.sync()), a push when it finishes,
// and listed in recent_updates / the Concierge's status notes (card.from). The chat is told so in a short note (not the full board
// note: it may be in the middle of its own conversation), plus the board's guard lines when they apply (risky words in the text,
// a project with auto: false). Nothing here runs at load.
import { randomUUID } from 'node:crypto';
import { guardNote, riskyWord, inRepo } from './board.mjs';
import { projectFor, folderName } from './default-folder.mjs';
import { USER_S } from './site.mjs';

const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

export const TRACK_NOTE = `(Tracked on ${USER_S} task board. When this is finished, make the very last line of your final message, as plain text, one status line: "Answered: <one line>", "Done: <one line>", "Not done: <reason>", or for code "Merged: …", "Merged and deployed: …" or "Not merged: <reason>". The board moves the card by that line.)`;

// board: a loaded-or-loadable Board. Returns { card, note }: the note goes after the message text.
export async function trackSend(board, { session, text, from = 'concierge', cwd = null, account = null, newChat = false, title = null }) {
	await board.load();
	const body = String(text || '').trim();
	if (!body) throw Object.assign(new Error('nothing to track'), { status: 400 });
	if (!session) throw Object.assign(new Error('session: the chat the work went to'), { status: 400 });
	const cat = board.catalog(), home = board.home();
	const proj = cwd ? projectFor(cwd, cat) : null;
	const held = riskyWord(body, { ship: Boolean(proj?.ship) });
	const askFirst = proj && proj.auto === false && proj.name !== 'Home' ? proj.name : null;
	const projectName = proj?.name || (cwd ? folderName(cwd, cat, home) : null);
	const now = Date.now();
	const c = { id: randomUUID().slice(0, 8), text: body.slice(0, 4000), title: clip(title || body, 80), col: 'doing', state: 'dispatched', source: 'thought', tracked: true,
		account: account || null, from: from ? clip(from, 80) : null, created: now, updated: now, session, newChat: Boolean(newChat), dispatchedAt: now, ship: Boolean(proj?.ship),
		proposal: { projectName, project: proj?.path || null, where: newChat ? `New chat in ${projectName || 'its folder'}` : 'Sent to a chat by name', reason: 'Sent by a chat with track: true.' } };
	board.data.cards.unshift(c);
	board.save();
	if (cwd) inRepo(cwd).then((repo) => { if (repo != null && c.repo === undefined) { c.repo = repo; board.save(); } }, () => {});
	board.onChange?.();
	const guard = guardNote({ held, askFirst });
	return { card: c.id, project: projectName, note: [guard, TRACK_NOTE].filter(Boolean).join('\n\n') };
}

// the send itself failed after the card was made: take the card away again (only a tracked card, only while it is still fresh)
export async function untrack(board, id) {
	await board.load();
	const i = board.data.cards.findIndex((c) => c.id === id && c.tracked && c.col === 'doing' && !c.finishedAt);
	if (i < 0) return { removed: false };
	board.data.cards.splice(i, 1); board.save(); board.onChange?.();
	return { removed: true };
}
