// Moving a chat from the page (Ben, 2026-12-02: "move when idle should also queue for all other move chat ops"): the settings sheet's Move,
// the row menu's Cancel move, and (part C) a drag onto a project group all go through moveChat(). New page code behind init, nothing at load.
import { api, toast, fail } from '/js/core.js';

// the row's tag-line text for a move planned for when the chat goes idle
export function moveWord(s) {
	const m = s.pendingMove; if (!m) return null;
	return `→ ${m.project}${m.account && m.account !== s.account ? ` (${m.account})` : ''} after this turn`;
}
export function initMoveChat({ S, setStatus, loadSessions }) {
/* Move a chat to a folder and/or account from the page (the settings sheet's Move, a drag onto a project group). Every move queues
   (2026-12-02): an idle chat moves at once, a busy one when its work ends (`pending`), so there is no "busy" error. `s` = { id, cwd, account }
   (a sidebar row or the chat's status). Toasts the outcome with Undo (move back, or cancel the plan), refreshes the list and the open
   chat's header, and returns the server's answer ({moved, pending, cancelled, cwd, account, project, created}), or null after showing the error. */
async function moveChat(s, cwd, { account, create = false, undo = false } = {}) {
	let r; const back = { cwd: s.cwd, account: s.account }; // before the open chat's status (often `s` itself) is rewritten below
	try { r = await api('POST', `/api/sessions/${s.id}/move`, { cwd, account, ...(create ? { create: true } : {}) }); } catch (e) { fail(e); return null; }
	if (S.current === s.id && S.status && r.moved) { S.projectName = r.project; S.status.cwd = r.cwd; S.status.account = r.account; setStatus(S.status); }
	const acct = S.accounts.length > 1 ? ` (${r.account})` : '';
	const undoBtn = (run) => (undo ? undefined : { label: 'Undo', run });
	if (r.pending) toast(`Moves to ${r.project}${acct} after this turn`, undoBtn(() => cancelMove(s, { quiet: true })));
	else if (r.moved) toast(`${r.created ? `Made ${r.cwd} and moved` : undo ? 'Moved back' : 'Moved'} to ${r.project}${acct}`, undoBtn(() => moveChat({ ...s, cwd: r.cwd, account: r.account }, back.cwd, { account: back.account, undo: true })));
	else toast(r.cancelled ? 'Move cancelled' : 'It is already there.');
	await loadSessions();
	return r;
}
async function cancelMove(s, { quiet = false } = {}) {
	let r; try { r = await api('POST', `/api/sessions/${s.id}/move`, { cancel: true }); } catch (e) { return fail(e); }
	toast(r.cancelled ? 'Move cancelled' : quiet ? 'Too late to cancel: it has already moved' : 'There is no planned move');
	loadSessions();
}
return { moveChat, cancelMove };
}
