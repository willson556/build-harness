// Fold motion for the sidebar's collapsible sections (Ben, 2026-12-08, task board: "make the collapsible sections feel smoother and take
// less vertical space"; from the workshop at a design prototype page he picked header A "Bar" and motion 2 "Cascade").
/* How it works with the list's own repaint (sidebar.js paintSessions → reconcile, rows are siblings with no wrapper per section):
   a click that opens or shuts a fold calls arm() just before it repaints. That one paint then
   - keeps every element that leaves the list and is on screen for a moment as a ghost (class fold-leaving, inert, not in S.visible):
     merged back into the kids at its old place, so reconcile leaves it where it was, it shrinks to nothing (height, margins, opacity)
     and removes itself; later repaints keep it until then;
   - drops in every element that is new and on screen: its height grows from 0 (so everything below glides down instead of jumping)
     while the element slides 10 px down into place and fades in, one after another 28 ms apart (the Cascade);
   - turns the chevron (span.fchev) of a fold header that was rebuilt with the other state (cachedEl rebuilds on a changed signature;
     a header kept in place, as the pinned projects' are, turns by its CSS transition).
   A tap in the middle reverses from where it is: an entering element that leaves starts shrinking from its current height, and a ghost
   that comes back (the same element, or a rebuilt row with the same text) grows back from its current height.
   Reduce Motion: nothing changes height on screen; new content fades in over 140 ms and ghosts are not kept.
   Off screen, a hidden sidebar or a hidden page: no motion at all. Nothing runs at load; initFoldMotion() only makes the closures. */
