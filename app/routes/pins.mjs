// The pinned chats' order (a drag in the sidebar). Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';

export function pinsRoutes({ chat }) {
	return [
		['PUT', '/api/pins', async ({ req, res }) => { const b = await body(req); if (!Array.isArray(b.ids)) throw new HttpError(400, 'ids: a list of session ids'); return json(res, 200, chat.setPinOrder(b.ids)); }],
	];
}
