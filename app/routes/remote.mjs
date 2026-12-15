// The Desktop page's Remote computers sheet (lib/remoteconnect.mjs; Ben, 2026-12-02: "can we think about managing rdp creds and vnc
// creds from the build ui", then "yes build this"). Every route is refused on the control socket (ctl: 'never'): no chat or local
// script can set a password, test a login or open a session through them; chats use the remote_connect tool. A password goes from the
// sheet in ONE request to writeSecret() (new mode-600 file): no route ever answers with it, and neither errors nor logs quote it.
import { json, body, HttpError } from '../lib/http.mjs';
import { NAME_RE } from '../lib/remoteconnect.mjs';
import { secretBody } from '../lib/secrets.mjs';

export function remoteRoutes({ remotes, chat, UUID }) {
	const where = { name: NAME_RE };
	const wrap = (fn) => async (ctx) => { try { return await fn(ctx); } catch (e) { throw e instanceof HttpError ? e : new HttpError(e.status || 500, e.status ? e.message : `Something broke: ${e.code || 'error'}`); } };
	const ping = (sid) => { const v = sid && chat.views.get(sid); if (v) v.pushStatus(); };
	return [
		['GET', '/api/remote', wrap(async ({ res }) => json(res, 200, { ok: !remotes.off, hosts: await remotes.list() })), { ctl: 'never' }],
		// add or change a host; with password, its login file is written too (write-only)
		['POST', '/api/remote', wrap(async ({ req, res }) => {
			const b = await body(req);
			if (b.password != null && typeof b.password !== 'string') throw new HttpError(400, 'password: text');
			if (b.password) secretBody(b.password); // a password that would be refused fails before the host is saved (review: no half-done add)
			let h = await remotes.upsert({ name: b.name, address: b.address, protocol: b.protocol, port: b.port, user: b.user, domain: b.domain, via: b.via, cred: b.cred || undefined }, { by: 'user' });
			if (b.password) h = await remotes.setPassword(h.name, b.password);
			return json(res, 200, { host: h, hosts: await remotes.list() });
		}), { ctl: 'never' }],
		['POST', '/api/remote/:name/password', wrap(async ({ req, res, params }) => {
			const b = await body(req);
			if (typeof b.password !== 'string' || !b.password) throw new HttpError(400, 'password: the new password, as text');
			return json(res, 200, { host: await remotes.setPassword(params.name, b.password) });
		}), { where, ctl: 'never' }],
		['POST', '/api/remote/:name/test', wrap(async ({ res, params }) => json(res, 200, await remotes.test(params.name))), { where, ctl: 'never' }],
		// Ben opens a session himself; with a chat id, the desktop belongs to that chat (docked beside it)
		['POST', '/api/remote/:name/connect', wrap(async ({ req, res, params }) => {
			const b = await body(req);
			const session = UUID.test(b.session || '') ? b.session : null;
			const r = await remotes.connect({ host: params.name, width: b.width, height: b.height, ...(b.rdp ? { skipTunnel: true } : {}) }, { session, by: 'user' });
			ping(session);
			return json(res, 200, r);
		}), { where, ctl: 'never' }],
		['DELETE', '/api/remote/:name', wrap(async ({ res, url, params }) => json(res, 200, { ...(await remotes.remove(params.name, { forget: url.searchParams.get('forget') === '1' })), hosts: await remotes.list() })), { where, ctl: 'never' }]
	];
}
