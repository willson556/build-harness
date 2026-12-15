// Following work (lib/follows.mjs): a chat that started work offers (or takes) its updates; Ben switches it on the step or in the
// chat's settings. POST is control-socket only (the chat that started the work); a follow is switched by anyone signed in.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';
import { FOLLOW_TOOLS } from '../lib/follows.mjs';

export function followsRoutes({ chat, store, follows, UUID, prefsLoad }) {
	return [
		['POST', '/api/follows', async ({ req, res, who }) => {
			if (!who.ctl) throw new HttpError(403, 'only on the control socket'); const b = await body(req);
			if (!UUID.test(b.from || '')) throw new HttpError(400, 'from: the session id of the chat that follows');
			if (b.target != null && !UUID.test(b.target)) throw new HttpError(400, 'target: a session id');
			if (b.target && !store.session(b.target) && !chat.views.has(b.target)) throw new HttpError(404, 'no such chat');
			if (!store.session(b.from) && !chat.views.has(b.from)) throw new HttpError(404, 'the following chat is not a build chat');
			const tool = FOLLOW_TOOLS.includes(b.tool) ? b.tool : 'manual';
			// the concierge already hears about everything it dispatches (its status notes; Ben chose "only its own")
			if ((tool === 'dispatch' || (typeof b.card === 'string' && b.card)) && store.session(b.from)?.concierge) return json(res, 200, { skipped: 'the concierge gets status notes on its board cards already (dispatched or tracked sends)' });
			const on = typeof b.follow === 'boolean' ? b.follow : undefined;
			const r = follows.add({ watcher: b.from, target: b.target || null, card: typeof b.card === 'string' && /^[0-9a-f]{8}$/.test(b.card) ? b.card : null, tool, title: typeof b.title === 'string' ? b.title : null, on, by: 'chat', until: ['done', 'turn', 'always'].includes(b.until) ? b.until : null, dflt: (await prefsLoad()).followDefault === true });
			chat.views.get(b.from)?.pushStatus();
			return json(res, 201, r);
		}],
		['GET', '/api/follows', ({ res, url }) => { const w = url.searchParams.get('watcher'); if (!UUID.test(w || '')) throw new HttpError(400, 'watcher: a session id'); return json(res, 200, { follows: follows.list(w) }); }],
		['PATCH', '/api/follows/:id', async ({ req, res, who, params }) => {
			const b = await body(req);
			if (!b.stop && typeof b.on !== 'boolean') throw new HttpError(400, 'on: true or false (or stop: true)');
			const r = b.stop ? follows.stop(params.id) : follows.set(params.id, b.on, who.ctl ? 'chat' : 'ben');
			chat.views.get(follows.get(params.id)?.watcher)?.pushStatus();
			return json(res, 200, r);
		}, { where: { id: /^[0-9a-f]{8}$/ } }],
	];
}
