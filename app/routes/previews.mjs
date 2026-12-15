// Sidebar previews (the tail of each chat's latest message), asked for lazily, 60 ids at a time.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
// `mask: true` (the Quick thought sheet's starter rows, js/quick-find.js, 2026-12-14): every text through redactText, as the sheet's
// search and preview already are (lib/peek.mjs); the sidebar's own call is unchanged.
import { json, body } from '../lib/http.mjs';
import { redactText } from '../lib/secret-scan.mjs';

export function previewsRoutes({ chat, UUID }) {
	return [
		['POST', '/api/previews', async ({ req, res }) => {
			const b = await body(req); const ids = (Array.isArray(b.ids) ? b.ids : []).filter((x) => UUID.test(String(x))).slice(0, 60);
			const previews = await chat.previews(ids);
			return json(res, 200, { previews: b.mask === true ? Object.fromEntries(Object.entries(previews || {}).map(([id, t]) => [id, redactText(String(t || ''))])) : previews });
		}],
	];
}
