/* The iPhone app's home-screen widgets (Ben, 2026-12-07; proposal docs/research/2026-12-07-widgets-proposal.md, sections 8-10):
   a "Build" medium widget (Talk + Thought, and three chats: pinned first, then recent), a "One chat" small widget and a lock-screen
   count of pinned chats by state. Both ask this module for the same snapshot:
   - GET /api/widget (routes/widget.mjs): the app fetches it when it opens and on a widget timeline refresh (only when build is reachable);
   - a quiet APNs background push carrying the same snapshot when a listed chat changes state or title (WidgetFeed below), so the
     widgets follow along while the phone is away from LAN/VPN. At most one push per `gapMs` (default 60 s); iOS may throttle further.
   Ben chose "everything" for unlocked home-screen widgets (titles, last reply, amounts): the snapshot carries them. The lock-screen
   widget only ever draws the counts (the app's side). The snapshot is made from the sidebar's own list (chat.list, cached 4 s):
   no scan of its own. */

const STATES = ['need', 'run', 'unread', 'idle'];
// by code points, so an emoji is never cut in half (a lone surrogate is invalid JSON text for a strict decoder)
const clip = (s, n) => { const a = Array.from(String(s || '').replace(/\s+/g, ' ').trim()); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };

// one sidebar row (lib/chat.mjs list()) -> the widget's row. state: needs him (a question card, an approval) > working > unread > idle
export function widgetRow(r) {
	const state = r.asks > 0 || r.state === 'requires_action' ? 'need' : r.state === 'running' || r.queued > 0 ? 'run' : r.unread ? 'unread' : 'idle';
	return { id: r.id, title: clip(r.title || 'New chat', 80), project: clip(r.project || 'Home', 40), account: r.account || '', pinned: Boolean(r.pinned),
		concierge: Boolean(r.concierge), state, at: Number(r.last) || 0, preview: clip(r.preview, 160),
		...(r.mark && (r.mark.seed || Number.isInteger(r.mark.hue)) ? { mark: { ...(r.mark.seed ? { seed: String(r.mark.seed).slice(0, 40) } : {}), ...(Number.isInteger(r.mark.hue) ? { hue: r.mark.hue } : {}) } } : {}) };
}

// rows: the sidebar list, pinned first in their order, then recent. Job runs that are not pinned stay out (they are not his chats).
// n per section (Ben, 2026-12-08: the widgets split Pinned and Recent): up to n pinned, then up to n recent, so Recent is never crowded out.
export function widgetSnapshot(rows, { n = 8, now = Date.now() } = {}) {
	const mine = (rows || []).filter((r) => !r.job || r.pinned);
	const list = [...mine.filter((r) => r.pinned).slice(0, n), ...mine.filter((r) => !r.pinned).slice(0, n)].map(widgetRow);
	const counts = (sel) => Object.fromEntries(STATES.slice(0, 3).map((s) => [s, list.filter((r) => sel(r) && r.state === s).length]));
	// the lock-screen widget counts every pinned chat, not just the ones that fit in `n`
	const pinned = (rows || []).filter((r) => r.pinned).map(widgetRow);
	// the Mac app's Dock badge and menu-bar icon (2026-12-17): every row given, not limited to `n` (WidgetFeed and GET /api/widget give the
	// newest max(60, 3n) chats: a chat that needs him moves up when its card is posted)
	const all = Object.fromEntries(STATES.slice(0, 3).map((s) => [s, 0]));
	for (const r of mine) { const st = widgetRow(r).state; if (st in all) all[st]++; }
	return { v: 1, at: now, rows: list, pinned: Object.fromEntries(STATES.slice(0, 3).map((s) => [s, pinned.filter((r) => r.state === s).length])), shown: counts(() => true), all };
}

