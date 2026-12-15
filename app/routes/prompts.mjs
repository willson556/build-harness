// System prompt segments (lib/prompts.mjs; Ben, 2026-11-19): what each kind of chat is told, edited without a rebuild.
// Moved out of server.mjs's route chain; the two PUT rows share one handler that is told which it is (the chain read it off the
// raw path, which a trailing slash on the table's decoded segments would have mixed up).
import { json, body, HttpError } from '../lib/http.mjs';

export function promptsRoutes({ chat }) {
	const put = (which) => async ({ req, res }) => {
		const b = await body(req);
		try { const r = which === 'segment' ? chat.prompts.putSegment(b) : chat.prompts.putKind(b); console.log(`[prompts] ${which} ${b.id || b.kind || 'new'}${b.reset ? ' reset' : b.remove ? ' removed' : ''}`); return json(res, 200, r); }
		catch (e) { throw new HttpError(e.status || 500, e.message); }
	};
	return [
		['GET', '/api/prompts', ({ res }) => json(res, 200, chat.prompts.view())],
		['PUT', '/api/prompts/segment', put('segment')],
		['PUT', '/api/prompts/kind', put('kind')],
	];
}