const EASE = 'cubic-bezier(.2, .8, .2, 1)', CLOSE_EASE = 'cubic-bezier(.4, 0, .6, 1)';
const OPEN_MS = 280, CLOSE_MS = 180, STAGGER_MS = 28, DROP_MS = 260, MAX_ENTER = 24, ARM_MS = 600;
const CHEV = '<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 1.8 6.8 5 3.5 8.2"/></svg>';
// the chevron every fold header draws: one SVG pointing right, turned 90° by CSS when its header is .open (app.css "Fold headers")
export function foldChev() { const el = document.createElement('span'); el.className = 'fchev'; el.setAttribute('aria-hidden', 'true'); el.innerHTML = CHEV; return el; }
export function initFoldMotion() {
	let armedAt = 0;
	const LEAVING = new Set();
	const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
	const stop = (el) => { const r = el.getBoundingClientRect(), op = +getComputedStyle(el).opacity; for (const a of el._fm || []) a.cancel(); el._fm = null; return { h: r.height, op: Number.isFinite(op) ? op : 1 }; };
	const done = (el) => { el.style.overflow = ''; el._fm = null; };
	// the box an element takes in the list beside its height: a header's min-height and padding would hold it at 28 px otherwise
	const BOX = ['minHeight', 'paddingTop', 'paddingBottom', 'marginTop', 'marginBottom'], ZERO = Object.fromEntries(BOX.map((k) => [k, '0px']));
	const boxOf = (cs) => Object.fromEntries(BOX.map((k) => [k, cs[k]]));
	function grow(el, from, op, i) { // to its natural height; i: its place in the cascade (null: no drop, as for a ghost coming back)
		const cs = getComputedStyle(el), to = el.getBoundingClientRect().height;
		el.style.overflow = 'hidden'; // only while it moves: focus rings and the row's glow are not clipped at rest
		const hA = el.animate([{ height: from + 'px', ...(from ? { ...boxOf(cs), minHeight: '0px' } : ZERO) }, { height: to + 'px', ...boxOf(cs) }], { duration: OPEN_MS, easing: EASE });
		const dA = i == null ? el.animate([{ opacity: op }, { opacity: 1 }], { duration: OPEN_MS * .7, easing: 'linear' })
			: el.animate([{ transform: 'translateY(-10px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: DROP_MS, delay: Math.min(i, 10) * STAGGER_MS, easing: EASE, fill: 'backwards' });
		el._fm = [hA, dA]; hA.onfinish = () => { dA.finished.then(() => done(el), () => {}); };
	}
	function shrink(el) { // from where it is drawn now to nothing, then gone
		const { h, op } = stop(el), cs = getComputedStyle(el);
		el.classList.add('fold-leaving'); el.inert = true; el.style.overflow = 'hidden'; LEAVING.add(el);
		const hA = el.animate([{ height: h + 'px', ...boxOf(cs), minHeight: '0px' }, { height: '0px', ...ZERO }], { duration: CLOSE_MS, easing: CLOSE_EASE, fill: 'forwards' });
		const oA = el.animate([{ opacity: op }, { opacity: 0 }], { duration: CLOSE_MS * .6, easing: 'linear', fill: 'forwards' });
		el._fm = [hA, oA]; hA.onfinish = hA.oncancel = () => { if (el._fm?.[0] === hA) gone(el); }; // only this shrink's own end (a cancel event comes a frame late); cancelled by anything but comeBack (which takes it out of LEAVING first): gone too, never stuck
	}
	function gone(el) {
		if (!LEAVING.has(el)) return;
		LEAVING.delete(el); el.remove(); el.classList.remove('fold-leaving'); el.inert = false; for (const a of el._fm || []) a.cancel(); done(el);
	}
	function comeBack(el) { const { h, op } = stop(el); LEAVING.delete(el); el.classList.remove('fold-leaving'); el.inert = false; el.style.overflow = ''; grow(el, h, op, null); }
	const openOf = (el) => el.classList.contains('open') || Boolean(el.querySelector?.('.open'));
	// what an element stands for: a rebuilt one (a fold header with its other state, a row whose data changed) replaces its old self in
	// place, so the old one is no ghost and the new one does not drop in
	const keyOf = (el) => el.dataset?.fold ? 'f:' + el.dataset.fold : el.dataset?.id ? 'r:' + el.dataset.id : null;
	/* Called by paintSessions with the kids it drew and the row map it keeps (used: id -> {sig, el}), before reconcile. Returns the kids to
	   reconcile (ghosts merged in) and what play() needs afterwards. Cheap when nothing is armed and no ghost is left: kids come back as they are. */
	function prepare(box, kids, used) {
		const armed = armedAt && performance.now() - armedAt < ARM_MS; armedAt = 0;
		if (!armed && !LEAVING.size) return { kids, before: null };
		const view = box.getBoundingClientRect(), live = armed && view.height > 0 && view.right > 0 && view.left < innerWidth && document.visibilityState === 'visible';
		const rm = live && reduced(), want = new Set(kids), oldOpen = new Map();
		if (live) for (const c of box.children) { const k = c.dataset?.fold; if (k) oldOpen.set(k, openOf(c)); }
		// ghosts that came back as the same element grow back; a rebuilt row drawn the same takes the ghost's place (and its row-map entry)
		for (const g of [...LEAVING]) {
			if (want.has(g)) { comeBack(g); continue; }
			if (!g.isConnected || !g.getAnimations().length) { gone(g); continue; } // a ghost that lost its animation some other way
			if (!live || rm || !g.dataset.id) continue;
			const row = g.querySelector('.srow'), i = row ? kids.findIndex((k) => k.dataset?.id === g.dataset.id && !k.isConnected && k.querySelector('.srow')?.outerHTML === row.outerHTML) : -1;
			if (i < 0) continue; // drawn differently now (state, classes, text): the new row drops in instead
			row._s = kids[i].querySelector('.srow')._s; // the newest data for its menu and gestures
			for (const r of used.values()) if (r.el === kids[i]) r.el = g;
			kids[i] = g; want.add(g); comeBack(g);
		}
		// what leaves and is on screen stays as a ghost while it shrinks
		const newKeys = new Set(), oldKeys = new Set();
		if (live) { for (const k of kids) { const x = keyOf(k); if (x) newKeys.add(x); } for (const c of box.children) { const x = !LEAVING.has(c) && keyOf(c); if (x) oldKeys.add(x); } }
		if (live && !rm) for (const c of box.children) {
			if (want.has(c) || LEAVING.has(c) || newKeys.has(keyOf(c))) continue;
			const r = c.getBoundingClientRect();
			if (r.bottom > view.top && r.top < view.bottom && r.height) shrink(c);
		}
		let out = kids;
		if (LEAVING.size) { // each ghost goes back just after the element drawn before it now
			out = kids.slice(); const at = new Set(out);
			for (const c of box.children) {
				if (!LEAVING.has(c)) continue;
				let p = c.previousSibling; while (p && !at.has(p)) p = p.previousSibling;
				out.splice(p ? out.indexOf(p) + 1 : 0, 0, c); at.add(c);
			}
		}
		return { kids: out, before: live ? new Set(box.children) : null, rm, oldOpen, oldKeys };
	}
	function play(box, prep) { // after reconcile: drop in what is new on screen, turn rebuilt chevrons
		if (!prep.before) return;
		const view = box.getBoundingClientRect();
		let n = 0;
		for (const c of box.children) {
			if (prep.before.has(c) || LEAVING.has(c) || c._fm) continue;
			const k = c.dataset?.fold;
			if (k && prep.oldOpen.has(k) && prep.oldOpen.get(k) !== openOf(c) && !prep.rm) { const ch = c.querySelector('.fchev'); const o = openOf(c); ch?.animate([{ transform: `rotate(${o ? 0 : 90}deg)` }, { transform: `rotate(${o ? 90 : 0}deg)` }], { duration: 220, easing: EASE }); continue; }
			if (prep.oldKeys.has(keyOf(c))) continue; // rebuilt in place, not new
			const r = c.getBoundingClientRect();
			if (r.top >= view.bottom || r.bottom <= view.top || n >= MAX_ENTER) continue;
			if (prep.rm) { c._fm = [c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'linear' })]; c._fm[0].onfinish = () => done(c); } else grow(c, 0, 0, n);
			n++;
		}
	}
	return { arm: () => { armedAt = performance.now(); }, prepare, play };
}
