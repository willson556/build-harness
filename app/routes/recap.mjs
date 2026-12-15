// Weekly recap (lib/recap.mjs): the Monday job POSTs it over the control socket (or from this box); reads are open like any list.
import { json, body, HttpError } from '../lib/http.mjs';
import { Recaps, waitingNow, validWeek } from '../lib/recap.mjs';

export function recapRoutes({ DATA, board, store, chat, jobs, notifier, link, recaps = null }) {
	recaps ||= new Recaps({
		dir: `${DATA}/recaps`, link,
		waiting: () => waitingNow({
			cards: async () => (await board.load()).cards,
			asks: () => Object.keys(store.data.sessions).filter((id) => chat.openAsks(id) > 0).map((id) => ({ sid: id, title: store.session(id)?.title || chat.views.get(id)?.sdkTitle || '' })),
			jobs: async () => (await jobs.list()).jobs,
		}),
		send: notifier ? (args) => notifier.external(args, { kind: 'done', why: 'recap', sw: 'RECAP_NOTIFY' }) : null,
	});
	const wrap = (fn) => async (c) => { try { return json(c.res, 200, await fn(c)); } catch (e) { if (e?.status && e.status < 500) throw new HttpError(e.status, e.message); throw e; } };
	return [
		// only a process on this box (the control socket, or TCP from loopback with no X-Forwarded-For) may post one
		['POST', '/api/recap', wrap(async ({ req, who }) => { if (!who.local) throw new HttpError(403, 'only from this machine'); return recaps.post(await body(req)); })],
		['GET', '/api/recaps', wrap(async () => ({ list: await recaps.list() }))],
		['GET', '/api/recaps/:week', wrap(async ({ params }) => { const r = validWeek(params.week) && await recaps.get(params.week); if (!r) throw new HttpError(404, 'no such recap'); return r; })],
	];
}
