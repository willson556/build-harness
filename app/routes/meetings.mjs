// Meeting records (lib/meeting-records.mjs): browse, read, rename/move, and ask for minutes. /api/meetings is the list of
// stretches of chats, /api/meeting/<session>/… (routes/meeting.mjs) is the live panel of one chat.
import { createReadStream } from 'node:fs';
import { parseRange } from '../lib/meeting-audio.mjs';
import { json, body, HttpError } from '../lib/http.mjs';
import { glossaryRoutes } from './meetings-glossary.mjs';
import { loadState, editSpeakers, undoEdit, peopleOf, splitSpeaker } from '../lib/meeting-edit.mjs';

const MID = /^[0-9a-f]{8}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHOT = /^\d+-[a-z0-9]{1,8}\.(jpg|png)$/; // what Meeting.shot() names a picture; nothing else is served

export function meetingsRoutes({ records, glossary, meeting, hosts = null, store = null, insights = null }) {
	const retranscriber = () => records.retranscriber;
	// what the page needs about a record beyond the file: whether it is a host's (no chat yet), and its chats as {id, title} (chats gone from the store are left out)
	const isHost = (r) => Boolean(store?.session(r.session)?.meetingOnly);
	const dress = (r) => ({ ...r, host: isHost(r), chats: (r.chats || []).filter((id) => store?.session(id)).map((id) => ({ id, title: store.session(id).title || 'Chat' })) });
	const need = () => { if (!hosts) throw new HttpError(503, 'Meetings without a chat are not available.'); return hosts; };
	const fail = (e) => { throw e.status && !(e instanceof HttpError) ? new HttpError(e.status, e.message) : e; };
	const known = (mid) => { if (!records.byMid.has(mid)) throw new HttpError(404, 'no such meeting'); return mid; };
	return [
		...(glossary ? glossaryRoutes({ glossary }) : []),
		// newest first: ?project=&q= (title, minutes and transcript text)&session=<chat id>&limit= (default 100, most 500)
		['GET', '/api/meetings', async ({ res, url }) => {
			const p = url.searchParams;
			const meetings = await records.list({ project: p.get('project') || undefined, q: p.get('q') || '', session: p.get('session') || undefined, limit: p.get('limit') || 100 });
			return json(res, 200, { meetings: meetings.map(dress), projects: records.projects() });
		}],
		// a new meeting with no chat (lib/meeting-host.mjs): {project?} -> {session, project}; its panel is /meeting/?session=<session>
		['POST', '/api/meetings', async ({ req, res }) => {
			const b = await body(req);
			try { return json(res, 201, await need().create({ project: b.project })); } catch (e) { fail(e); }
		}],
		// a host as it is now: {session, project, title, mid, live, on}; 404 once it is a chat (revealed) or gone: the live view then leaves
		['GET', '/api/meetings/host/:session', async ({ res, params }) => {
			await records.init();
			const m = store?.session(params.session); if (!m?.meetingOnly) throw new HttpError(404, 'no such meeting host');
			const mid = records.latestOf(params.session), rec = mid && records.view(mid);
			return json(res, 200, { session: params.session, project: rec?.project || m.meetingProject || 'unfiled', title: rec?.title || m.title || null, mid: mid || null, live: Boolean(rec?.live), on: Boolean(m.meeting) });
		}, { where: { session: UUID_RE } }],
		// a host's own title / folder before its meeting has a record ({title?, project?}); with a record that is renamed or moved too
		['POST', '/api/meetings/host/:session', async ({ req, res, params }) => {
			await records.init(); const h = need(), b = await body(req);
			if (b.title === undefined && b.project === undefined) throw new HttpError(400, 'give a title and/or a project');
			try {
				h.setMeta(params.session, b);
				const mid = records.latestOf(params.session);
				if (mid && records.dirOf(mid)) await records.update(mid, { title: b.title, project: b.project });
				return json(res, 200, { session: params.session, mid: mid || null, record: mid ? records.view(mid) : null });
			} catch (e) { fail(e); }
		}, { where: { session: UUID_RE } }],
		// a chat for this host's meeting (the host itself when the meeting is still on, else a new chat linked to it)
		['POST', '/api/meetings/host/:session/chat', async ({ res, params }) => {
			try { return json(res, 200, await need().chatFor({ session: params.session })); } catch (e) { fail(e); }
		}, { where: { session: UUID_RE } }],
		['POST', '/api/meetings/:mid/chat', async ({ res, params }) => {
			await records.init(); known(params.mid);
			try { return json(res, 200, await need().chatFor({ mid: params.mid })); } catch (e) { fail(e); }
		}, { where: { mid: MID } }],
		['GET', '/api/meetings/:mid', async ({ res, params }) => {
			await records.init();
			const d = await records.detail(known(params.mid));
			if (!d) throw new HttpError(404, 'no such meeting');
			return json(res, 200, dress(insights ? { ...d, insights: await insights.forMeeting(params.mid) } : d));
		}, { where: { mid: MID } }],
		// one of the meeting's screenshots (a hard link in its folder's shots/): the Transcript tab's thumbnails
		['GET', '/api/meetings/:mid/shots/:file', async ({ res, params }) => {
			await records.init(); known(params.mid);
			const f = await records.shotFile(params.mid, params.file);
			if (!f) throw new HttpError(404, 'no such screenshot');
			res.writeHead(200, { 'content-type': f.endsWith('.png') ? 'image/png' : 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
			return createReadStream(f).on('error', () => res.destroy()).pipe(res);
		}, { where: { mid: MID, file: SHOT } }],
		// one kept clip (lib/meeting-audio.mjs): Ogg Opus (or the WAV when the encoder failed), with Range so a player can seek; only lines of this meeting
		['GET', '/api/meetings/:mid/audio/:n', async ({ req, res, params }) => {
			await records.init(); known(params.mid);
			const c = await records.audioFile(params.mid, params.n);
			if (!c) throw new HttpError(404, 'no such clip');
			const head = { 'content-type': c.type, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
			const r = parseRange(req.headers.range, c.size);
			if (r === false) { res.writeHead(416, { ...head, 'content-range': `bytes */${c.size}` }); return res.end(); }
			if (r) { res.writeHead(206, { ...head, 'content-range': `bytes ${r.start}-${r.end}/${c.size}`, 'content-length': r.end - r.start + 1 }); return createReadStream(c.file, r).on('error', () => res.destroy()).pipe(res); }
			res.writeHead(200, { ...head, 'content-length': c.size });
			return createReadStream(c.file).on('error', () => res.destroy()).pipe(res);
		}, { where: { mid: MID, n: /^\d{1,9}$/ } }],
		// delete this meeting's kept audio (the transcript stays)
		['DELETE', '/api/meetings/:mid/audio', async ({ res, params }) => {
			await records.init(); known(params.mid);
			if (retranscriber()?.running(params.mid)) throw new HttpError(409, 'Stop re-transcribing first.');
			try { return json(res, 200, { deleted: await records.deleteAudio(params.mid) }); } catch (e) { throw e.status ? new HttpError(e.status, e.message) : e; }
		}, { where: { mid: MID } }],
		// re-transcribe from the kept clips in the background ({cancel: true} stops it); progress is in GET /api/meetings/:mid (retranscribe)
		['POST', '/api/meetings/:mid/retranscribe', async ({ req, res, params }) => {
			await records.init(); known(params.mid);
			if (!retranscriber()) throw new HttpError(503, 'Re-transcribing is not available.');
			const b = await body(req);
			try { return json(res, 200, b.cancel ? { cancelled: retranscriber().cancel(params.mid), status: retranscriber().status(params.mid) } : { status: await retranscriber().start(params.mid) }); }
			catch (e) { throw e.status ? new HttpError(e.status, e.message) : e; }
		}, { where: { mid: MID } }],
		// rename and/or move: {title?, project?}; answers the new record and the previous title/project (to undo)
		['POST', '/api/meetings/:mid', async ({ req, res, params }) => {
			await records.init(); known(params.mid);
			const b = await body(req);
			if (b.title === undefined && b.project === undefined) throw new HttpError(400, 'give a title and/or a project');
			try { return json(res, 200, await records.update(params.mid, { title: b.title, project: b.project })); }
			catch (e) { throw e.status ? new HttpError(e.status, e.message) : e; }
		}, { where: { mid: MID } }],
		// edit speakers after the fact (lib/meeting-edit.mjs): {action: rename|confirm|reject, spk, name?} | {action: line, n, spk?|name?} (answer: + similar)
		// | {action: lines, ns, spk} | {action: split, spk} (answer: + split) | {action: undo, token}.
		// Works for ended and old meetings (the chat's state is loaded on demand); answers the fresh detail + {undo, merged}
		['POST', '/api/meetings/:mid/speakers', async ({ req, res, params }) => {
			await records.init(); known(params.mid);
			const b = await body(req), rec = records.byMid.get(params.mid).rec;
			await loadState(meeting, rec.session);
			const to = rec.to ?? Infinity;
			let out = {};
			try {
				if (b.action === 'undo') { if (!undoEdit(meeting, rec.session, String(b.token || ''), params.mid)) throw new HttpError(409, 'That change can no longer be undone: the speakers changed since.'); }
				else if (b.action === 'split') out = await splitSpeaker(meeting, rec.session, b.spk, { from: rec.from, to, mid: params.mid });
				else out = editSpeakers(meeting, rec.session, b, { from: rec.from, to, mid: params.mid });
			} catch (e) { throw e.status && !(e instanceof HttpError) ? new HttpError(e.status, e.message) : e; }
			await records.render(params.mid);
			const d = await records.detail(params.mid);
			return json(res, 200, { ...d, people: peopleOf(meeting, meeting.get(rec.session), rec.from, to), changed: out.changed ?? 0, undo: out.undo || null, merged: out.merged || null, emptied: out.emptied || null, similar: out.similar || null, split: out.split || null });
		}, { where: { mid: MID } }],
		// write the minutes now (the final pass; for an old meeting or a failed one): the minutes keeper sets records.writeMinutes
		['POST', '/api/meetings/:mid/minutes', async ({ req, res, params }) => {
			await records.init(); known(params.mid);
			await body(req);
			if (typeof records.writeMinutes !== 'function') return json(res, 503, { error: 'minutes keeper not available' });
			const r = await records.writeMinutes(params.mid);
			return json(res, 200, { ok: true, ...(r && typeof r === 'object' ? r : {}), record: records.view(params.mid) });
		}, { where: { mid: MID } }],
	];
}
