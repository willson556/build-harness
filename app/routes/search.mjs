// The sidebar's transcript search (lib/search.mjs, through searchSessions() in server.mjs).
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
// ⌃G's search (2026-12-01): files Claude touched (the same index, lib/search.mjs files()) and files opened in the viewer
// (lib/recent-files.mjs: the page records each file it shows, DATA_DIR/recent-files.json).
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { json, body, HttpError } from '../lib/http.mjs';
import { RecentFiles } from '../lib/recent-files.mjs';
import { semanticFor, withTimeout, GONE, semRow } from '../lib/semantic.mjs';
import { rootOf } from '../lib/files.mjs';
import { makeFind, stateOf } from '../lib/find.mjs';
import { lastTurns, openQuestion, clean } from '../lib/peek.mjs';
import { tokens } from '../lib/search.mjs';
import { Muse } from '../lib/muse.mjs';
import { makeFindRefs } from '../lib/find-refs.mjs';
import os from 'node:os';

// files worth reading for the meaning search: not pictures, media, archives or office/PDF files (their text is not plain)
const NOT_TEXT = /\.(png|jpe?g|gif|webp|heic|bmp|ico|tiff?|svgz|mp[34]|m4a|wav|flac|ogg|mov|webm|mkv|avi|pdf|docx?|xlsx?|pptx?|key|numbers|pages|zip|gz|tgz|xz|bz2|7z|rar|tar|jar|dmg|iso|bin|exe|dll|so|dylib|o|a|wasm|onnx|pt|pth|safetensors|gguf|sqlite3?|db|woff2?|ttf|otf|eot|psd|ai|sketch|fig|parquet|npy|npz|pkl|jsonl)$/i;

