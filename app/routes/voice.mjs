// Voice mode (lib/voice.mjs): the /voice/ page's calls, conversation mode's, read-aloud's and the Siri Shortcut's ask and more.
// Moved out of server.mjs's route chain, handler bodies unchanged (architecture review, stage 3).
//   - The old chain matched the RAW path (`p === ...`) and answered anything else under /api/voice with 405 (not a POST) or 404, so a %-escape
//     or a trailing slash is not an endpoint; `exact()` keeps that, which matters for the two Shortcut paths: handle() in server.mjs gates
//     them on the raw path (bearer: true), and a signed-in browser must not be able to reach them through another spelling of it.
//   - bearer: true on /ask and /more is documentation: handle() still enforces it (SHORTCUT_PATHS, shortcutGate in lib/voice.mjs).
import { json, body, sse, raw, HttpError } from '../lib/http.mjs';
import { VOICE_SAMPLE, SVC, lastReplies, replyText } from '../lib/voice.mjs';
import { heardReport } from '../lib/voice-heard.mjs';
import { parseLexicon, DEFAULT_LEXICON } from '../lib/speech-text.mjs';
import { endCheck } from '../lib/voice-turn.mjs';
import { ECHO_LEVELS, wavMs } from '../lib/voice-echo.mjs';
import * as cbx from '../lib/voice-chatterbox.mjs';

