// The concierge (Ben, 2026-11-17): open or create the one pinned Concierge chat (any signed-in caller), and the Quick thought sheet
// (⌃⇧N, New → Quick thought; Ben, 2026-11-19: "route straight to the concierge, instead of going through dispatch"): a message to
// the concierge chat (created the first time), which answers, saves, forwards or dispatches it itself. The board's own box still
// posts to /api/board. If the concierge cannot take it, it goes on the board as before ({to: 'board'}); THOUGHT_CONCIERGE=0 (test
// instances) always does that, so a test never starts a real concierge turn.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3). The socket-only door that dispatches through the
// board's triage (POST /api/board/dispatch) stays with the board routes.
import { json, body, HttpError } from '../lib/http.mjs';
import { openConcierge, findConcierge, postThought } from '../lib/concierge.mjs';
import { THOUGHT_CONCIERGE } from '../lib/config.mjs';

export function conciergeRoutes({ chat, store, board, ACCOUNTS, SCRATCH }) {
	return [
		['GET', '/api/concierge', ({ res }) => { const hit = findConcierge(store); return json(res, 200, { id: hit, url: hit ? `/#/s/${hit}` : null }); }],
		['POST', '/api/concierge', async ({ res }) => { const r = await openConcierge(chat, { cwd: SCRATCH }); return json(res, r.created ? 201 : 200, { ...r, url: `/#/s/${r.id}` }); }],
		['POST', '/api/concierge/thought', async ({ req, res }) => {
			const b = await body(req); const text = typeof b.text === 'string' ? b.text.trim() : '';
			const images = Array.isArray(b.images) ? b.images.filter((i) => i && typeof i.mediaType === 'string' && typeof i.data === 'string').slice(0, 12).map((i) => ({ mediaType: i.mediaType, data: i.data })) : [];
			const files = Array.isArray(b.files) ? b.files.filter((f) => f && typeof f.name === 'string' && typeof f.mediaType === 'string' && typeof f.data === 'string').slice(0, 8).map((f) => ({ name: f.name, mediaType: f.mediaType, data: f.data })) : [];
			if (!text && !images.length && !files.length) throw new HttpError(400, 'nothing to send'); if (text.length > 4000) throw new HttpError(413, 'a quick thought is 4000 characters at most');
			const account = ACCOUNTS.some((a) => a.name === b.account) ? b.account : undefined;
			return json(res, 201, await postThought({ chat, board, cwd: SCRATCH, useConcierge: THOUGHT_CONCIERGE }, { text, account, images, files }));
		}],
	];
}