export function searchRoutes({ searchSessions: wordSearch, search, chat, searchRow, records, HIDDEN, FILE_RULES, FILE_ROOTS = null, DATA, recentFiles = new RecentFiles({ file: path.join(DATA, 'recent-files.json') }), semantic = semanticFor(DATA, { chat, searchRow }), find: shared = null, ACCOUNTS = [], DEFAULT_ACCOUNT = null, accountEnv = null, muse = null, HOME = os.homedir() }) { // server.mjs passes semantic and find (shared with the board's router); the defaults are for tests and other callers
	const shown = (p) => !HIDDEN(p, FILE_RULES); // a path the viewer hides (may hold secrets) is never listed
	// the word search, its answer kept 3 s: the page's chat list and "Similar in meaning" ask the same query at the same time
	const memo = new Map();
	function searchSessions(q, all, limit = 80) {
		const k = `${all ? 1 : 0}|${limit}|${q}`, hit = memo.get(k);
		if (hit && Date.now() - hit.at < 3000) return hit.p;
		const p = wordSearch(q, all, limit); memo.set(k, { at: Date.now(), p });
		p.then((r) => { if (r?.error) memo.delete(k); }, () => memo.delete(k)); // a failed answer is not kept
		if (memo.size > 32) for (const [key, v] of memo) if (Date.now() - v.at >= 3000 || memo.size > 32) memo.delete(key);
		return p;
	}
	// files Claude read or changed in any chat, newest first; a path the viewer hides (may hold secrets) is left out
	async function touchedFiles(q, limit) {
		const rows = await chat.searchRows(false), lim = Math.max(1, Math.min(Number(limit) || 30, 200));
		const r = await search.files(rows.map(searchRow), String(q || '').slice(0, 200), lim * 4 + 40);
		if (r.error) return r;
		const byId = new Map(rows.map((x) => [x.id, x]));
		const ok = r.files.filter((f) => shown(f.path));
		const files = ok.slice(0, lim).map((f) => { const c = byId.get(f.id); return { ...f, title: c?.title || null, project: c?.project || null }; });
		return { files, total: r.total - (r.files.length - ok.length), pending: r.pending };
	}
	// the meetings and files the meaning search keeps embedded: every meeting, files opened in the viewer, files Claude touched (newest
	// 400), never a path the viewer hides; sent to the worker after boot and every 10 minutes (it re-reads only what changed)
	// a file goes in only by the viewer's own rules on its real path (what /api/file checks): inside the folders it may open and not
	// hidden. One realpath at a time; a slow one (stalled share) ends the list there and pauses files for 30 minutes.
	let filesPausedUntil = 0;
	async function semanticDocs() {
		const docs = records?.semanticDocs?.() || [], seen = new Set(), want = [];
		try { for (const it of (await recentFiles.list({ limit: 200 })).items) if (it.kind !== 'dir') want.push(it.path); } catch {}
		try { const rows = await chat.searchRows(false), r = await search.files(rows.map(searchRow), '', 400); for (const f of r.files || []) want.push(f.path); } catch {}
		// paused after a stall: the last list again (dropping files would prune them); none yet (a stall right after boot): send nothing,
		// since the worker's first list also prunes cached files not on it (review, 2026-12-03)
		if (Date.now() < filesPausedUntil) return lastFiles ? docs.concat(lastFiles) : null;
		const before = new Map((lastFiles || []).map((f) => [f.id, f]));
		const files = [];
		for (const p of want) {
			if (!p || seen.has(p) || NOT_TEXT.test(p) || !shown(p)) continue; seen.add(p);
			let real;
			try { real = await withTimeout(fsp.realpath(p), 'realpath'); }
			catch (e) {
				if (e.slow) { filesPausedUntil = Date.now() + 30 * 60_000; return lastFiles ? docs.concat(lastFiles) : null; }
				if (!GONE.has(e.code) && before.has('f:' + p)) files.push(before.get('f:' + p)); // ESTALE/EIO while a share remounts: keep it as it was
				continue;
			}
			if ((FILE_ROOTS && !rootOf(real, FILE_ROOTS)) || !shown(real) || NOT_TEXT.test(real)) continue;
			files.push({ id: 'f:' + p, title: p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p, paths: [real] });
		}
		lastFiles = files;
		return docs.concat(files);
	}
	let lastFiles = null;
	if (semantic) {
		const send = () => semanticDocs().then((d) => { if (d) semantic.docs(d); }).catch(() => {});
		setTimeout(send, 60_000).unref(); setInterval(send, 10 * 60_000).unref(); // after the word index has read the transcripts (20 s), so files Claude touched are known
	}
	// ⌃G's "Similar in meaning" (lib/semantic.mjs, 2026-12-03): chats, meetings and files close in meaning; chats the word search already lists are left out.
	// Quiet when the meaning search is off, still loading the model, or broken: the section just stays hidden.
	let saidErr = false;
	async function similarChats(q, all, limit) {
		q = String(q || '').trim().slice(0, 200);
		if (!semantic) return { items: [], off: true };
		if (q.length < 3) return { items: [] };
		const lim = Math.max(1, Math.min(Number(limit) || 4, 50));
		const rows = await chat.searchRows(all);
		const [r, lex] = await Promise.all([semantic.query(rows.map(semRow), q, lim + 120), searchSessions(q, all, 80)]);
		if (r.error) { if (!saidErr) { saidErr = true; console.error('[semantic]', r.error); } return { items: [], unavailable: r.error }; }
		saidErr = false;
		const listed = new Set((lex.rows || []).map((x) => x.id)), byId = new Map(rows.map((x) => [x.id, x])), items = [];
		for (const h of r.hits) {
			const base = { score: h.score, who: h.who, snip: h.snip };
			if (h.id.startsWith('m:')) { const m = records?.view?.(h.id.slice(2)); if (m) items.push({ kind: 'meeting', mid: m.mid, title: m.title, project: m.project, start: m.start, ...base }); }
			else if (h.id.startsWith('f:')) { const p = h.id.slice(2); if (shown(p)) items.push({ kind: 'file', path: p, name: p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p, ...base }); }
			else if (byId.has(h.id) && !listed.has(h.id)) { const c = byId.get(h.id); items.push({ kind: 'chat', id: h.id, title: c.title, project: c.project, account: c.account, last: c.last, ...(c.archivedRow ? { archived: true } : {}), ...base }); }
		}
		return { items: items.slice(0, lim), total: items.length, pending: r.pending }; // gone files are pruned by the 10-minute sweep (no per-keystroke stat: on a stalled share each would hold a pool thread)
	}
	/* The Quick thought search (js/quick-find.js; lib/find.mjs has the why): chats from the word index ("most words", length-normalised)
	   and the meaning index, fused, archived ones included and ranked lower; the matching projects; the local guess at where the concierge
	   would send the text. One request per pause in typing; the meaning half is skipped when it is off or still loading. */
	const find = shared || makeFind({ chat, search, searchRow, semantic, semRow, tokens }); // lib/find.mjs: server.mjs hands in the one the board's router uses
	const findRefs = makeFindRefs({ chat, search, searchRow, recentFiles, shown, HOME, DATA, FILE_ROOTS, HIDDEN, FILE_RULES, DEFAULT_ACCOUNT }); // files, links and media under the typed words (lib/find-refs.mjs)
	return [
		['GET', '/api/find/refs', async ({ res, url }) => json(res, 200, await findRefs(url.searchParams.get('q'), { account: url.searchParams.get('account') || null, limit: url.searchParams.get('limit') }))],
		// a chat's preview for the long press in the Quick thought search (lib/peek.mjs): its state, kept summary, open question and the last turn, masked
		['GET', '/api/find/peek/:id', async ({ res, params }) => {
			const id = String(params.id || ''); if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(400, 'bad chat id');
			const r = (await chat.searchRows(true)).find((x) => x.id === id); if (!r) throw new HttpError(404, 'no such chat');
			const meta = chat.store?.session?.(id) || {}, turns = await lastTurns(r.file, meta.inj), approval = chat.views?.get(id)?.live?.pending?.size > 0;
			return json(res, 200, { id, title: r.title, project: r.project, account: r.account, state: stateOf(r), pinned: Boolean(r.pinned), archived: Boolean(r.archivedRow), job: r.job ? String(r.job) : null, concierge: Boolean(r.concierge), last: r.last || 0, mark: r.mark || null,
				summary: r.summary ? clean(r.summary, 700) : null, question: openQuestion(meta.asks) || (approval ? 'Waiting for you to approve a step.' : null), user: turns.user, reply: turns.reply });
		}],
		// a short Haiku summary of the chat for the same card (Ben, 2026-12-14: "can we have Haiku write a short summary of the chat?"): the card opens at
		// once with the last messages and this fills in after; chat.summarize keeps it per transcript size + mtime (at most 2 model calls build-wide), masked like the rest
		['GET', '/api/find/peek/:id/summary', async ({ res, params }) => {
			const id = String(params.id || ''); if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(400, 'bad chat id');
			const r = (await chat.searchRows(true)).find((x) => x.id === id); if (!r) throw new HttpError(404, 'no such chat');
			try {
				const out = await chat.summarize({ id: r.id, cwd: r.cwd, account: r.account, status: () => ({ title: r.title }) }, { focus: 'Keep it very short: two or three plain sentences (about 60 words, no bullets, no headings) saying what the chat is about and where it stands now.' });
				return json(res, 200, { id, summary: clean(out.summary, 700), cached: Boolean(out.cached) });
			} catch (e) { return json(res, 200, { id, error: e.status === 409 ? 'Nothing said in it yet.' : 'Could not summarize it.' }); }
		}],
		// the empty sheet's haiku and suggested chat (lib/muse.mjs; Ben, 2026-12-14): one profile's chats, under that profile's login
		['GET', '/api/find/muse', async ({ res, url }) => {
			const want = url.searchParams.get('account'), account = ACCOUNTS.some((a) => a.name === want) ? want : DEFAULT_ACCOUNT || ACCOUNTS[0]?.name || 'personal';
			muse ||= new Muse({ envFor: (name) => (accountEnv ? accountEnv(name) : undefined), cwd: os.homedir(), log: (m) => console.log(m) });
			const rows = (await chat.searchRows(false)).filter((r) => (r.account || DEFAULT_ACCOUNT) === account);
			return json(res, 200, { account, ...(await muse.get(rows, account)) });
		}],
		['GET', '/api/find', async ({ res, url }) => { const { rows, ...r } = await find(url.searchParams.get('q'), url.searchParams.get('account')); return json(res, r.error ? 503 : 200, r); }], // rows: the router's, never sent
		['GET', '/api/similar', async ({ res, url }) => json(res, 200, await similarChats(url.searchParams.get('q'), url.searchParams.get('all') === '1', url.searchParams.get('limit')))],
		['POST', '/api/search', async ({ req, res }) => { const b = await body(req); const r = await searchSessions(b.q, Boolean(b.all), b.limit); return json(res, r.error ? 503 : 200, r); }],
		['GET', '/api/touched-files', async ({ res, url }) => { const r = await touchedFiles(url.searchParams.get('q') || '', url.searchParams.get('limit')); return json(res, r.error ? 503 : 200, r); }],
		['GET', '/api/recent-files', async ({ res, url }) => { const r = await recentFiles.list({ q: url.searchParams.get('q') || '', limit: url.searchParams.get('limit') || 50 }); const items = r.items.filter((x) => shown(x.path)); return json(res, 200, { items, total: r.total - (r.items.length - items.length) }); }],
		['POST', '/api/recent-files', async ({ req, res }) => {
			const b = await body(req);
			if (b.remove === true) return json(res, 200, { removed: await recentFiles.remove(String(b.path || '')) });
			try { return json(res, 200, { item: await recentFiles.add(b) }); } catch (e) { throw e.status ? new HttpError(e.status, e.message) : e; }
		}],
	];
}
