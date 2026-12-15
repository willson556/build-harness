// Calm order for the sidebar's chat list (Ben's task board, 2026-12-03: "Decrease the noise of chats jumping around in build's
// sidebar chat list ... Only move (preempt) a chat up the list if its previous activity is older than about a minute, so chats
// that are actively streaming don't keep jumping ... Keep unread and waiting-for-Ben chats able to rise at once").
// The server still sends the list newest first (lib/chat.mjs list()); the page draws the unpinned chats (Recent, the live filter and
// the pinned-project groups) by a RANK time per chat instead, which follows the chat's real last activity only at calm moments:
//  - a fresh burst moves it: activity whose previous activity is at least CALM.SETTLE_MS old. While it keeps streaming (each new
//    message within SETTLE_MS of the one before) it stays where it is;
//  - a chat that needs Ben (waiting for an answer, or unread and not working) rises at once, whatever the gap;
//  - a due move waits while Ben is busy with the list: CALM.HOLD_MS after the last scroll, wheel, touch, key or pointer movement in
//    it, and while a mouse rests over it (at most CALM.HOVER_MAX_MS after it last moved); and the open chat's own row does not move
//    while the list is on screen. Held moves happen once that ends (a timer repaints);
//  - while the list is off screen (phone drawer shut, desktop sidebar hidden, tab in the background) and for CALM.RESYNC_MS after the
//    tab comes back, nothing can jump under his eyes: every rank takes the real time, so the list opens in the true order.
// calmStep() is the pure decision (unit test app/test/calm-order.test.mjs); initCalmOrder() adds the list's interaction tracking.
export const CALM = {
	SETTLE_MS: 60_000, // a chat moves up only when its previous activity is at least this old
	HOLD_MS: 1500, // after the last scroll, wheel, touch, key or pointer move in the list, held moves wait this long
	HOVER_MAX_MS: 15_000, // a mouse resting over the list holds moves until this long after it last moved
	RESYNC_MS: 3000, // after the tab comes back to the front, the list takes the true order for this long (the refetch lands in it)
};
const num = (v) => (typeof v === 'number' ? v : Number(v) || Date.parse(v) || 0);
/* st: Map id -> { k: rank time, seen: the last activity time seen, due: a move is owed }. o: { sync, held, current, urgent(s), settle }.
   Returns true when a rank changed, and sets st.waiting when a move is owed but held. */
export function calmStep(st, sessions, { sync = false, held = false, current = null, urgent = () => false, settle = CALM.SETTLE_MS } = {}) {
	let moved = false, waiting = false;
	for (const s of sessions) {
		const last = num(s.last), c = st.get(s.id);
		if (!c) { st.set(s.id, { k: last, seen: last, due: false }); continue; } // first sight: its true place
		if (last > c.seen) { if (last - c.seen >= settle) c.due = true; c.seen = last; }
		if (sync) { if (c.k !== last) { c.k = last; moved = true; } c.due = false; continue; }
		const hot = urgent(s);
		if (hot && last > c.k) c.due = true;
		if (!c.due) continue;
		if (last <= c.k) { c.due = false; continue; }
		if (held || (s.id === current && !hot)) { waiting = true; continue; }
		c.k = last; c.due = false; moved = true;
	}
	if (st.size > sessions.length + 300) { const ids = new Set(sessions.map((s) => s.id)); for (const id of st.keys()) if (!ids.has(id)) st.delete(id); }
	st.waiting = waiting;
	return moved;
}
export function initCalmOrder({ S, box, shown, urgent, repaint }) {
	const st = new Map(), I = { act: -1e9, inside: false, resync: 0, timer: 0 };
	const now = () => performance.now();
	const poke = () => { I.act = now(); };
	const mouse = (e) => e.pointerType !== 'touch';
	box.addEventListener('pointerenter', (e) => { if (mouse(e)) I.inside = true; poke(); });
	box.addEventListener('pointermove', (e) => { if (mouse(e)) I.inside = true; poke(); }, { passive: true });
	box.addEventListener('pointerleave', (e) => { if (!mouse(e)) return; I.inside = false; poke(); if (st.waiting) soon(CALM.HOLD_MS); });
	for (const t of ['pointerdown', 'touchstart', 'touchmove', 'wheel', 'scroll', 'keydown']) box.addEventListener(t, poke, { passive: true });
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') I.resync = now() + CALM.RESYNC_MS; });
	const holdLeft = () => Math.max(I.act + CALM.HOLD_MS, I.inside ? I.act + CALM.HOVER_MAX_MS : 0) - now();
	function soon(ms) { clearTimeout(I.timer); I.timer = setTimeout(() => { I.timer = 0; repaint(); }, Math.max(50, ms + 30)); }
	// called once per paint, before the rows are ordered
	function note() {
		const sync = document.visibilityState !== 'visible' || !shown() || now() < I.resync, left = holdLeft();
		calmStep(st, S.sessions, { sync, held: left > 0, current: S.current, urgent });
		if (st.waiting && left > 0) soon(left);
	}
	const rank = (s) => st.get(s.id)?.k ?? num(s.last);
	// unpinned rows by rank, newest first; equal ranks keep the server's order (sort is stable)
	const calmSort = (rows) => rows.slice().sort((a, b) => rank(b) - rank(a));
	return { note, calmSort, rank };
}
