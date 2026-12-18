// Drag to pin and move (Ben, 2026-12-02: "should be able to drag from projects filter bar to make a new section", "dragging a chat to a
// project section should move it respectively"). Three gestures, all in this module (sidebar.js only wires it in):
//  1. a project chip from the folder row dragged into the list pins that project as a group (or, already pinned, moves its group);
//  2. a group header dragged to reorder the groups;
//  3. any chat row dragged onto a group moves the chat into that project (moveChat, queued when the chat is busy); a row dropped in the
//     Pinned area pins it there (row-drag.js: pinAt). The pinned reorder / drag-to-pin / drag-out-to-unpin of row-drag.js stays as it was:
//     rowStart/rowMove/rowEnd wrap its dragStart/dragMove/dragEnd and add the group targets on top.
// Sections (js/sections.js; Ben, 2026-12-10) are a second kind of group: a chat dropped on one is filed there (not moved to another
// folder), a section's own chat dragged below the sections (into Recent) comes out of it, and section headers drag to reorder the sections.
// Smoothness: everything is measured once when a drag starts (and again after a shut group springs open), each pointer move only draws
// transforms in one animation frame, and nothing rebuilds rows while it lasts (RG.on defers paintSessions, as row gestures do).
// Mouse: 8 px of movement starts a drag (a click still picks / toggles). Phone: press and hold, then move (a quick swipe still scrolls,
// hold and release opens the menu). Esc cancels. Nothing runs at load: initSidebarDrag(ctx) wires the handlers once.
import { h, toast, trunc } from '/js/core.js';
import { folderColor } from '/js/marks.js'; import { sectColor } from '/js/sections.js';
export function initSidebarDrag({ S, RG, $, HOLD_MS, paintSessions, projOf, moveProject, pinProject, setProjFold, moveChat, projMenu, chipMenu, keyList, closeSheet, rowDrag, SX }) {
const list = $('sessions'), root = document.documentElement, HOVER_MS = 600, PAD = 3, SLOT_H = 50;
const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const buzz = (n) => navigator.vibrate?.(n);
const fcStyle = (name, kind) => { const c = kind === 'sect' ? sectColor(S.sections.find((x) => x.id === name)) : folderColor(name); return c ? `--fc:${c}` : null; };
const labelOf = (g) => (g.kind === 'sect' ? S.sections.find((x) => x.id === g.name)?.name || '' : g.name); // a section is known by its id, shown by its name
const searching = () => Boolean((S.q || '').trim());

// ---- the groups as drawn: header wrap and its members (rows, show more), measured once, in content coordinates (list.scrollTop added)
function measure() {
	const kids = [...list.children], out = []; let cur = null;
	kids.forEach((el, i) => {
		if (el.classList.contains('projhead-wrap')) { cur = { kind: 'proj', name: el.dataset.project, head: el, els: [el], k: i }; out.push(cur); return; }
		if (el.classList.contains('secthead-wrap')) { cur = { kind: 'sect', name: el.dataset.section, head: el, els: [el], k: i }; out.push(cur); return; }
		const cls = el.classList;
		if (cur?.kind === 'sect') { if (el.dataset.section === cur.name && (cls.contains('sectrun') || cls.contains('sectmore') || cls.contains('sect-empty'))) cur.els.push(el); else cur = null; return; }
		if (cur && !cls.contains('slabel') && (cls.contains('projrun') || cls.contains('projmore') || (cls.contains('srow-wrap') && el.dataset.project === cur.name && !cls.contains('jobrun') && !cls.contains('archrun') && !cls.contains('pin') && !cls.contains('sectrun')))) cur.els.push(el);
		else cur = null;
	});
	const sc = list.scrollTop, lr = list.getBoundingClientRect();
	for (const g of out) {
		const a = g.head.getBoundingClientRect(), b = g.els[g.els.length - 1].getBoundingClientRect();
		g.top = a.top + sc - PAD; g.bottom = b.bottom + sc + PAD; g.headBottom = a.bottom + sc + PAD; g.shut = !g.head.querySelector('.projhead.open, .secthead.open'); g.hh = a.height;
	}
	return { kids, out, lr };
}
// the project's folder for a move: the shortest cwd of its chats (a chat may sit in a sub-folder of the project), so Home and Scratch work too
function cwdOf(name) {
	let best = null;
	for (const s of S.sessions) if (projOf(s) === name && s.cwd && (!best || s.cwd.length < best.length)) best = s.cwd;
	return best;
}
async function moveTo(s, name) {
	const cur = S.sessions.find((x) => x.id === s.id) || s, cwd = cwdOf(name);
	if (!cwd) { toast('No folder known for that project yet.'); return null; }
	if (cwd === cur.cwd) { toast('It is already there.'); return null; }
	return moveChat({ id: cur.id, cwd: cur.cwd, account: cur.account }, cwd, { account: cur.account }); // the chat keeps its account
}
// the row menu's "Move to ‹project›": the pinned projects but the chat's own, five at most, then one item listing them all
function moveItems(s) {
	const own = projOf(s), names = S.pinnedProjects.filter((n) => n !== own && cwdOf(n));
	const items = names.slice(0, 5).map((n) => ({ name: 'Move to ' + trunc(n, 24), desc: 'A pinned project', run: () => moveTo(s, n) }));
	if (names.length > 5) items.push({ name: 'Move to another pinned project…', run: () => keyList({ title: 'Move to…', items: names.map((n) => ({ name: n, desc: 'A pinned project' })), filter: true, onPick: (it) => { closeSheet(); moveTo(s, it.name); } }) });
	return items;
}

// ---- the floating copy and the drop slot (fixed overlays, moved by transform only)
const ghostFor = (name, kind) => { const g = h('div', { class: 'drag-ghost', style: fcStyle(name, kind), 'aria-hidden': 'true' }, labelOf({ kind, name })); document.body.append(g); return g; };
const slotFor = (name, width, left, kind) => { const el = h('div', { class: 'drag-slot', style: (fcStyle(name, kind) || '') + `;width:${width}px;left:${left}px;height:${SLOT_H - 6}px;opacity:0`, 'aria-hidden': 'true' }, labelOf({ kind, name })); document.body.append(el); return el; };

// ---- the list scrolls while a drag is on: near its top or bottom edge on its own (a long list, a phone), and by the wheel; redraw() then
// redraws for the new scroll position (everything is kept in content coordinates, so only the pointer's place has to be looked at again)
let SC = 0; // the list's scrollTop, kept by scrollWatch's scroll listener so a pointer move reads no layout property
function scrollWatch(lr, get, redraw) {
	const EDGE = 56; let raf = 0; SC = list.scrollTop;
	const tick = () => {
		raf = requestAnimationFrame(tick); RG.at = performance.now(); // a drag held still keeps paintSessions waiting
		const p = get(); if (p.x == null || p.x < lr.left || p.x > lr.right || p.y < lr.top || p.y > lr.bottom) return;
		const up = lr.top + EDGE - p.y, down = p.y - (lr.bottom - EDGE);
		if (up > 0 || down > 0) list.scrollTop += (up > 0 ? -Math.min(1, up / EDGE) : Math.min(1, down / EDGE)) * 16;
	};
	const onScroll = () => { SC = list.scrollTop; redraw(); };
	list.addEventListener('scroll', onScroll, { passive: true }); tick();
	return () => { cancelAnimationFrame(raf); list.removeEventListener('scroll', onScroll); };
}
// ---- chips and headers: the source drags (pin a group / reorder the groups)
let SD = null, swallow = 0;
// after a drag Esc ended while the button was still down, the release must not click what is under it: hold the clicks back until that release
function swallowRelease() {
	swallow = Date.now() + 60000;
	const up = () => { removeEventListener('pointerdown', dn, true); swallow = Date.now() + 450; }, dn = () => { removeEventListener('pointerup', up, true); swallow = 0; }; // dn: the button was already up (blur), a new press is a new gesture
	addEventListener('pointerup', up, { capture: true, once: true }); addEventListener('pointerdown', dn, { capture: true, once: true });
}
const gkey = (g) => (g.kind === 'sect' ? 's:' : 'p:') + g.name; // a group's key in the one order of js/sections.js layout()
const mixedOrder = () => S.sections.length > 0; // with sections, project groups and sections share one order (Ben, 2026-12-11); without, the projects' own as before
function spots(skip, kind = 'proj') { // where a group can be dropped: before each drawn group (of its kind, or of both kinds in the one order), and after the last one (or the last pinned chat, or at the top)
	const mixed = mixedOrder(), m0 = measure(), m = { ...m0, out: mixed ? m0.out : m0.out.filter((g) => g.kind === kind) }, { kids, out } = m, sc = list.scrollTop;
	const pinIdx = kids.reduce((a, el, i) => (el.classList.contains('pin') ? i : a), -1);
	const lastG = out[out.length - 1], after = lastG ? kids.indexOf(lastG.els[lastG.els.length - 1]) + 1 : kind === 'sect' ? m0.out.reduce((a, g) => Math.max(a, kids.indexOf(g.els[g.els.length - 1]) + 1), pinIdx + 1) : pinIdx + 1;
	const bottom = m.lr.top + sc, tops = []; // tops of the children, for the spots
	for (let i = 0; i < kids.length && i < 800; i++) tops.push(kids[i].getBoundingClientRect().top + sc); // one read of each, at the start
	const self = (kind === 'sect' ? 's:' : 'p:') + skip, own = skip ? out.findIndex((g) => (mixed ? gkey(g) === self : g.name === skip)) : -1, list_ = [];
	for (let i = 0; i <= out.length; i++) {
		const k = i < out.length ? out[i].k : after, y = k < tops.length ? tops[k] : kids.length ? (kids[kids.length - 1].getBoundingClientRect().bottom + sc) : bottom;
		list_.push({ i, k, y, noop: own >= 0 && (i === own || i === own + 1) });
	}
	return { ...m, list: list_, own, after, tops };
}
function realIndex(sp, i, self, kind = 'proj') { // the spot's place among ALL pinned projects or sections (a group may not be drawn for this account), self taken out
	if (mixedOrder()) { // in the one order of both kinds: keys
		const me = (kind === 'sect' ? 's:' : 'p:') + self, L = SX.layout().filter((k) => k !== me), drawn = sp.out.filter((g) => gkey(g) !== me);
		for (let j = i; j < sp.out.length; j++) if (gkey(sp.out[j]) !== me) return Math.max(0, L.indexOf(gkey(sp.out[j])));
		const last = drawn[drawn.length - 1]; return last ? L.indexOf(gkey(last)) + 1 : L.length;
	}
	const L = (kind === 'sect' ? S.sections.map((x) => x.id) : S.pinnedProjects).filter((x) => x !== self), drawn = sp.out.filter((g) => g.name !== self);
	for (let j = i; j < sp.out.length; j++) if (sp.out[j].name !== self) return Math.max(0, L.indexOf(sp.out[j].name));
	const last = drawn[drawn.length - 1]; return last ? L.indexOf(last.name) + 1 : L.length;
}
function sdBegin(src, x, y, mouse) {
	const kind = src.kind === 'shead' ? 'sect' : 'proj', sp = spots(src.name, kind), lr = sp.lr; // with a folder chosen or the status chip on no groups are drawn: the one spot is under the pinned chats
	SD = { src, sp, mouse, kind, ghost: ghostFor(src.name, kind), slot: slotFor(src.name, lr.width - 12, lr.left + 6, kind), at: -1, moved: [], y, x, raf: 0, dim: src.kind === 'head' || src.kind === 'shead' ? sp.out.find((g) => g.name === src.name)?.els || [] : [src.el] };
	for (const el of SD.dim) el.classList.add('dragsrc');
	SD.unscroll = scrollWatch(lr, () => SD || {}, () => SD && sdMove(SD.x, SD.y)); buzz(12); sdMove(x, y);
}
function sdMove(x, y) {
	const d = SD; if (!d) return; d.x = x; d.y = y; RG.at = performance.now();
	if (d.raf) return;
	d.raf = requestAnimationFrame(() => {
		d.raf = 0; if (SD !== d) return;
		d.ghost.style.transform = `translate(${d.x + 12}px,${d.y + (d.mouse ? 12 : -52)}px)`; // a finger would cover it: above the touch
		const p = sdPick(d), sc = SC;
		if (d.sp.cur !== d.at) { d.at = d.sp.cur; sdRoom(d, p && !p.noop ? p : null); if (p && !p.noop) buzz(6); }
		if (p && !p.noop) d.slot.style.transform = `translateY(${p.y - sc}px)`;
	});
}
function sdPick(d) { // the spot nearest the pointer, while it is over the list (else none: letting go cancels)
	const lr = d.sp.lr, sc = SC; d.inside = d.x >= lr.left && d.x <= lr.right && d.y >= lr.top && d.y <= lr.bottom;
	let at = -1;
	if (d.inside) { let best = 1e9; for (const p of d.sp.list) { const dist = Math.abs(p.y - sc - d.y); if (dist < best) { best = dist; at = p.i; } } }
	d.sp.cur = at; return at >= 0 ? d.sp.list[at] : null;
}
function sdRoom(d, p) { // the groups below the spot move apart to make room; the slot shows where it lands
	for (const el of d.moved) el.style.transform = '';
	d.moved = []; d.slot.style.opacity = p ? '1' : '0';
	if (!p) return;
	const H = (d.sp.out[0]?.hh || 44) + 6, kids = d.sp.kids;
	if (d.slot.style.transform === '') { d.slot.style.transition = 'none'; d.slot.style.transform = `translateY(${p.y - SC}px)`; void d.slot.offsetWidth; d.slot.style.transition = ''; }
	for (let k = p.k; k < kids.length && k < p.k + 80; k++) { // what follows, as far as it can matter on screen
		const el = kids[k];
		el.style.transition = reduce() ? 'none' : 'transform .16s cubic-bezier(.2,.8,.2,1)'; el.style.transform = `translateY(${H}px)`; d.moved.push(el);
	}
}
function sdEnd(commit) {
	const d = SD; if (!d) return; SD = null; cancelAnimationFrame(d.raf); d.unscroll?.();
	removeEventListener('pointermove', onPtrMove, true); removeEventListener('pointerup', onPtrUp, true); removeEventListener('keydown', onKey, true);
	for (const el of d.moved) { el.style.transition = 'none'; el.style.transform = ''; }
	for (const el of d.dim) el.classList.remove('dragsrc');
	d.ghost.remove(); d.slot.remove();
	if (!commit && d.mouse) swallowRelease(); else swallow = Date.now() + 450;
	const p = sdPick(d), name = d.src.name;
	RG.on = null; RG.lock = false; root.classList.remove('rowdrag');
	void list.offsetHeight; for (const el of d.moved) el.style.transition = '';
	if (commit && d.inside && p && !p.noop) {
		const at = realIndex(d.sp, p.i, name, d.kind);
		if (mixedOrder()) { // the one order: a chip's project is pinned at its place among the projects, then the group goes to the spot
			if (d.kind !== 'sect' && !S.pinnedProjects.includes(name)) pinProject(name, { at: SX.layout().filter((k) => k !== 'p:' + name).slice(0, at).filter((k) => k.startsWith('p:')).length });
			SX.moveGroup((d.kind === 'sect' ? 's:' : 'p:') + name, at);
		} else if (d.kind === 'sect') SX.moveSection(name, at);
		else if (S.pinnedProjects.includes(name)) moveProject(name, at); else pinProject(name, { at });
	}
	if (RG.repaint) { RG.repaint = false; paintSessions(); }
}
const onPtrMove = (e) => { if (SD?.mouse && e.pointerType === 'mouse') { if (!e.buttons) return sdEnd(false); sdMove(e.clientX, e.clientY); e.preventDefault(); } };
const onPtrUp = (e) => { if (SD?.mouse && e.pointerType === 'mouse') sdEnd(true); };
const onKey = (e) => { if (e.key === 'Escape' && SD) { e.preventDefault(); e.stopPropagation(); sdEnd(false); } };
function lockSource() { RG.on = 'sdrag'; RG.at = performance.now(); RG.lock = true; root.classList.add('rowdrag'); addEventListener('keydown', onKey, true); }
// box: #chips or #sessions; resolve(target) -> { kind: 'chip'|'head', name, el } or null; menu(src) opens the long-press menu
const ENDERS = [];
document.addEventListener('touchstart', () => { for (const f of ENDERS) f(); }, { capture: true, passive: true });
function armSource(box, resolve, menu) {
	let src = null, x0 = 0, y0 = 0, timer = 0, held = false, dragged = false;
	box.addEventListener('click', (e) => { if (Date.now() < swallow) { e.preventDefault(); e.stopPropagation(); } }, true);
	box.addEventListener('pointerdown', (e) => {
		if (e.pointerType !== 'mouse' || e.button !== 0 || SD) return;
		src = resolve(e.target); if (!src || src.nodrag) return; x0 = e.clientX; y0 = e.clientY;
		const mv = (m) => {
			if (!m.buttons) return stop();
			if (Math.hypot(m.clientX - x0, m.clientY - y0) <= 8) return;
			stop(); lockSource(); addEventListener('pointermove', onPtrMove, true); addEventListener('pointerup', onPtrUp, true); sdBegin(src, m.clientX, m.clientY, true);
		}, stop = () => { removeEventListener('pointermove', mv, true); removeEventListener('pointerup', stop, true); };
		addEventListener('pointermove', mv, true); addEventListener('pointerup', stop, true);
	});
	box.addEventListener('touchstart', (e) => {
		clearTimeout(timer); timer = 0; held = false; dragged = false; src = e.touches.length === 1 ? resolve(e.target) : null; if (!src) return;
		x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
		timer = setTimeout(() => { timer = 0; held = true; buzz(12); lockSource(); src.el.classList.add('held'); }, HOLD_MS);
	}, { passive: true });
	box.addEventListener('touchmove', (e) => {
		const t = e.touches[0]; if (!src) return;
		if (timer) { if (Math.hypot(t.clientX - x0, t.clientY - y0) > 8) { clearTimeout(timer); timer = 0; src = null; } return; } // scrolling, not a hold
		if (!held) return;
		if (e.cancelable) e.preventDefault();
		if (!SD && src.nodrag && Math.hypot(t.clientX - x0, t.clientY - y0) > 6) dragged = true; // moved, but this one has no drag: no menu on release either
		else if (!SD && Math.hypot(t.clientX - x0, t.clientY - y0) > 6) { src.el.classList.remove('held'); dragged = true; sdBegin(src, t.clientX, t.clientY, false); }
		else if (SD) sdMove(t.clientX, t.clientY);
	}, { passive: false });
	const lift = (ok, e) => {
		clearTimeout(timer); timer = 0; if (!held) { src = null; return; }
		held = false; swallow = Date.now() + 450; if (e?.cancelable) e.preventDefault();
		const s = src; src = null; s.el.classList.remove('held');
		if (SD) return sdEnd(ok);
		RG.on = null; RG.lock = false; root.classList.remove('rowdrag'); removeEventListener('keydown', onKey, true);
		if (RG.repaint) { RG.repaint = false; paintSessions(); }
		if (ok && !dragged) menu(s); // a hold that never moved; after a drag (even one Esc cancelled) no menu
	};
	ENDERS.push(() => { if (held) lift(false); else if (timer) { clearTimeout(timer); timer = 0; src = null; } }); // a new touch anywhere (a second finger) while one is held or dragging: that stroke is over
	box.addEventListener('touchend', (e) => lift(true, e), { passive: false });
	box.addEventListener('touchcancel', (e) => lift(false, e));
}
armSource($('chips'), (t) => { const c = t.closest?.('.pchip'); return c ? { kind: 'chip', name: c.textContent, el: c, nodrag: c.classList.contains('on') || searching() } : null; }, (s) => chipMenu(s.name));
armSource(list, (t) => { const hd = t.closest?.('.projhead, .secthead'); if (!hd || t.closest('.pg-act')) return null; return hd.classList.contains('secthead') ? { kind: 'shead', name: hd.dataset.section, el: hd.parentNode } : { kind: 'head', name: hd.dataset.project, el: hd.parentNode }; }, (s) => (s.kind === 'shead' ? SX.sectMenu(s.name) : projMenu(s.name)));
// the chosen chip (or any chip while searching) only has its menu; "All" is no .pchip, so it has neither

// ---- chats: wrap the pinned-row drag (row-drag.js) and add the groups as targets
const pinZone = () => { const l = list.firstElementChild; return ((l?.classList.contains('slabel') && l.textContent === 'Pinned') || l?.classList.contains('pinhead-wrap')) && !list.querySelector('.srow-wrap.pin') ? l : null; }; // groups only: the Pinned label alone; or the Pinned fold shut (js/sections.js pinHead)
const groupBelow = (wrap) => [...list.querySelectorAll('.projhead-wrap, .secthead-wrap')].some((hd) => wrap.compareDocumentPosition(hd) & Node.DOCUMENT_POSITION_FOLLOWING);
// a chat row that may be dragged: not archived, not while searching, not an unpinned job run, and there is something to drop on
function rowDraggable(wrap, s) {
	if (s.archivedRow || searching() || (!s.pinned && wrap.classList.contains('jobrun'))) return false;
	return Boolean(s.pinned || rowDrag.canPinDrag(wrap) || list.querySelector('.projhead-wrap, .secthead-wrap') || pinZone());
}
const rowUp = (wrap, s) => !s.pinned && !groupBelow(wrap) && !wrap.classList.contains('sectrun'); /* an unpinned row starts only upward (Pinned is above), unless a group lies below it; a section's own chat may go down too (out of it) */
// the row's own drag: among its section's rows (its own order, 2026-12-11), else the pinned-row drag of js/row-drag.js
const baseFor = (wrap, y, inSect) => (inSect ? rowDrag.dragStart(wrap, y, { list: [...list.children].filter((el) => el.classList.contains('sectrun') && el.dataset.section === inSect && !el.classList.contains('fold-leaving')), save: (ids) => SX.orderChats(inSect, ids) }) : rowDrag.dragStart(wrap, y));
function rowStart(wrap, y) {
	const s = wrap.querySelector('.srow')?._s; if (!s) return null;
	const inSect = wrap.classList.contains('sectrun') ? wrap.dataset.section : null; // a chat in a section: no pinned-row drag; it goes to another group, or down out of its section
	const base = baseFor(wrap, y, inSect), m = measure(), own = projOf(s), zone = (!s.pinned && !inSect && pinZone()) || null;
	const lastSect = m.out.filter((g) => g.kind === 'sect').at(-1), outY = inSect && lastSect ? lastSect.bottom : null; // below the last section: out of it
	if (!base && !m.out.some((g) => (g.kind === 'sect' ? g.name !== inSect : g.name !== own)) && !zone && outY == null) return null;
	if (!base) { wrap.classList.add('lifted'); root.classList.add('rowdrag'); }
	const top0 = wrap.getBoundingClientRect().top, d = { base, wrap, s, own, grab: y - top0, nat: top0, sc: list.scrollTop, sprung: [], tgt: null, hov: 0, raf: 0, x: null, y, zone, zr: zone ? (() => { const r = zone.getBoundingClientRect(), sc = list.scrollTop; return [r.top + sc, r.bottom + sc]; })() : null, zoneOn: false, inSect, outY, outOn: false, lr: m.lr, h: wrap.offsetHeight };
	d.m = m; d.unscroll = scrollWatch(m.lr, () => d, () => rowMove(d, d.y, d.x));
	return d;
}
const hit = (d) => { // the group under the pointer (not the chat's own), or null
	if (d.x == null || d.x < d.lr.left || d.x > d.lr.right || d.y < d.lr.top || d.y > d.lr.bottom) return null;
	const yc = d.y + SC;
	return d.m.out.find((g) => yc >= g.top && yc <= g.bottom && (g.kind === 'sect' ? g.name !== d.inSect : g.name !== d.own || d.inSect)) || null; // a filed chat dropped on its own project's group comes out of its section
};
function lightOn(d, g, on) { if (!g) return; const c = g.kind === 'sect' ? sectColor(S.sections.find((x) => x.id === g.name)) : folderColor(g.name); for (const el of g.els) { el.classList.toggle(el === g.head ? 'dropon' : 'dropin', on); if (el !== g.head) { if (on) el.style.setProperty('--fc', c || 'var(--accent)'); else el.style.removeProperty('--fc'); } } }
function rowMove(d, y, x) {
	d.x = x; d.y = y; RG.at = performance.now();
	let g = hit(d); const yc = y + SC, z = Boolean(d.zone) && d.x != null && d.x >= d.lr.left && d.x <= d.lr.right && yc >= d.zr[0] - 8 && yc <= d.zr[1] + 24;
	if (z) g = null;
	if (z !== d.zoneOn) { d.zoneOn = Boolean(z); d.zone.classList.toggle('dropzone', d.zoneOn); if (z) buzz(8); }
	const out = d.outY != null && !g && d.x != null && d.x >= d.lr.left && d.x <= d.lr.right && yc > d.outY + 8;
	if (out !== d.outOn) { d.outOn = out; d.wrap.classList.toggle('unsecting', out); if (out) buzz(8); } // let go here: out of its section
	if (g !== d.tgt) {
		lightOn(d, d.tgt, false); clearTimeout(d.hov); d.hov = 0; d.tgt = g; lightOn(d, g, true);
		if (g) { buzz(8); if (g.shut) d.hov = setTimeout(() => spring(d, g), HOVER_MS); }
	}
	const dsc = SC - d.sc; // the list scrolled since the row's place was measured: its own place moved with it
	if (d.base) rowDrag.dragMove(d.base, d.tgt || d.zoneOn || d.outOn ? d.base.y0 : y + dsc);
	if (d.raf) return;
	d.raf = requestAnimationFrame(() => { // after the base's own frame: the row follows the pointer wherever the pinned logic does not hold it
		d.raf = 0; if (d.gone) return;
		const over = !d.base || d.tgt || d.zoneOn || d.outOn || (d.base.add && d.y + (SC - d.sc) > d.base.y0);
		if (!over) return;
		const vt = Math.max(d.lr.top, Math.min(d.lr.bottom - d.h, d.y - d.grab)); // where its top is drawn, kept inside the list
		d.wrap.style.transform = `translateY(${vt - (d.nat - (SC - d.sc))}px)`;
	});
}
function spring(d, g) { // hovering a shut group: it opens (its rows join the list; everything is measured again)
	if (d.gone || d.tgt?.name !== g.name || d.tgt?.kind !== g.kind) return;
	d.sprung.push(g); const on = RG.on; RG.on = null; (g.kind === 'sect' ? SX.setFold : setProjFold)(g.name, true); RG.on = on; RG.repaint = false; // one repaint on purpose: the rows must exist to be dropped among
	d.wrap.style.transform = ''; d.nat = d.wrap.getBoundingClientRect().top; d.sc = SC = list.scrollTop;
	if (d.base) { rowDrag.dragAbort(d.base); d.base = baseFor(d.wrap, d.grab + d.nat, d.inSect); }
	d.wrap.classList.add('lifted');
	d.m = measure(); { const ls = d.m.out.filter((x) => x.kind === 'sect').at(-1); if (d.inSect && ls) d.outY = ls.bottom; } lightOn(d, d.tgt, false); d.tgt = null; rowMove(d, d.y, d.x);
}
async function rowEnd(d, commit = true) {
	d.gone = true; cancelAnimationFrame(d.raf); clearTimeout(d.hov); d.unscroll?.();
	const tgt = commit ? d.tgt : null, zone = commit && d.zoneOn && !d.s.pinned, out = commit && d.outOn;
	lightOn(d, d.tgt, false); d.zone?.classList.remove('dropzone'); d.wrap.classList.remove('unsecting');
	if (d.base) rowDrag.dragEnd(d.base, commit && !tgt && !zone && !out);
	else {
		const shown = d.wrap.getBoundingClientRect().top;
		d.wrap.style.transform = ''; d.wrap.classList.remove('lifted'); root.classList.remove('rowdrag');
		const dy = shown - d.wrap.getBoundingClientRect().top;
		if (Math.abs(dy) > 1 && !reduce()) d.wrap.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
	}
	for (const g of d.sprung) if (tgt?.name !== g.name || tgt?.kind !== g.kind) (g.kind === 'sect' ? SX.setFold : setProjFold)(g.name, false); // a group opened by hovering shuts again unless the chat went into it (the repaint waits for the gesture's end)
	if (tgt?.kind === 'sect') return SX.assign(d.s, tgt.name);
	if (tgt && d.inSect && tgt.name === d.own) return SX.assign(d.s, null); // onto its own project's group: out of the section, back there
	if (tgt) return moveTo(d.s, tgt.name);
	if (out) return SX.assign(d.s, null);
	if (zone) return rowDrag.pinAt(d.s.id, [], 0);
}
// drag object the row gestures hold: .still passes through from the pinned drag
const wrapStart = (wrap, y) => { const d = rowStart(wrap, y); if (d) Object.defineProperty(d, 'still', { get: () => Boolean(d.base?.still) }); return d; };
addEventListener('blur', () => { if (SD) sdEnd(false); });
return { dragStart: wrapStart, dragMove: rowMove, dragEnd: rowEnd, rowDraggable, rowUp, moveItems, moveTo };
}
