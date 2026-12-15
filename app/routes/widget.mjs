// The iPhone app's widgets (lib/widget.mjs): the snapshot it shows, read when the app opens. ?n= rows per section, pinned and recent (1-60;
// default the push's 8): the app asks for 40, which also fill the One-chat widget's chat picker.
import { json } from '../lib/http.mjs';

export function widgetRoutes({ widget }) {
	return [
		['GET', '/api/widget', async ({ res, url }) => { const n = Math.round(Number(url.searchParams.get('n'))); return json(res, 200, await widget.snapshot(n >= 1 ? Math.min(60, n) : undefined)); }],
	];
}
