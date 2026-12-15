// The Markdown canvas's writes (lib/canvas.mjs; the viewer's edit mode, public/js/canvas.js). Ben's, from his page only (ctl: 'never'):
// chats edit files with their own tools, never through these. Spread into the files routes (routes/files.mjs), which also add
// `writable` and `hash` to a Markdown file's /api/file answer.
import { json, body, HttpError } from '../lib/http.mjs';

const wrap = (fn) => async ({ req, res }) => {
	const b = await body(req);
	if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'expected a JSON object');
	try { return json(res, 200, await fn(b)); } catch (e) { if (e?.status && e.status < 500) throw new HttpError(e.status, e.message); throw e; }
};

export function canvasRoutes({ canvas }) {
	const never = { ctl: 'never' };
	return [
		['PUT', '/api/canvas/save', wrap((b) => canvas.save(b)), never],
		['POST', '/api/canvas/backup', wrap((b) => canvas.backupText(b)), never],
	];
}
