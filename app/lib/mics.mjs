/* Which microphones are feeding a chat right now (Ben, 2026-11-18: "for conversation mode and meeting mode, show which mics are
   connected. The mic may be the phone, in which case the conversation is being monitored on a web client, so the web client
   should also be able to share its mic at the same time as the phone").
   Two kinds of entry per chat:
   - convo:   one per open conversation stream (GET /api/voice/events): the browser's conversation bar or /voice/ page, or the
              iPhone app's own audio engine. Held while the stream is open (no expiry). The browser's bar reports its mute
              state (POST /api/mics); the app's web page reports the app's (it knows it, the server does not).
   - meeting: one per meeting panel with a source on, reported by the panel itself (mic and/or call audio), refreshed every
              15 s and dropped after TTL without a refresh (a closed tab whose last report never arrived).
   The device name comes from the User-Agent (deviceLabel); each page knows its own entry by its client id. Nothing is stored. */
const TTL = 40_000;
const ID = /^[A-Za-z0-9_-]{1,40}$/;

// "iPhone app", "Chrome on Mac", "Safari on iPhone"... from a User-Agent
export function deviceLabel(ua = '') {
	ua = String(ua || '');
	if (/BuildApp\//.test(ua) || (!/Mozilla/.test(ua) && /CFNetwork|Darwin/.test(ua))) return 'iPhone app';
	const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
	const br = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox' : /CriOS\/|Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
	if (!os && !br) return 'Another device';
	return br && os ? `${br} on ${os}` : br || os;
}

export class Mics {
	constructor({ ttl = TTL, onChange = () => {}, now = () => Date.now() } = {}) {
		this.ttl = ttl; this.onChange = onChange; this.now = now;
		this.m = new Map(); // session -> Map(key -> entry)
		this.timer = null;
	}
	key(kind, client) { return `${kind}:${client}`; }
	of(session) { let x = this.m.get(session); if (!x) this.m.set(session, (x = new Map())); return x; }
	// a conversation stream opened: held until release() (the stream closing)
	hold(session, { client, ua }) {
		client = ID.test(client || '') ? client : 's' + Math.random().toString(36).slice(2, 10);
		const k = this.key('convo', client), x = this.of(session), was = x.get(k);
		x.set(k, { client, kind: 'convo', device: deviceLabel(ua), muted: was?.muted || false, since: was?.since || this.now(), held: (was?.held || 0) + 1, seen: this.now() });
		this.changed(session);
		return () => {
			const e = this.m.get(session)?.get(k); if (!e) return;
			if (--e.held > 0) return; // a reconnect opened the new stream before the old one closed
			this.m.get(session).delete(k); this.tidy(session); this.changed(session);
		};
	}
	// a page says what its sources are: { kind:'meeting', client, mic, call } (both false = gone), or { kind:'convo', client, muted }
	// for a stream it holds. { kind:'convo', app:true, muted } sets the iPhone app's entries of that chat (from the app's web page).
	report(session, { kind, client, ua, mic, call, muted, app }) {
		const x = this.of(session);
		if (kind === 'convo') {
			let hit = false;
			for (const e of x.values()) {
				if (e.kind !== 'convo' || (app ? e.device !== 'iPhone app' : e.client !== client)) continue;
				hit = true; if (e.muted !== Boolean(muted)) { e.muted = Boolean(muted); this.changed(session); }
			}
			if (!hit) this.tidy(session);
			return hit;
		}
		if (kind !== 'meeting' || !ID.test(client || '')) return false;
		const k = this.key('meeting', client), was = x.get(k);
		if (!mic && !call) { if (was) { x.delete(k); this.tidy(session); this.changed(session); } else this.tidy(session); return true; }
		const e = { client, kind: 'meeting', device: deviceLabel(ua), mic: Boolean(mic), call: Boolean(call), since: was?.since || this.now(), seen: this.now() };
		x.set(k, e);
		if (!was || was.mic !== e.mic || was.call !== e.call || was.device !== e.device) this.changed(session);
		this.sweepSoon();
		return true;
	}
	list(session) {
		this.expire(session);
		return [...(this.m.get(session)?.values() || [])].map(({ client, kind, device, mic, call, muted, since }) =>
			kind === 'convo' ? { client, kind, device, muted, since } : { client, kind, device, mic, call, since }).sort((a, b) => a.since - b.since);
	}
	expire(session) {
		const x = this.m.get(session); if (!x) return false;
		let gone = false;
		for (const [k, e] of x) if (!e.held && this.now() - e.seen > this.ttl) { x.delete(k); gone = true; }
		this.tidy(session);
		return gone;
	}
	tidy(session) { if (this.m.get(session)?.size === 0) this.m.delete(session); }
	changed(session) { try { this.onChange(session); } catch (e) { console.error('[mics]', e); } }
	// meeting reports that stop arriving: noticed within a few seconds of the TTL
	sweepSoon() {
		if (this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = null;
			let more = false;
			for (const s of [...this.m.keys()]) { if (this.expire(s)) this.changed(s); if ([...(this.m.get(s)?.values() || [])].some((e) => !e.held)) more = true; }
			if (more) this.sweepSoon();
		}, Math.min(this.ttl, 10_000));
		this.timer.unref?.();
	}
}