// what decides whether a push is worth sending: which chats, in what order, their state and title, and the lock screen's pinned counts
// (not the age or the streaming preview: a new reply passes through "run" first, so the preview it leaves goes out with that change)
export const widgetSig = (snap) => JSON.stringify([snap.rows.map((r) => [r.id, r.state, r.title, r.pinned]), snap.pinned, snap.all]); // `all`: the Mac app's badge follows chats past the listed rows too

// an APNs payload must stay under 4 KB. In steps, so rows go last: fields the app does without (account, a false concierge) left out and
// previews cut to 60 characters; previews dropped from the bottom up; titles cut to 40 and projects to 20 (about what a widget line shows); only then rows popped (recent
// ones first, as they come last)
const cut = (t, n) => { const a = Array.from(t || ''); return a.length > n ? a.slice(0, n - 1).join('') + '…' : t; };
// max 4000: APNs takes 4096 bytes and the {aps: {content-available: 1}, widget: …} wrapper adds about 40
export function fitPayload(snap, max = 4000) {
	const s = { ...snap, rows: snap.rows.map((r) => ({ ...r })) };
	const size = () => Buffer.byteLength(JSON.stringify(s));
	if (size() <= max) return s;
	for (const r of s.rows) { delete r.account; if (!r.concierge) delete r.concierge; r.preview = cut(r.preview, 60); }
	for (let i = s.rows.length - 1; i >= 0 && size() > max; i--) delete s.rows[i].preview;
	if (size() > max) for (const r of s.rows) { r.title = cut(r.title, 40); r.project = cut(r.project, 20); }
	while (s.rows.length && size() > max) s.rows.pop();
	return s;
}

/* WidgetFeed: poke() on every feed ping (something changed somewhere). After `settleMs` it builds the snapshot; when its signature
   differs from the last one sent it pushes, but never sooner than `gapMs` after the previous push (a later change waits for the gap,
   then the newest state goes). One timer at a time, so the sidebar list is read at most once per settle (default 10 s; each read stats every
   transcript, as the sidebar does). No app token on file: nothing is built at all. */
export class WidgetFeed {
	constructor({ list, push, n = 8, gapMs = 60_000, settleMs = 10_000, now = () => Date.now() }) {
		Object.assign(this, { list, push, n, gapMs, settleMs, now });
		this.timer = null; this.lastSig = null; this.lastAt = 0; this.busy = false; this.again = false;
	}
	// n: rows wanted (the app asks for more when it opens: the One-chat widget's picker lists them); the list is read with room for job runs
	async snapshot(n = this.n) { return widgetSnapshot(await this.list(Math.max(60, n * 3)), { n, now: this.now() }); }
	poke() {
		if (this.timer || !this.push?.hasApp?.() || !(this.push.canSendApp ? this.push.canSendApp() : this.push.apns)) return; // an app device with a sender behind it (APNs or UnifiedPush)
		const wait = Math.max(this.settleMs, this.lastAt + this.gapMs - this.now());
		this.timer = setTimeout(() => { this.timer = null; this.tick(); }, wait); this.timer.unref?.();
	}
	async tick() {
		if (this.busy) { this.again = true; return; }
		this.busy = true;
		try {
			const snap = await this.snapshot(), sig = widgetSig(snap);
			if (sig === this.lastSig) return;
			if (this.now() - this.lastAt < this.gapMs) { this.again = true; return; } // a change inside the gap: try again when it ends
			const was = this.lastSig; this.lastSig = sig; this.lastAt = this.now();
			// no device took it (Apple refused, the token went away): the same state is tried again after the gap
			const sent = await this.push.sendBackground({ widget: fitPayload(snap) }).catch((e) => { console.error('[widget] push failed:', e?.message || e); return 0; });
			if (!sent) { this.lastSig = was; this.again = true; }
		} catch (e) { console.error('[widget] push failed:', e?.message || e); } finally {
			this.busy = false;
			if (this.again) { this.again = false; this.poke(); }
		}
	}
	stop() { clearTimeout(this.timer); this.timer = null; }
}
