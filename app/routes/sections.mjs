// Custom sidebar sections (lib/sections.mjs; Ben, 2026-12-10). The list also rides on GET /api/sessions (scope=main) as `sections`, so
// every open page (phone, desktop, the iPhone app's web view) picks a change up with the chat list it already reloads on the feed's
// "changed" ping; every write here pings once. Filing a chat: PATCH /api/sessions/:id {section: id | null} (routes/sessions.mjs).
//   GET    /api/sections                       { sections }
//   POST   /api/sections {name, hue?, icon?, at?}   create; {restore: <what DELETE returned>} brings a deleted one back (Undo)
//   PATCH  /api/sections/:id {name?, hue?, icon?}  rename, colour, icon
//   PUT    /api/sections {ids}                 the order (or {id, index} to move one)
//   DELETE /api/sections/:id                   { removed: { section, at, chats } }: the chats go back to their project grouping
//   POST   /api/sections/:id/chats {ids, on?}  file several chats at once (on: false takes them out); unknown ids are skipped
//   PUT    /api/sections/:id/order {ids}   the chats' order inside it (2026-12-11)
//   PUT    /api/sections/layout {keys}     how the pinned projects' groups and the sections interleave under Pinned (2026-12-11)
import { json, body, HttpError } from '../lib/http.mjs';

export function sectionsRoutes({ sections, chat, store, UUID }) {
	const where = { id: /^[a-z0-9]{6,40}$/ };
	const done = (res, code, out) => { chat.pingFeed(); return json(res, code, { ...out, sections: sections.list(), layout: sections.layout() }); };
	return [
		['GET', '/api/sections', async ({ res }) => json(res, 200, { sections: sections.list(), layout: sections.layout() })],
		['PUT', '/api/sections/layout', async ({ req, res }) => { const b = await body(req); sections.setLayout(b.keys); return done(res, 200, {}); }],
		['PUT', '/api/sections/:id/order', async ({ req, res, params }) => { const b = await body(req); return done(res, 200, { order: sections.orderChats(params.id, b.ids) }); }, { where }],
		['POST', '/api/sections', async ({ req, res }) => {
			const b = await body(req);
			if (b.restore) return done(res, 201, { section: sections.restore(b.restore) });
			return done(res, 201, { section: sections.create({ name: b.name, hue: b.hue, icon: b.icon, at: b.at }) });
		}],
		['PUT', '/api/sections', async ({ req, res }) => {
			const b = await body(req);
			if (typeof b.id === 'string' && Number.isInteger(b.index)) { sections.move(b.id, b.index); return done(res, 200, {}); }
			sections.order(b.ids); return done(res, 200, {});
		}],
		['PATCH', '/api/sections/:id', async ({ req, res, params }) => done(res, 200, { section: sections.update(params.id, await body(req)) }), { where }],
		['DELETE', '/api/sections/:id', async ({ res, params }) => done(res, 200, { removed: sections.remove(params.id) }), { where }],
		['POST', '/api/sections/:id/chats', async ({ req, res, params }) => {
			const b = await body(req);
			if (!Array.isArray(b.ids) || b.ids.length > 500) throw new HttpError(400, 'ids: a list of chat ids (500 at most)');
			if (!sections.get(params.id)) throw new HttpError(404, 'no such section');
			const moved = [];
			for (const id of b.ids) {
				if (!UUID.test(String(id))) continue;
				const v = await chat.view(id); if (!v) continue;
				const m0 = store.session(id) || {};
				if (b.on === false) { if (sections.of(id) === params.id) { sections.assign(id, null, { origin: m0.origin || 'adopted', cwd: v.cwd }); moved.push(id); } }
				else if (sections.of(id) !== params.id) { sections.assign(id, params.id, { origin: m0.origin || 'adopted', cwd: v.cwd }); moved.push(id); }
			}
			return done(res, 200, { moved });
		}, { where }],
	];
}
