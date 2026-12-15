// The page's change feed (lib/feed.mjs): one event stream per open page; its first frame is the build version.
import { sse } from '../lib/http.mjs';

export function feedRoutes({ chat, pageVersion }) {
	return [
		['GET', '/api/feed', ({ req, res }) => { sse(req, res); res.write(`data: ${JSON.stringify({ t: 'version', version: pageVersion() })}\n\n`); chat.feed.subscribe(res); req.on('close', () => chat.feed.unsubscribe(res)); return; }],
	];
}
