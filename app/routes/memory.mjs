// The memory explorer (#/projects; lib/memory.mjs; Ben, 2026-11-30). Reads are open to the control socket like any list; changes
// are Ben's, from his page only (ctl: 'never'): chats edit memory files directly, never through these.
import path from 'node:path';
import { json, body, HttpError } from '../lib/http.mjs';
import { Memory } from '../lib/memory.mjs';
import { memoryDreamDir, memoryTrashDays } from '../lib/config.mjs';
import { execFile } from 'node:child_process';

// memory-dream-unify edits the shared notes nightly and reverts if Ben's part changes during its run: Promote waits for it. Running =
// its unit is active (build's runner, or cjob before the move) or the script itself is executing under bash; a shell or chat that only
// mentions the name does not count (a plain `pgrep -f memory-dream-unify` matched any such command line).
const UNIFY_UNITS = ['build-job@memory-dream-unify.service', 'cjob@memory-dream-unify.service'];
const unifyRunning = () => new Promise((r) => execFile('systemctl', ['--user', 'is-active', ...UNIFY_UNITS], { timeout: 3000 }, (_e, out) => {
	if (/^(active|activating|reloading)$/m.test(String(out || ''))) return r(true);
	execFile('pgrep', ['-f', '^[^ ]*bash [^ ]*/memory-dream-[u]nify( |$)'], { timeout: 3000 }, (e) => r(!e));
}));

const q = (url, k) => url.searchParams.get(k) || '';
// lib/memory.mjs throws MemError {status, message}: the page shows the message as it is
const wrap = (fn) => async (c) => { try { return json(c.res, 200, await fn(c)); } catch (e) { if (e?.status && e.status < 500) throw new HttpError(e.status, e.message); throw e; } };
const post = (fn) => wrap(async (c) => { const b = await body(c.req); if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'expected a JSON object'); return fn(b); });

// live: this instance may write the real profiles (the unit's own DATA_DIR, SHARED_PROMPT_LINK, as for Tools & connectors); a test
// instance writes only stand-in profiles. Chat folders come from the shared, cached session list (no rescan).
export function memoryRoutes({ ACCOUNTS, HOME, PROJECTS, DATA, live, projects, projectName, chat, store, SP, SP_EDIT, projectsFile, memory = null }) {
	memory ||= new Memory({ accounts: ACCOUNTS, home: HOME, root: PROJECTS, projectName, dataDir: DATA,
		shared: SP ? { read: () => SP.readShared(), write: (t) => SP.writeShared(t), editable: Boolean(SP_EDIT), busy: unifyRunning } : null, dreamDir: memoryDreamDir(PROJECTS), live, trashDays: memoryTrashDays(),
		places: () => projects().map((p) => ({ name: p.name, path: p.path })), memlog: chat.memlog, logFile: path.join(DATA, 'memory-log.jsonl'), sharedFile: SP?.SHARED_FILE || '',
		cwds: async () => { const set = new Set(); for (const s of await chat.sessions()) { const c = store.data.sessions[s.sessionId]?.cwd || s.cwd; if (c) set.add(c); } return [...set]; } });
	const never = { ctl: 'never' };
	return [
		['GET', '/api/memory', wrap(() => memory.list())],
		['GET', '/api/memory/folder', wrap(({ url }) => memory.folder(q(url, 'account'), q(url, 'folder')))],
		['GET', '/api/memory/note', wrap(({ url }) => memory.note(q(url, 'account'), q(url, 'folder'), q(url, 'file')))],
		['PUT', '/api/memory/note', post((b) => memory.save(b)), never],
		['POST', '/api/memory/delete', post((b) => memory.remove(b)), never],
		['POST', '/api/memory/undo', post((b) => memory.undo(b)), never],
		['POST', '/api/memory/move', post((b) => memory.move(b)), never],
		['POST', '/api/memory/fix', post((b) => memory.fix(b)), never],
		['POST', '/api/memory/drop', post((b) => memory.drop(b)), never],
		['POST', '/api/memory/merge', post((b) => memory.merge(b)), never],
		['POST', '/api/memory/promote', post((b) => memory.promote(b)), never],
		// a project's entry in the projects file (lib/projects-file.mjs, the dispatcher's facts): the page's Project settings
		['GET', '/api/memory/project', wrap(async ({ url }) => ({ ...(await projectsFile.entry(q(url, 'key'))), accounts: ACCOUNTS.map((a) => a.name) }))],
		['PUT', '/api/memory/project', post((b) => projectsFile.put(String(b.key || ''), b.change, b.before, { accounts: ACCOUNTS.map((a) => a.name) })), never],
	];
}
