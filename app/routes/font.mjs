// Fonts from Google Fonts (lib/fonts.mjs): POST /api/font installs a family on the server, /userfonts/<slug>/<file> serves it.
// Moved out of server.mjs unchanged (architecture review, stage 3).
import path from 'node:path';
import { json, body, file, HttpError } from '../lib/http.mjs';
import { installFont } from '../lib/fonts.mjs';

export function fontRoutes({ DATA }) {
	const safe = /^(?!.*\.\.)[\w.-]+$/; // letters, digits, . _ - and no ".." anywhere
	return [
		['POST', '/api/font', async ({ req, res }) => { const b = await body(req); return json(res, 200, await installFont(DATA, b.link, (status, message) => { throw new HttpError(status, message); })); }],
		[['GET', 'HEAD'], '/userfonts/:slug/:file', ({ res, params }) => file(res, path.join(DATA, 'fonts', params.slug, params.file), { 'cache-control': 'public, max-age=31536000, immutable' }), { where: { slug: safe, file: safe } }],
	];
}
