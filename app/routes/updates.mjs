// In-app updates (lib/updates.mjs; docs/features/packaging.md "Updates"). `supported: false` everywhere there is no updater sidecar.
import { json, body } from '../lib/http.mjs';

export function updatesRoutes({ updates }) {
	const fail = (res, e) => json(res, e.status || 502, { error: e.message });
	return [
		['GET', '/api/updates', async ({ res }) => { await updates.load(); await updates.refreshStatus(); return json(res, 200, updates.view()); }],
		// read the release list now ("Check now")
		['POST', '/api/updates/check', async ({ res }) => { try { return json(res, 200, await updates.check({ manual: true })); } catch (e) { return fail(res, e); } }],
		// "Update now": skips the quiet-hours window, never the wait for idle
		['POST', '/api/updates/now', async ({ res }) => {
			try {
				await updates.load(); if (!updates.supported) return json(res, 409, { error: 'Updates are not set up on this install.' });
				if (!updates.state.available) await updates.check({ manual: true });
				const a = updates.state.available; if (!a) return json(res, 200, { ...updates.view(), upToDate: true });
				return json(res, 200, await updates.start(a.version, { force: true }));
			} catch (e) { return fail(res, e); }
		}],
		['POST', '/api/updates/pause', async ({ req, res }) => { try { const b = await body(req); return json(res, 200, await updates.pause(b.paused !== false)); } catch (e) { return fail(res, e); } }],
		['POST', '/api/updates/channel', async ({ req, res }) => { try { const b = await body(req); return json(res, 200, await updates.setChannel(b.channel)); } catch (e) { return fail(res, e); } }],
		['POST', '/api/updates/dismiss', async ({ req, res }) => { try { const b = await body(req); return json(res, 200, await updates.dismiss(b.what)); } catch (e) { return fail(res, e); } }],
		['POST', '/api/updates/cancel', async ({ res }) => { updates.cancelWait(); return json(res, 200, { ok: true }); }],
	];
}
