// /api/sessions/:id/wakes… (lib/wakes.mjs). One function: the caller (route() in server.mjs) passes the request, the decoded path
// segments and what it needs; it answers true when it handled the request.
//   GET    …/wakes                    this chat's wake-ups
//   POST   …/wakes {message, when, deadline_s}   -> {id, label, deadline}
//   DELETE …/wakes/:wid               cancel
//   POST   …/wakes/:wid/fire {note}   fire now, the note becomes the reason
const WID = /^[0-9a-f]{8}$/;
export async function wakesRoute({ req, res, seg, M, who, v, wakes, body, json, HttpError }) {
	if (seg[3] !== 'wakes') return false;
	if (!wakes) throw new HttpError(503, 'Wake-ups are not available on this server.');
	const wid = seg[4];
	if (wid !== undefined && !WID.test(wid)) throw new HttpError(400, 'wake id: 8 hex characters');
	const wrap = async (fn) => { try { return await fn(); } catch (e) { if (e.status && !(e instanceof HttpError)) throw new HttpError(e.status, e.message); throw e; } };
	if (!wid && M === 'GET') return json(res, 200, { wakes: wakes.all(v.id).map((w) => wakes.info(w)) }), true;
	if (!wid && M === 'POST') {
		const b = await body(req);
		const by = b.by === 'cli' || b.by === 'deploy' ? b.by : 'socket';
		const r = await wrap(() => wakes.create(v.id, b, { by }));
		return json(res, 201, { id: r.id, label: r.label, deadline: r.deadline }), true;
	}
	if (wid && !seg[5] && M === 'DELETE') { await wrap(async () => wakes.cancel(v.id, wid)); return json(res, 200, { ok: true, id: wid }), true; }
	if (wid && seg[5] === 'fire' && M === 'POST') {
		const b = await body(req);
		const w = await wrap(() => wakes.fireNow(v.id, wid, typeof b.note === 'string' ? b.note.slice(0, 500) : ''));
		return json(res, 200, { ok: true, wake: wakes.info(w) }), true;
	}
	throw new HttpError(404, 'no such endpoint');
}
