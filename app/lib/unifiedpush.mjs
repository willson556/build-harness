/* UnifiedPush for the native Android app "Build" (workspace/android-build; Ben, 2026-12-14). The app is a WebView, which has no Web
   Push, and there is no Firebase: it registers with UnifiedPush (distributor: the ntfy Android app pointed at the user's own ntfy
   server), which gives it an endpoint URL. The app hands the page {status, token: <endpoint URL>, env: 'unifiedpush'} through
   window.buildNative.push, exactly as the iPhone app hands over its APNs token, and the page posts it to POST /api/push/app.
   lib/push.mjs keeps it in `apps` (token = the URL) and sends through this class, which has the same shape as lib/apns.mjs:
   send(device, msg) and sendBackground(device, data) -> { ok, status, reason, gone }.

   Wire format (the contract for the Android app; docs/features/notifications.md): one HTTPS POST per device, body = compact JSON
   (UTF-8, at most 2900 bytes) END-TO-END ENCRYPTED as standard Web Push (RFC 8291, Content-Encoding: aes128gcm) to the p256dh and auth
   keys the app registered, plus the RFC 8030 headers TTL and Urgency. The endpoint is a capability URL and ntfy would otherwise hold plaintext.
     {"t":"notify","title","body","url","tag"?,"badge"?,"build"?:{sid,kind,chat,project,text,card?}}   an alert (the same fields the iPhone
        notification extension reads from the APNs payload: `build` is present only for a chat's event and carries the expanded text and,
        for a question card, card {reqId, question, options, multi, count} for the Reply/answer actions)
     {"t":"widget","v":1,"at","rows":[...],"pinned":{...},"shown":{...}}   a quiet snapshot (lib/widget.mjs), no alert
   Only https endpoints whose host is in UNIFIEDPUSH_HOSTS (lib/config.mjs) are ever contacted: the endpoint comes from a client. */
import webpush from 'web-push'; // only its RFC 8291 encrypt(): no VAPID, the endpoint is a capability URL
import { apnsPayload } from './apns.mjs';
import { fitPayload } from './widget.mjs';

export const BODY_MAX = 4096; // ntfy's message limit
// plaintext budget: the aes128gcm body adds 103 bytes (86 header + 16 tag + 1 delimiter) and ntfy may base64 a binary body (x4/3):
// 2900 + 103 = 3003 bytes, 4004 as base64, both under 4096
export const FIT = 2900;
const TIMEOUT_MS = 10_000;

// cfg: unifiedpushConfig() { hosts, allowHttp }. -> the URL object for an acceptable endpoint, else throws an Error with .status 400
export function checkEndpoint(raw, cfg) {
	let u;
	try { u = new URL(String(raw)); } catch { throw Object.assign(new Error('not a UnifiedPush endpoint URL'), { status: 400 }); }
	if (u.protocol !== 'https:' && !(cfg.allowHttp && u.protocol === 'http:')) throw Object.assign(new Error('a UnifiedPush endpoint must be an https URL'), { status: 400 });
	if (u.username || u.password) throw Object.assign(new Error('a UnifiedPush endpoint cannot carry a login'), { status: 400 });
	const port = u.port || (u.protocol === 'https:' ? '443' : '80'); // an entry `host:443` matches https://host/ (default ports normalised)
	const ok = cfg.hosts.some((h) => (h.includes(':') ? `${u.hostname}:${port}` === h : u.hostname === h));
	if (!ok) throw Object.assign(new Error(`This build server does not accept the push server ${u.host}. In the ntfy app, set the default server to ${cfg.hosts.length === 1 ? cfg.hosts[0] : 'one of ' + cfg.hosts.join(', ')}, then turn notifications on again.`), { status: 400 });
	return u;
}

// the alert body: apnsPayload's text rules and size fitting, repackaged flat
export function notifyBody(msg) {
	const p = apnsPayload(msg);
	const o = { t: 'notify', title: p.aps.alert.title, body: p.aps.alert.body, url: p.url };
	if (msg.tag) o.tag = String(msg.tag).slice(0, 64);
	if (Number.isInteger(p.aps.badge)) o.badge = p.aps.badge;
	if (p.build) o.build = p.build;
	const size = () => Buffer.byteLength(JSON.stringify(o));
	if (size() > FIT && o.build?.text) { // the expanded text is cut first (the longest start that fits, by halving), the card is kept
		const full = Array.from(o.build.text); let lo = 0, hi = full.length;
		while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); o.build.text = full.slice(0, mid).join('') + '…'; if (size() <= FIT) lo = mid; else hi = mid - 1; }
		o.build.text = lo ? full.slice(0, lo).join('').trimEnd() + '…' : '';
	}
	if (size() > FIT && o.build) delete o.build;
	while (size() > FIT && o.body) o.body = Array.from(o.body).slice(0, -50).join('');
	return o;
}

export class UnifiedPush {
	// cfg: { hosts, allowHttp }; post(url, headers, body) -> { status } is injectable (tests); default is fetch, never following redirects
	constructor(cfg, { post = null } = {}) {
		this.cfg = { hosts: (cfg?.hosts || []).map((h) => String(h).toLowerCase()), allowHttp: Boolean(cfg?.allowHttp) };
		this.post = post || (async (url, headers, body) => { const r = await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) }); await r.body?.cancel().catch(() => {}); return { status: r.status }; });
	}
	validate(endpoint) { return checkEndpoint(endpoint, this.cfg); }
	send(device, msg) { return this.deliver(device, notifyBody(msg), { urgency: 'high' }); }
	sendBackground(device, data) {
		const w = data?.widget; if (!w) return Promise.resolve({ ok: false, status: 0, reason: 'no widget data', gone: false });
		return this.deliver(device, { t: 'widget', ...fitPayload(w, FIT - 20) }, { urgency: 'low' });
	}
	async deliver(device, obj, { urgency }) {
		let r;
		if (!device.p256dh || !device.auth) return { ok: false, status: 0, reason: 'registered without encryption keys', gone: true }; // an entry from before the keys were required
		try {
			const url = this.validate(device.token); // re-checked at every send: the allow-list may have changed since it was stored
			const enc = webpush.encrypt(device.p256dh, device.auth, JSON.stringify(obj), 'aes128gcm'); // the whole RFC 8188 body: header (salt, record size, sender key) + ciphertext
			r = await this.post(url.href, { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '3600', urgency }, enc.cipherText);
		} catch (e) { return { ok: false, status: 0, reason: String(e.message || e).slice(0, 160), gone: false }; }
		return { ok: r.status >= 200 && r.status < 300, status: r.status, reason: r.status >= 300 && r.status < 400 ? 'redirect refused' : '', gone: r.status === 404 || r.status === 410 };
	}
}

// the sender for this process, or null: needs hosts on the list, and the live service (or the test-only http switch, so a test never reaches a real server)
export const unifiedPushFor = (cfg, live) => (cfg.hosts.length && (live || cfg.allowHttp) ? new UnifiedPush(cfg) : null);
