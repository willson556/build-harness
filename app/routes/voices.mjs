// The voice library (lib/voices.mjs): who is known, merge two, say two are different, forget someone (their voice and every match to it).
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';

export function voicesRoutes({ voices, meeting }) {
	return [
		['GET', '/api/voices', ({ res }) => json(res, 200, { voices: voices.list(), dups: voices.dups() })],
		// "maybe the same person": merge the two (keep one name), or say they are different people
		['POST', '/api/voices/merge', async ({ req, res }) => {
			const b = await body(req);
			if (!meeting.mergeVoices(String(b.keep || ''), String(b.drop || ''))) throw new HttpError(404, 'no such pair of known voices');
			return json(res, 200, { voices: voices.list(), dups: voices.dups() });
		}],
		['POST', '/api/voices/different', async ({ req, res }) => {
			const b = await body(req);
			if (!voices.different(String(b.a || ''), String(b.b || ''))) throw new HttpError(404, 'no such pair of known voices');
			return json(res, 200, { voices: voices.list(), dups: voices.dups() });
		}],
		['DELETE', '/api/voices/:id', ({ res, params }) => json(res, 200, { forgot: meeting.forgetVoice(params.id), voices: voices.list() })],
	];
}
