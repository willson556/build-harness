// Pinned-row dragging, out of sidebar.js (2026-12-01, when drag-to-pin was added: sidebar.js may not grow). A held or
// mouse-dragged pinned row moves among the pinned rows, and dragged down out of the Pinned section it is unpinned (Ben, 2026-12-01:
// "and vice versa"); an unpinned row dragged up into the Pinned section is pinned there.
// The gesture itself (which stroke is a drag) stays in sidebar.js's row-gesture handler; this is the list part: where the
// rows go while the finger moves, the drop, and the save (PUT /api/pins). Nothing runs at load: initRowDrag(ctx) returns the functions.
import { $, api, trunc, toast, fail } from '/js/core.js';
export function initRowDrag({ S, paintSessions, loadSessions }) {
function pinWraps() { return [...$('sessions').children].filter((el) => el.classList.contains('pin')); }
const PIN_REACH = 14; // px below the last pinned row that still counts as in the Pinned section (the "Recent" label sits there)
// an unpinned row that can be dragged up into the Pinned section: a plain list row (not archived, not inside a fold) with pins above it
function canPinDrag(wrap) { return !wrap.classList.contains('pin') && wrap.parentNode === $('sessions') && pinWraps().length > 0; }
// own: { list, save(ids) } for a list of its own (a section's chats, js/sections.js; 2026-12-11): the row moves among those rows only, and
// letting go saves their new order through save(); no pinning or unpinning
function dragStart(wrap, y, own = null) {
	const pins = own ? own.list : pinWraps(), add = !own && !wrap.classList.contains('pin');
	if (add && !canPinDrag(wrap)) return null;
	const list = add ? [...pins, wrap] : pins, from = list.indexOf(wrap);
	if (from < 0 || (add && list.length < 2)) return null; // a lone pinned row still drags: out, to unpin
	const rects = list.map((w) => w.getBoundingClientRect()), gap = pins.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
	const d = { wrap, list, rects, from, to: from, y0: y, dy: 0, step: rects[from].height + gap, raf: 0, add, pinIt: false, zone: rects[pins.length - 1].bottom + PIN_REACH, unpinIt: false, own };
	wrap.classList.add('lifted'); if (add) wrap.classList.add('adding'); document.documentElement.classList.add('rowdrag');
	for (const w of list) if (w !== wrap) w.style.transition = 'transform .16s cubic-bezier(.2,.8,.2,1)';
	return d;
}
function dragMove(d, y) {
	const r = d.rects, first = r[0].top, last = r[r.length - 1].bottom, me = r[d.from];
	const mid0 = me.top + me.height / 2; // the row's middle decides the slot, so it may travel to the ends whatever the rows' heights
	// an unpinned row only goes up; a pinned one may leave the section downwards, a row and a half past the last pin
	d.dy = Math.max(first - mid0, Math.min(d.add ? 0 : d.own ? last - mid0 : last - mid0 + me.height * 1.5 + PIN_REACH, y - d.y0)); // a section's own list: its ends
	const mid = mid0 + d.dy;
	let to = d.from;
	for (let j = 0; j < r.length; j++) { const m = r[j].top + r[j].height / 2; if (j < d.from && mid < m) to--; else if (j > d.from && mid > m) to++; }
	// `to` counts the rows passed on each side; walking from the far end keeps it a valid index
	d.to = Math.max(0, Math.min(r.length - 1, to));
	if (d.add) { d.pinIt = me.top + d.dy < d.zone; if (!d.pinIt) d.to = d.from; } // over the Pinned section or not
	else if (!d.own) { d.unpinIt = me.top + d.dy > d.zone; if (d.unpinIt) d.to = r.length - 1; } // its top below the section: unpin (the others close up)
	if (d.raf) return;
	d.raf = requestAnimationFrame(() => {
		d.raf = 0;
		d.wrap.style.transform = `translateY(${d.dy}px)`;
		if (d.add && d.wrap.classList.contains('pinning') !== d.pinIt) { d.wrap.classList.toggle('pinning', d.pinIt); if (d.pinIt) navigator.vibrate?.(8); }
		if (!d.add && d.wrap.classList.contains('unpinning') !== d.unpinIt) { d.wrap.classList.toggle('unpinning', d.unpinIt); if (d.unpinIt) navigator.vibrate?.(8); }
		d.list.forEach((w, j) => { if (w === d.wrap) return; const shift = d.from < d.to && j > d.from && j <= d.to ? -d.step : d.from > d.to && j < d.from && j >= d.to ? d.step : 0; w.style.transform = shift ? `translateY(${shift}px)` : ''; });
	});
}
// a drag that must restart mid-way (a shut group sprang open and the rows moved): put everything back at once, no slide, no save
function dragAbort(d) {
	cancelAnimationFrame(d.raf);
	for (const w of d.list) { w.style.transition = ''; w.style.transform = ''; }
	d.wrap.classList.remove('lifted', 'adding', 'pinning', 'unpinning');
}
async function dragEnd(d, commit = true) {
	cancelAnimationFrame(d.raf);
	const { wrap, list, from } = d, pin = d.add && commit && d.pinIt, unpin = !d.add && commit && d.unpinIt, to = commit ? d.to : from;
	d.still = commit && !d.add && !unpin && list.length === 1; // a lone pin that went nowhere: the caller opens its menu, as a hold would
	const shown = wrap.getBoundingClientRect().top;
	for (const w of list) { w.style.transition = 'none'; w.style.transform = ''; }
	if (pin) { const ref = to < from ? list[to] : list[from - 1].nextSibling; wrap.parentNode.insertBefore(wrap, ref); } // into the Pinned section
	else if (unpin) { let ref = list[list.length - 1].nextSibling; if (ref?.classList?.contains('grpmore')) ref = ref.nextSibling; if (ref?.classList?.contains('slabel')) ref = ref.nextSibling; wrap.parentNode.insertBefore(wrap, ref); } // under the "Recent" label; the repaint slides it to its place
	else if (to !== from) { const ref = to > from ? list[to].nextSibling : list[to]; wrap.parentNode.insertBefore(wrap, ref); }
	void wrap.offsetHeight;
	for (const w of list) w.style.transition = '';
	wrap.classList.remove('lifted', 'adding', 'pinning', 'unpinning'); document.documentElement.classList.remove('rowdrag');
	const dy = shown - wrap.getBoundingClientRect().top; // from where it was drawn under the finger into its slot
	if (Math.abs(dy) > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) wrap.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
	if (pin) return pinAt(wrap.dataset.id, list.slice(0, -1).map((w) => w.dataset.id), to);
	if (unpin) return unpinRow(wrap.dataset.id);
	if (d.add || to === from) return;
	const ids = list.map((w) => w.dataset.id); ids.splice(to, 0, ids.splice(from, 1)[0]);
	if (d.own) return d.own.save(ids);
	await savePinOrder(ids);
}
// pin a chat straight into slot `at` of the pinned rows shown (`pinIds`): drawn pinned at once, then PATCH pinned and PUT the order
async function pinAt(id, pinIds, at) {
	const s = S.sessions.find((x) => x.id === id); if (!s) return;
	const ids = [...pinIds]; ids.splice(at, 0, id);
	s.pinned = true;
	await savePinOrder(ids, async () => {
		try { await api('PATCH', `/api/sessions/${id}`, { pinned: true }); } catch (e) { s.pinned = false; S.sessions = [...S.sessions.filter((x) => x.pinned), ...S.sessions.filter((x) => !x.pinned)]; paintSessions(true); throw e; } // back below the pins, even if the reload fails too
	}, id);
	if (s.pinned) toast(`Pinned "${trunc(s.title, 28)}"`, { label: 'Undo', run: () => unpinRow(id) });
}
// unpin a dragged-out chat: drawn among the recent chats at once (by its last activity, as the server sorts them), then PATCH
async function unpinRow(id) {
	const s = S.sessions.find((x) => x.id === id); if (!s) return;
	s.pinned = false;
	const pins = S.sessions.filter((x) => x.pinned), rest = S.sessions.filter((x) => !x.pinned && x !== s), i = rest.findIndex((x) => (x.last || 0) < (s.last || 0));
	rest.splice(i < 0 ? rest.length : i, 0, s);
	S.sessions = [...pins, ...rest];
	paintSessions();
	try { await api('PATCH', `/api/sessions/${id}`, { pinned: false }); } catch (e) { s.pinned = true; S.sessions = [...S.sessions.filter((x) => x.pinned).sort((a, b) => a.pinOrder - b.pinOrder), ...S.sessions.filter((x) => !x.pinned)]; paintSessions(true); fail(e); loadSessions(); return; } // back among the pins, even if the reload fails too
	toast(`Unpinned "${trunc(s.title, 28)}"`);
	loadSessions();
}
// the order of the pinned chats he can see (a chip may hide some) folded into the full pinned order, then saved
// fresh: a chat being pinned by this drop (pinAt). It has no slot of its own yet, so it goes right after the shown pin above it (first
// when it is the top one), not into a slot freed past the pins the Pinned limit hides (js/group-more.js); and the Pinned chats then show
// down to it, so it never lands behind "Show more" (reviewer, 2026-12-18)
async function savePinOrder(shownIds, first, fresh = null) { // first(): awaited before the PUT (pinAt's PATCH)
	const all = S.sessions.filter((x) => x.pinned && x.id !== fresh).map((x) => x.id), olds = shownIds.filter((id) => id !== fresh), set = new Set(olds);
	let k = 0; const order = all.map((id) => (set.has(id) ? olds[k++] : id));
	for (const id of olds) if (!all.includes(id)) order.push(id);
	if (fresh) { const prev = shownIds[shownIds.indexOf(fresh) - 1]; order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, fresh); S.GM?.showAtLeast('pin', order.indexOf(fresh) + 1); }
	const rank = new Map(order.map((id, i) => [id, i]));
	for (const x of S.sessions) if (rank.has(x.id)) x.pinOrder = rank.get(x.id);
	const pins = S.sessions.filter((x) => x.pinned).sort((a, b) => a.pinOrder - b.pinOrder), rest = S.sessions.filter((x) => !x.pinned);
	S.sessions = [...pins, ...rest];
	paintSessions();
	try { await first?.(); await api('PUT', '/api/pins', { ids: order }); } catch (e) { fail(e); loadSessions(); }
}
async function movePin(s, by) {
	const ids = S.visible.filter((x) => x.pinned && !x.archivedRow).map((x) => x.id), i = ids.indexOf(s.id), j = i + by;
	if (i < 0 || j < 0 || j >= ids.length) return;
	ids.splice(j, 0, ids.splice(i, 1)[0]);
	await savePinOrder(ids);
}
return { canPinDrag, dragStart, dragMove, dragEnd, dragAbort, pinAt, movePin };
}
