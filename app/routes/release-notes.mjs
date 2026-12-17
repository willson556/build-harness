// What's new (lib/release-notes.mjs, docs/features/release-notes.md): the #/whats-new page's list, the toast's unseen count, seen,
// the "tell me about updates" setting; entries come from deploy.sh's drop files (a local POST to /ingest reads them at once).
import { json, body, HttpError } from '../lib/http.mjs';

const q = (url, k) => url.searchParams.get(k) || '';
export function releaseNotesRoutes({ notes }) {
	const wrap = (fn) => async (c) => { try { return json(c.res, 200, await fn(c)); } catch (e) { if (e?.status && e.status < 500) throw new HttpError(e.status, e.message); throw e; } };
	return [
		['GET', '/api/release-notes', wrap(({ url }) => notes.list({ offset: q(url, 'offset'), limit: q(url, 'limit') }))],
		['GET', '/api/release-notes/unseen', wrap(({ url }) => notes.unseen(q(url, 'after'), { fresh: q(url, 'fresh') === '1' }))],
		['POST', '/api/release-notes/seen', wrap(async ({ req }) => notes.seen((await body(req)).upTo))],
		['POST', '/api/release-notes/settings', wrap(async ({ req }) => notes.setTell((await body(req)).tell))],
		// deploy.sh's nudge after it wrote a drop file; only a process on this box
		['POST', '/api/release-notes/ingest', wrap(async ({ who }) => { if (!who.local) throw new HttpError(403, 'only from this machine'); return { added: await notes.ingest() }; })],
	];
}
