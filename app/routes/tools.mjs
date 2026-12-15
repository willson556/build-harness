// Tools & connectors (lib/tools.mjs): GET the lists, GET one server's tools, PUT one switch, POST check = a live probe of one profile.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';

export function toolsRoutes({ tools, runningBy }) {
	return [
		['GET', '/api/tools', async ({ res, url }) => { const v = await tools.view(url.searchParams.get('account') || null); return json(res, 200, { ...v, running: runningBy() }); }],
		['PUT', '/api/tools', async ({ req, res }) => { const b = await body(req); try { const r = await tools.set(String(b.account || ''), b); return json(res, 200, { ...r, running: runningBy() }); } catch (e) { throw new HttpError(e.status || 500, e.message); } }],
		// one server's or connector's tools as last seen (name, description, read-only/destructive, schema tokens), for its row's drawer
		['GET', '/api/tools/list', async ({ res, url }) => { try { return json(res, 200, await tools.toolsOf(String(url.searchParams.get('account') || ''), String(url.searchParams.get('id') || ''))); } catch (e) { throw new HttpError(e.status || 500, e.message); } }],
		['POST', '/api/tools/check', async ({ req, res }) => { const b = await body(req); try { return json(res, 200, { account: await tools.check(String(b.account || '')), running: runningBy() }); } catch (e) { throw new HttpError(e.status || 500, e.message); } }],
	];
}
