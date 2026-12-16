// Passkeys / Face ID lock (lib/auth.mjs). The most sensitive routes, moved out of server.mjs's route chain unchanged (architecture
// review, stage 3). Every row is `ctl: 'never'` (the control socket never manages passkeys; handle() in server.mjs also refuses
// /api/auth/ there before routing) and `open: true` (reachable while locked: how a locked-out page unlocks; OPEN_WHILE_LOCKED).
// The order of checks is the chain's: not on the socket, GET state, anything but POST is 405, the Origin must be the app's own
// (400), the JSON body, then the endpoint (401 "Unlock first" where it needs an unlocked caller, 404 for an unknown one).
import { json, body, HttpError } from '../lib/http.mjs';

// mayManage: may this caller add or remove passkeys? server.mjs: on the remote listener only after Face ID on that address (a passkey session),
// so never the first one: a paired device must not switch the lock or the approval check off, nor turn the lock on and shut the PC's own
// browser out in Docker (reviews, 2026-12-15). Everyone else: as before.
export function authRoutes({ auth, unlockedBy, ORIGINS, originOk = (req) => ORIGINS.has(req.headers.origin), mayManage = () => true }) {
	const flags = { ctl: 'never', open: true };
	// a POST: Origin check, body, then fn(ctx, b, { unlocked, origin, secure })
	const post = (fn) => async (ctx) => {
		const { req } = ctx;
		const unlocked = unlockedBy(req, ctx.who);
		const origin = req.headers.origin;
		// originOk: ORIGINS on build's own port; on the remote listener the request's own origin, over https only (server.mjs, lib/remote-access.mjs)
		if (!origin || !originOk(req, ctx.who)) throw new HttpError(400, ctx.who?.remote && !ctx.who.https ? 'Passkeys need https: on a plain http address the browser cannot use them.' : 'Passkeys need a browser on the app\'s own address.');
		const secure = origin.startsWith('https:');
		const b = await body(req);
		return fn(ctx, b, { unlocked, origin, secure });
	};
	const need = (unlocked) => { if (!unlocked) throw new HttpError(401, 'Unlock first.'); };
	const manage = ({ req, who }) => { if (!mayManage(req, who)) throw new HttpError(403, 'Passkeys can be added or removed on this address only after Face ID here. Manage them on the PC.'); };
	return [
		['GET', '/api/auth/state', ({ req, res, who }) => { const unlocked = unlockedBy(req, who); return json(res, 200, { hasPasskeys: auth.locked, unlocked: Boolean(unlocked), passkeys: unlocked ? auth.list() : [] }); }, flags],
		['POST', '/api/auth/register/options', post(async (ctx, b, { unlocked, origin }) => { need(unlocked); manage(ctx); return json(ctx.res, 200, await auth.registerOptions(origin)); }), flags],
		['POST', '/api/auth/register/verify', post(async (ctx, b, { unlocked, origin, secure }) => { const { res } = ctx; need(unlocked); manage(ctx); const kid = await auth.registerVerify(origin, b.response, b.deviceName); res.setHeader('set-cookie', auth.cookieFor(kid, secure)); return json(res, 201, { ok: true, passkeys: auth.list() }); }), flags],
		['POST', '/api/auth/login/options', post(async ({ res }, b, { origin }) => json(res, 200, await auth.loginOptions(origin, b.purpose === 'approve' ? 'approve' : 'unlock', String(b.reqId || '')))), flags],
		['POST', '/api/auth/login/verify', post(async ({ res }, b, { origin, secure }) => { const kid = await auth.loginVerify(origin, b.response, 'unlock', ''); res.setHeader('set-cookie', auth.cookieFor(kid, secure)); return json(res, 200, { ok: true }); }), flags],
		['POST', '/api/auth/lock', post(({ res }, b, { secure }) => { res.setHeader('set-cookie', auth.clearCookie(secure)); return json(res, 200, { ok: true }); }), flags],
		['POST', '/api/auth/remove', post((ctx, b, { unlocked, secure }) => { const { res } = ctx; need(unlocked); manage(ctx); auth.remove(String(b.id)); if (!auth.locked) res.setHeader('set-cookie', auth.clearCookie(secure)); return json(res, 200, { passkeys: auth.list() }); }), flags],
		// everything else under /api/auth (also /api/auth itself): not a POST is 405, an unknown POST goes through the Origin and body checks, then 404
		['*', '/api/auth/**', async (ctx) => { if (ctx.M !== 'POST') throw new HttpError(405, 'method not allowed'); return post(() => { throw new HttpError(404, 'no such endpoint'); })(ctx); }, flags],
	];
}
