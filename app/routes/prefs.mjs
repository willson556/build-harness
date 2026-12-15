// Drafts and the accent colour, shared by every browser (Ben, 2026-11-16); the store and its checks stay in server.mjs (prefsLoad, prefsPut).
import { json, body } from '../lib/http.mjs';

export function prefsRoutes({ prefsLoad, prefsPut }) {
	return [
		['GET', '/api/prefs', async ({ res }) => json(res, 200, await prefsLoad())],
		['PUT', '/api/prefs', async ({ req, res }) => { const b = await body(req); return json(res, 200, await prefsPut(b)); }],
	];
}
