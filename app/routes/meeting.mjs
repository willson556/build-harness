// Meeting mode (lib/meeting.mjs, lib/meeting-watch.mjs): /api/meeting/<session>/…, one row for the whole group because every request first
// checks the chat is in meeting mode (404 otherwise) and an unknown tail is a 404. Moved out of server.mjs's route chain, bodies unchanged.
import { createReadStream, existsSync } from 'node:fs';
import { json, body, sse, raw, HttpError } from '../lib/http.mjs';
import { summaryAsk } from '../lib/meeting.mjs';

export function meetingRoutes({ chat, store, meeting, watcher, mics, UUID, records = null, keeper = null }) {
	const ending = new Map(); // chat id -> End & summarize in progress (until its summary request has gone out)
	return [
		// meeting mode: the transcript stream, an utterance to transcribe (?src=mic|tab&at=<ms its speech began>), or a text line
		['*', '/api/meeting/:id/**', async ({ req, res, url, M, seg }) => {
			const v = await chat.view(seg[2]);
			if (!v || !store.session(v.id)?.meeting) throw new HttpError(404, 'Meeting mode is off for this chat.');
			if (seg[3] === 'events' && M === 'GET') {
				sse(req, res);
				const stop = meeting.listen(v.id, (ev) => { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(ev)}\n\n`); });
				res.write(`data: ${JSON.stringify({ t: 'mics', mics: mics.list(v.id) })}\n\n`); // which microphones are on now, on any device
				req.on('close', stop); return;
			}
			if (seg[3] === 'audio' && M === 'POST') {
				const buf = await raw(req, 25 << 20);
				if (buf.length < 200) throw new HttpError(400, 'empty recording');
				return json(res, 200, { line: await meeting.hear(v.id, buf, { src: url.searchParams.get('src') === 'tab' ? 'tab' : 'mic', at: url.searchParams.get('at') }) });
			}
			// a screenshot of a shared screen (?label=Screen 1&at=<ms>), and the picture back for the panel
			if (seg[3] === 'shot' && M === 'POST') {
				const buf = await raw(req, 8 << 20);
				return json(res, 200, { line: meeting.shot(v.id, buf, { label: url.searchParams.get('label'), at: url.searchParams.get('at') }) });
			}
			if (seg[3] === 'shot' && M === 'GET') {
				const f = meeting.shotFile(v.id, seg[4]);
				if (!f || !existsSync(f)) throw new HttpError(404, 'no such screenshot');
				res.writeHead(200, { 'content-type': f.endsWith('.png') ? 'image/png' : 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
				return createReadStream(f).on('error', () => res.destroy()).pipe(res);
			}
			// keep this meeting's audio or not ({keep: true|false}; null = follow App Settings)
			if (seg[3] === 'keep' && M === 'POST') {
				const b = await body(req);
				if (b.keep !== null && typeof b.keep !== 'boolean') throw new HttpError(400, 'keep is true, false or null');
				return json(res, 200, meeting.setKeep(v.id, b.keep));
			}
			if (seg[3] === 'line' && M === 'POST') {
				const b = await body(req);
				return json(res, 200, { line: meeting.add(v.id, { src: b.src === 'captions' ? 'captions' : 'note', who: b.who, text: b.text, at: b.at }) });
			}
			// how many people are in the meeting ({n}; 0 = let the voices decide): the regroup aims for that many speakers
			if (seg[3] === 'headcount' && M === 'POST') {
				const b = await body(req);
				if (!Number.isInteger(b.n) || b.n < 0 || b.n > 50) throw new HttpError(400, 'n is a whole number from 0 to 50');
				return json(res, 200, { n: meeting.setHeadcount(v.id, b.n) });
			}
			// a name for a speaker (another speaker's name merges the two)
			if (seg[3] === 'speaker' && M === 'POST') {
				const b = await body(req);
				const n = meeting.rename(v.id, b.spk, b.name);
				if (n === null) throw new HttpError(404, 'no such speaker');
				return json(res, 200, { changed: n });
			}
			// the file behind an insight's source chip (the page sends the card's number, never a path)
			if (seg[3] === 'card' && seg[5] === 'source' && M === 'GET') { const f = await watcher.sourceFile(v.id, seg[4]); if (!f) throw new HttpError(404, 'no file for that source'); return json(res, 200, { path: f }); }
			// a watcher card: he asked Claude about it (ask) or dropped it (dismiss)
			if (seg[3] === 'card' && M === 'POST') {
				const b = await body(req);
				const c = watcher.act(v.id, b.id, b.action === 'dismiss' ? 'dismiss' : 'ask');
				if (!c) throw new HttpError(404, 'no such card');
				return json(res, 200, { card: c });
			}
			// Suggest: he pulls one fresh idea from the watcher (shown in the panel through the stream as well)
			if (seg[3] === 'suggest' && M === 'POST') {
				try { return json(res, 200, { card: await watcher.suggest(v.id) }); }
				catch (e) { throw new HttpError(502, `the watcher could not answer: ${e.message}`); }
			}
			// End & summarize: a last regroup, meeting mode off. The minutes keeper writes the final minutes (a stronger model over the whole
			// transcript), then Claude is asked in the chat for a short summary of them; the answer does not wait for that. Without a final
			// pass (off, failed) Claude is asked for the write-up from the transcript, as before. A second press while the first is still
			// working, or its summary request has not gone out, gets the same answer and asks nothing again.
			if (seg[3] === 'end' && M === 'POST') {
				const again = ending.get(v.id);
				if (again) return json(res, 200, (await again).info);
				const run = (async () => {
					const mid = keeper && !keeper.off && records?.view(records.latestOf(v.id))?.live ? records.latestOf(v.id) : null;
					const host = Boolean(store.session(v.id)?.meetingOnly); // a meeting with no chat (lib/meeting-host.mjs): the minutes are the result, no message goes anywhere
					const last = records?.latestOf(v.id) || null;
					const info = await meeting.end(v.id);
					info.mid = last; info.host = host; info.writing = Boolean(host && mid && info.lines);
					info.loose = await watcher.end(v.id);
					store.upsertSession(v.id, { meeting: false, origin: store.session(v.id)?.origin || 'adopted', cwd: v.cwd }); v.pushStatus();
					let done = Promise.resolve();
					if (host) { if (mid && info.lines) done = keeper.finalize(mid, { loose: info.loose }).then(() => {}, (e) => console.warn(`[meeting] final minutes failed: ${e?.message || e}`)); }
					else if (info.lines) {
						const ask = (fin) => chat.message(v, { text: summaryAsk(info, fin), src: 'meeting' }).catch((e) => console.warn(`[meeting] summary request: ${e?.message || e}`));
						done = mid ? keeper.finalize(mid, { loose: info.loose }).then(ask, (e) => { console.warn(`[meeting] final minutes failed: ${e?.message || e}`); return ask(null); }) : ask(null);
					}
					return { info, done };
				})();
				ending.set(v.id, run);
				try { const { info, done } = await run; done.finally(() => ending.delete(v.id)); return json(res, 200, info); }
				catch (e) { ending.delete(v.id); throw e; }
			}
			throw new HttpError(404, 'no such endpoint');
		}, { where: { id: UUID } }],
	];
}
