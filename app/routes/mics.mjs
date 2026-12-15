// A page's microphones (lib/mics.mjs): a meeting panel's sources, a conversation bar's mute, the iPhone app's mute (its web page).
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';

export function micsRoutes({ mics, store, UUID }) {
	return [
		['POST', '/api/mics', async ({ req, res }) => {
			const b = await body(req);
			const id = UUID.test(b.session || '') ? b.session : ''; if (!id || !store.session(id)) throw new HttpError(404, 'no such session');
			if (!['convo', 'meeting'].includes(b.kind)) throw new HttpError(400, 'kind must be convo or meeting');
			mics.report(id, { kind: b.kind, client: String(b.client || ''), ua: req.headers['user-agent'], mic: b.mic === true, call: b.call === true, muted: b.muted === true, app: b.app === true });
			return json(res, 200, { mics: mics.list(id) });
		}],
	];
}