export function voiceRoutes({ voice, voiceView, mics, chat, UUID, ORIGINS }) {
	const other = ({ M }) => { if (M !== 'POST') throw new HttpError(405, 'method not allowed'); throw new HttpError(404, 'no such endpoint'); };
	const exact = (path, fn) => (ctx) => (ctx.p === path ? fn(ctx) : other(ctx));
	return [
		['GET', '/api/voice/state', exact('/api/voice/state', async ({ req, res }) => {
			const eng = await voice.engines();
			return json(res, 200, { engines: Boolean(eng), voices: eng?.voices || [], voice: voice.cfg.voice || eng?.voice || null, speed: voice.speed, echo: voice.echoLevel, chatterboxKnobs: voice.cfg.chatterboxKnobs || {}, service: eng ? { version: eng.version || null, stt: eng.stt_model || null, turn: Boolean(eng.turn_model) } : null, token: voice.token, askUrl: `${[...ORIGINS][0]}/api/voice/ask`, kept: await voice.audio.usage() });
		})],
		['GET', '/api/voice/events', exact('/api/voice/events', async ({ req, res, url }) => {
			const v = await voiceView(url.searchParams.get('session'));
			sse(req, res);
			const release = mics.hold(v.id, { client: url.searchParams.get('client'), ua: req.headers['user-agent'] }); // first, so the stream's first status lists it
			const stop = voice.listen(v, (ev) => { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(ev)}\n\n`); }, { embedded: url.searchParams.get('embed') === '1', heard: url.searchParams.get('heard') === '1', stream: url.searchParams.get('stream') === '1' }); // heard=1: this player reports what it played (/heard); stream=1: it plays streamed PCM pieces (lib/voice-tts.mjs)
			req.on('close', () => { stop(); release(); });
			return;
		})],
		// the Siri Shortcut: { text, new? } in, { reply, done, session } out
		['POST', '/api/voice/ask', exact('/api/voice/ask', async ({ req, res }) => {
			const b = await body(req);
			const text = typeof b.text === 'string' ? b.text.trim().slice(0, 4000) : '';
			if (!text) throw new HttpError(400, 'text required');
			return json(res, 200, await (b.stream ? voice.askStream(text, { fresh: Boolean(b.new) }) : voice.ask(text, { fresh: Boolean(b.new) })));
		}), { bearer: true }],
		// the next piece of an answer that `ask` with stream:true began
		['POST', '/api/voice/more', exact('/api/voice/more', async ({ req, res }) => {
			await body(req);
			return json(res, 200, await voice.more());
		}), { bearer: true }],
		// "Try it" in App Settings: one fixed sentence in the current voice and speed, as mp3
		['POST', '/api/voice/sample', exact('/api/voice/sample', async ({ req, res }) => {
			await body(req);
			const buf = await voice.tts(VOICE_SAMPLE);
			res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'no-store' });
			return res.end(buf);
		})],
		['POST', '/api/voice/settings', exact('/api/voice/settings', async ({ req, res }) => {
			const b = await body(req);
			// OpenAI speech was removed 2026-11-27: 'local' is still accepted (an old page sends it) and does nothing; the old openai* fields are ignored
			if (b.engine === 'openai') throw new HttpError(400, 'OpenAI speech was removed; build speaks with the local voice service only');
			if (b.engine !== undefined && b.engine !== 'local') throw new HttpError(400, 'engine must be local');
			if (typeof b.voice === 'string') { const eng = await voice.engines(); if (!eng?.voices.includes(b.voice)) throw new HttpError(400, 'unknown voice'); voice.cfg.voice = b.voice; voice.save(); }
			if (b.speed !== undefined) { const x = Number(b.speed); if (!(x >= 0.75 && x <= 2)) throw new HttpError(400, 'speed must be 0.75 to 2'); voice.cfg.speed = x; voice.save(); }
			if (b.echo !== undefined) { if (!ECHO_LEVELS.includes(b.echo)) throw new HttpError(400, `echo must be one of ${ECHO_LEVELS.join(', ')}`); voice.cfg.echo = b.echo; voice.save(); } // the echo filter (lib/voice-echo.mjs), every device
			if (b.chatterboxKnobs !== undefined) { const k = cbx.cleanKnobs(b.chatterboxKnobs); if (Object.keys(k).length) voice.cfg.chatterboxKnobs = k; else delete voice.cfg.chatterboxKnobs; voice.save(); } // {} = every knob back to the service's default
			if (b.newToken === true) voice.newToken();
			return json(res, 200, { voice: voice.cfg.voice || null, speed: voice.speed, echo: voice.echoLevel, chatterboxKnobs: voice.cfg.chatterboxKnobs || {}, token: voice.token });
		})],
		// Chatterbox presets, knobs and custom voices (lib/voice-chatterbox.mjs): forwards to the speech service. The voice list itself
		// (voice.engines()) is fetched fresh on every /state, so a voice added or deleted here shows at once.
		['GET', '/api/voice/chatterbox', exact('/api/voice/chatterbox', async ({ res }) => json(res, 200, await cbx.catalog(SVC)))],
		['POST', '/api/voice/chatterbox', exact('/api/voice/chatterbox', async ({ req, res, url }) => {
			const label = (url.searchParams.get('label') || '').trim();
			if (!label || label.length > 40) throw new HttpError(400, 'Give the voice a name of 1 to 40 characters.');
			const input = await raw(req, 25 << 20);
			if (input.length < 1000) throw new HttpError(400, 'empty recording');
			const r = await cbx.addVoice(SVC, label, input);
			return json(res, 200, r);
		}), { ctl: 'never' }], // a person's voice is cloned only from the page, behind its consent box: never by a chat
		['DELETE', '/api/voice/chatterbox/:slug', async ({ res, params }) => {
			const slug = String(params.slug || '');
			const unselect = () => { if (voice.cfg.voice === `chatterbox:${slug}`) { voice.cfg.voice = 'chatterbox'; voice.save(); } }; // the voice in use is gone: the default Chatterbox voice
			let r; try { r = await cbx.deleteVoice(SVC, slug); } catch (e) { if (e.status === 404) unselect(); throw e; } // already gone (another browser): not left selected
			unselect();
			return json(res, 200, { ...r, voice: voice.cfg.voice || null });
		}, { where: { slug: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ }, ctl: 'never' }],
		// The voice page. It names its conversation first, then keeps one stream open for everything Claude says in it
		// (words, each sentence as audio, whether Claude is busy), and posts each thing he says as it is heard.
		['POST', '/api/voice/session', exact('/api/voice/session', async ({ req, res }) => {
			const b = await body(req);
			if (b.attach) return json(res, 200, { id: (await voiceView(b.id)).id }); // conversation mode in a chat: that chat, never a new one
			const v = await voice.session({ id: UUID.test(b.id || '') ? b.id : '', fresh: Boolean(b.new) });
			return json(res, 200, { id: v.id });
		})],
		// Read a message aloud (chat page speaker buttons): { session, uuid, block } or { session, last: 1|2 }. The text is taken from the
		// session's own events, never from the request. Answers application/x-ndjson, one { text, data: mp3 base64 } line per sentence, in order.
		['POST', '/api/voice/read', exact('/api/voice/read', async ({ req, res }) => {
			const b = await body(req);
			const v = UUID.test(b.session || '') ? await chat.view(b.session) : null; if (!v) throw new HttpError(404, 'no such session');
			const text = b.uuid ? replyText(v, String(b.uuid), b.block) : lastReplies(v, Number(b.last) === 2 ? 2 : 1).at(-1);
			if (!text) throw new HttpError(404, 'no such message');
			res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
			let gone = false; res.on('close', () => { gone = true; });
			try { for await (const r of voice.readAloud(text, () => gone)) res.write(JSON.stringify({ text: r.text, data: r.buf.toString('base64') }) + '\n'); }
			catch (e) { if (!gone) res.write(JSON.stringify({ error: e.message }) + '\n'); }
			return res.end();
		})],
		['POST', '/api/voice/turn', exact('/api/voice/turn', async ({ req, res, url }) => {
			const arrived = Date.now(), isAudio = /^(audio|video)\//.test(req.headers['content-type'] || '');
			const input = isAudio ? await raw(req, 25 << 20) : await body(req);
			if (isAudio && input.length < 200) throw new HttpError(400, 'empty recording');
			const v = await voiceView(url.searchParams.get('session'));
			// `spoken`: text the page already had transcribed during the pause (/api/voice/stt), checked like a recording
			const text = isAudio ? await voice.stt(input) : String(input.text || '').slice(0, 4000);
			if (isAudio) v.lastSnap = null; // the recording itself came: any snapshot held for this chat is not needed (cleared before hear(): a snapshot of his next words may arrive while it runs)
			// caps: what the sending page can carry out ('page' = show/search/mute; the standalone /voice/ page sends none; absent = the iPhone app
			// or an older page: all); screen: what it shows, for the command model (lib/voice-context.mjs). Query or JSON body.
			const q = (k) => url.searchParams.get(k) ?? (isAudio ? null : input[k] ?? null);
			const caps = q('caps') == null ? null : String(q('caps')).split(',').filter(Boolean).slice(0, 8), screen = q('screen') ? String(q('screen')).slice(0, 300) : null;
			// when the utterance began (server clock), for the echo filter's timing (lib/voice-echo.mjs judgeEcho): the page says how long ago
			// (`ago`, ms); else the snapshot of these words (/stt) arrived right after his speech, so it began about the snapshot's length before
			// that; else a recording that ends with the pause it ended in; else unknown
			const ago = q('ago') == null || q('ago') === '' ? NaN : Number(q('ago')), snap = v.snapTime; v.snapTime = null;
			const start = ago >= 0 && ago <= 120_000 ? arrived - ago : snap && input.spoken === true && snap.text === text.trim() && arrived - snap.at < 30_000 ? snap.at - snap.dur : isAudio ? arrived - wavMs(input) : null;
			const r = await voice.hear(v, text, { start, audio: isAudio || input.spoken === true, src: isAudio ? 'audio' : input.spoken === true ? 'spoken' : 'text', held: url.searchParams.get('held') === '1', near: url.searchParams.get('near') === '1', caps, screen });
			if (isAudio && r.decision) voice.keep(v, r.decision, input).catch(() => {}); // kept after the answer, never before it (lib/voice-audio.mjs)
			else if (input.spoken === true && r.decision) voice.keepSnapshot(v, text, r.decision).catch(() => {}); // the snapshot /stt already got: no second upload
			const { resume, ...out } = r; json(res, 200, out); resume?.(); // an echo that cut Claude off: the reply goes on, after this answer (lib/voice.mjs echoDropped)
			return;
		}), { ctl: 'never' }], // not on the control socket: a chat must never speak for Ben (approve its own card, confirm its own send)
		// What was spoken of each reply in a chat (lib/voice-spoken.mjs): the transcript's Spoken fold. Read from the chat's own log file.
		['GET', '/api/voice/spoken', exact('/api/voice/spoken', async ({ res, url }) => {
			const id = url.searchParams.get('session') || '';
			if (!UUID.test(id)) throw new HttpError(400, 'bad session');
			return json(res, 200, await voice.spoken.read(id));
		})],
		// His pronunciations (lib/speech-text.mjs lexicon; Settings → Conversation): the text form, one "word = how to say it" per line
		['GET', '/api/voice/lexicon', exact('/api/voice/lexicon', async ({ res }) => json(res, 200, { text: Object.entries(voice.lexicon).map(([k, v]) => `${k} = ${v}`).join('\n'), builtIn: DEFAULT_LEXICON }))],
		['POST', '/api/voice/lexicon', exact('/api/voice/lexicon', async ({ req, res }) => {
			const b = await body(req);
			if (typeof b.text !== 'string' || b.text.length > 20000) throw new HttpError(400, 'text: one "word = how to say it" per line');
			const entries = parseLexicon(b.text);
			voice.setLexicon(entries);
			return json(res, 200, { ok: true, count: Object.keys(entries).length });
		}), { ctl: 'never' }],
		// What the player did (lib/voice-heard.mjs): { plays: [{ n, in, dur }], cut, paused }. Small, frequent, never on the turn's path.
		['POST', '/api/voice/heard', exact('/api/voice/heard', async ({ req, res, url }) => {
			const b = await body(req);
			heardReport(await voiceView(url.searchParams.get('session')), b);
			return json(res, 200, { ok: true });
		})],
		// Pre-warm (2026-11-19): the conversation bar calls this when it starts and when he starts talking (see ChatManager.prewarm)
		['POST', '/api/voice/warm', exact('/api/voice/warm', async ({ req, res, url }) => {
			await body(req);
			return json(res, 200, await voice.warm(await voiceView(url.searchParams.get('session'))));
		})],
		// Speculative transcription (2026-11-19): a snapshot of the utterance taken 0.3 s into his pause, transcribed while the
		// detector waits out the rest of it. Nothing is sent to Claude; the page posts the text to /turn if he did not go on talking.
		['POST', '/api/voice/stt', exact('/api/voice/stt', async ({ req, res, url }) => {
			const arrived = Date.now(), input = await raw(req, 25 << 20);
			if (input.length < 200) throw new HttpError(400, 'empty recording');
			const v = await voiceView(url.searchParams.get('session'));
			const text = await voice.stt(input);
			v.snapTime = { at: arrived, dur: wavMs(input), text: String(text || '').trim() }; // when these words were said, if they come to /turn as text
			voice.speculate(v, text, input); // the command model starts now, if these words will need it (lib/voice-commands.mjs)
			return json(res, 200, { text });
		})],
		// Keep a recording (Ben, 2026-12-08: "all my speech audio is retained"; lib/voice-audio.mjs). Recordings /turn or /stt got are kept by
		// the server itself; the page posts here only one it dropped itself (?why=<reason>; ?decision=<id> also works).
		['POST', '/api/voice/keep', exact('/api/voice/keep', async ({ req, res, url }) => {
			const input = await raw(req, 25 << 20);
			if (input.length < 200 || input.subarray(0, 4).toString('latin1') !== 'RIFF') throw new HttpError(400, 'not a WAV recording');
			const v = await voiceView(url.searchParams.get('session'));
			return json(res, 200, await voice.keep(v, null, input, { why: url.searchParams.get('why') || '' }));
		})],
		// show_chat (buildctl, voice intents stage 2; proposal section 6 #6): a chat moves the screen of whoever is looking at it to another chat.
		['POST', '/api/voice/show', exact('/api/voice/show', async ({ req, res }) => {
			const b = await body(req);
			if (!UUID.test(String(b.from || '')) || !UUID.test(String(b.id || ''))) throw new HttpError(400, 'from and id are session ids');
			const from = await chat.view(b.from); if (!from) throw new HttpError(404, 'no such chat');
			return json(res, 200, await voice.show(from, b.id));
		})],
		// The chip's buttons (voice intents stage 2): { decision, how: 'undo' | 'message' } for the voice action just taken in this chat or
		// the one it moved from: Undo reverses it, Send as message reverses it and sends the words to Claude (lib/voice-commands.mjs correction).
		['POST', '/api/voice/correct', exact('/api/voice/correct', async ({ req, res, url }) => {
			const b = await body(req);
			const v = await voiceView(url.searchParams.get('session'));
			return json(res, 200, await voice.correct(v, Number(b.decision), b.how === 'message' ? 'for_claude' : 'undo'));
		}), { ctl: 'never' }], // not on the control socket: a chat must never speak for Ben (approve its own card, confirm its own send)
		// End-of-turn check (2026-12-05, Ben: "ok let's use smart turn"): the utterance so far, 0.2 s into a pause → { turn } (0..1 or
		// null). Nothing is transcribed or sent to Claude; at turn >= 0.9 the page transcribes and ends the turn without waiting out the pause.
		['POST', '/api/voice/endcheck', exact('/api/voice/endcheck', async ({ req, res, url }) => {
			const input = await raw(req, 25 << 20);
			if (input.length < 200) throw new HttpError(400, 'empty recording');
			await voiceView(url.searchParams.get('session'));
			return json(res, 200, { turn: await endCheck(input) });
		})],
		// anything else under /api/voice: not a POST is 405, an unknown POST is 404
		['*', '/api/voice/**', other],
	];
}
