// The Quick thought send-off (Ben's task board, 2026-12-03: "Make a satisfying animation every time a quick thought is fired off"):
// the sheet drops away while the text lifts off and glides into the chat list, where the target (the Concierge row when the sidebar
// shows it, else the ☰ button) answers with a ring. Loaded by chat-sheets.js with import() when the sheet opens, so it costs the
// page's boot nothing. Everything is drawn on a throwaway layer above the page (pointer-events: none) and removed when done, so the
// real sheet closes at once and the next quick thought can open straight away. Transform and opacity only (the compositor runs
// them). Reduce Motion: no movement, the text and the sheet fade where they are and the target glows briefly.
// launch() must run BEFORE the real sheet hides: it measures it.
const GLIDE = 'cubic-bezier(.2,.75,.25,1)';
const visible = (el) => {
	if (!el?.isConnected) return null;
	const r = el.getBoundingClientRect();
	return r.width > 0 && r.height > 0 && r.right > 4 && r.left < innerWidth - 4 && r.bottom > 4 && r.top < innerHeight - 4 ? r : null;
};
// where the thought goes: the first of these on screen (the drawer slid off a phone screen counts as hidden)
export function pickTarget(cands) {
	for (const el of cands) { const r = visible(el); if (r) return { el, r }; }
	return null;
}
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// box: the field's frame (.tbox); text: what was sent; sheet / scrim: the real sheet and its scrim; target: pickTarget()'s answer or null.
// variant: 'glide' (the pick), 'comet', 'lift' (the prototypes, kept for the demo page). Returns a promise that settles when it is gone.
// toward: with no target, the element to head for instead (the chat list), landing at its top with no ring.
export function launch({ box, text, sheet, scrim, target, toward = null, variant = 'glide', reduce = reduced(), slow = 1 }) {
	const br = visible(box); if (!br) return Promise.resolve();
	const T = (ms) => ms * slow;
	const layer = document.createElement('div'); layer.setAttribute('aria-hidden', 'true'); layer.className = 'tfly'; // .tfly in app.css (no contain: it would cut the scrim copy's backdrop blur off from the page)
	const anims = [];
	const play = (el, frames, opts) => { const a = el.animate(frames, { fill: 'forwards', ...opts, duration: T(opts.duration), delay: T(opts.delay || 0) }); anims.push(a); return a; };
	// the sheet and its scrim, copied, so they can leave while the real ones are already hidden
	if (scrim && visible(scrim)) {
		const k = getComputedStyle(scrim), s = document.createElement('div');
		s.style.cssText = `position:fixed;inset:0;background:${k.backgroundColor}`;
		const bf = k.backdropFilter && k.backdropFilter !== 'none' ? k.backdropFilter : null; // the Shine theme blurs it (desktop)
		layer.append(s);
		// the colour and the blur run down together; an opacity fade would drop the blur at once (Firefox does)
		play(s, bf ? [{ backgroundColor: k.backgroundColor, backdropFilter: bf }, { backgroundColor: 'rgba(0,0,0,0)', backdropFilter: bf.replace(/blur\([^)]*\)/, 'blur(0px)').replace(/saturate\([^)]*\)/, 'saturate(1)') }] : [{ opacity: 1 }, { opacity: 0 }],
			{ duration: reduce ? 160 : 220, easing: 'ease-out' });
	}
	const sr = visible(sheet);
	if (sr) {
		const c = sheet.cloneNode(true); c.removeAttribute('id'); c.inert = true;
		c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
		const cb = c.querySelector('.tbox'); if (cb) cb.style.visibility = 'hidden'; // the text is the ghost now
		Object.assign(c.style, { position: 'fixed', left: `${sr.left}px`, top: `${sr.top}px`, width: `${sr.width}px`, height: `${sr.height}px`, right: 'auto', bottom: 'auto', zIndex: '0', margin: '0', transform: 'none', animation: 'none', transition: 'none', maxHeight: 'none', overflow: 'hidden' });
		layer.append(c);
		const wide = matchMedia('(min-width: 900px)').matches; // desktop: a centred dialog, not a sheet on the bottom edge (a phone's sits on its keyboard)
		play(c, reduce ? [{ opacity: 1 }, { opacity: 0 }] : wide ? [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px) scale(.97)' }] : [{ transform: 'none' }, { transform: `translateY(${sr.height + 24}px)` }],
			{ duration: reduce ? 160 : wide ? 200 : 260, easing: reduce ? 'linear' : 'cubic-bezier(.4,0,.8,.4)' });
	}
	// the ghost: the box with its text, where the box was
	const cs = getComputedStyle(box);
	const ghost = document.createElement('div');
	ghost.style.cssText = `position:fixed;z-index:1;left:${br.left}px;top:${br.top}px;width:${br.width}px;height:${br.height}px;box-sizing:border-box;border-radius:${cs.borderRadius};background:${cs.backgroundColor};border:1px solid var(--accent,#8286ff);color:var(--fg,#eee);font:16px/1.4 ${getComputedStyle(document.body).fontFamily};padding:8px 46px 8px 12px;overflow:hidden;white-space:pre-wrap;word-break:break-word;will-change:transform,opacity;box-shadow:0 10px 30px -12px rgba(0,0,0,.6)`;
	ghost.textContent = text.length > 400 ? text.slice(0, 400) : text; // the box shows a few lines at most: no need to lay out a long paste
	const tr = target?.r;
	// with no target on screen: to the top of the list when it shows, else out through the top, a little to the left
	const wr = !tr && visible(toward);
	const to = tr ? { x: tr.left + tr.width / 2, y: tr.top + tr.height / 2 } : wr ? { x: wr.left + wr.width / 2, y: wr.top + 16 } : { x: br.left + br.width * 0.3, y: -br.height };
	const from = { x: br.left + br.width / 2, y: br.top + br.height / 2 };
	const dx = to.x - from.x, dy = to.y - from.y;
	let arrive = 0;
	if (reduce) {
		layer.append(ghost);
		play(ghost, [{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: 'linear' });
		arrive = 60;
	} else if (variant === 'lift') {
		// C: straight up and away, a check pops where it was
		layer.append(ghost);
		play(ghost, [{ transform: 'none', opacity: 1, filter: 'blur(0)' }, { transform: 'translateY(-70px) scale(.94)', opacity: 0, filter: 'blur(2px)' }], { duration: 340, easing: GLIDE });
		const ok = document.createElement('div');
		ok.style.cssText = `position:fixed;left:${from.x - 22}px;top:${from.y - 22}px;width:44px;height:44px;border-radius:50%;background:var(--accent,#8286ff);color:var(--accent-fg,#0c0c1e);display:grid;place-items:center;font:700 22px/1 system-ui;opacity:0`;
		ok.textContent = '✓'; layer.append(ok);
		play(ok, [{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'scale(1.08)', offset: 0.35 }, { opacity: 1, transform: 'scale(1)', offset: 0.6 }, { opacity: 0, transform: 'scale(.9)' }], { duration: 420, delay: 120, easing: 'ease-out' });
		arrive = -1; // no target ring: the check is the confirmation
	} else if (variant === 'comet') {
		// B: the box folds into a dot at its ↑, the dot arcs over to the list with a short trail
		layer.append(ghost);
		const sx = br.right - 22, sy = from.y; // the ↑ button's centre
		play(ghost, [{ transform: 'none', opacity: 1 }, { transform: `translateX(${(br.width / 2 - 22) * 0.9}px) scaleX(.08) scaleY(.6)`, opacity: 0 }], { duration: 170, easing: 'cubic-bezier(.5,0,.9,.5)' });
		for (let i = 0; i < 3; i++) {
			const d = 10 - i * 2.5;
			const ox = document.createElement('div'), oy = document.createElement('div');
			ox.style.cssText = `position:fixed;left:${sx - d / 2}px;top:${sy - d / 2}px;width:${d}px;height:${d}px;will-change:transform`;
			oy.style.cssText = `width:100%;height:100%;border-radius:50%;background:var(--accent,#8286ff);box-shadow:0 0 12px var(--accent,#8286ff);opacity:${1 - i * 0.28};will-change:transform`;
			ox.append(oy); layer.append(ox);
			const ex = to.x - sx, ey = to.y - sy, delay = 140 + i * 28;
			play(ox, [{ transform: 'none' }, { transform: `translateX(${ex}px)` }], { duration: 340, delay, easing: 'cubic-bezier(.55,0,.6,1)' });
			play(oy, [{ transform: 'none', opacity: 0 }, { transform: `translateY(${ey * 0.35}px)`, opacity: 1 - i * 0.28, offset: 0.12 }, { transform: `translateY(${ey}px) scale(.6)`, opacity: 0 }], { duration: 340, delay, easing: 'cubic-bezier(.2,.6,.4,1)' });
		}
		arrive = 420;
	} else {
		// A, the pick: lift a little, then glide on a curve into the target, shrinking as it goes (X eases in, Y eases out:
		// it rises first, then sweeps across), fading out on arrival
		const wrapX = document.createElement('div'); wrapX.className = 'tfly-x';
		wrapX.append(ghost); layer.append(wrapX);
		const s = Math.max(0.08, Math.min(0.5, (tr ? Math.min(tr.height, 40) : 28) / br.width));
		play(wrapX, [{ transform: 'none' }, { transform: `translateX(${dx}px)` }], { duration: 440, delay: 60, easing: 'cubic-bezier(.5,0,.75,.6)' });
		play(ghost, [
			{ transform: 'none', offset: 0 },
			{ transform: 'translateY(-8px) scale(1.02)', offset: 0.12 },
			{ transform: `translateY(${dy * 0.55}px) scale(${(1 + s) / 2.4})`, offset: 0.55 },
			{ transform: `translateY(${dy}px) scale(${s})`, offset: 1 },
		], { duration: 500, easing: 'cubic-bezier(.3,.1,.4,1)' });
		play(ghost, [{ opacity: 1 }, { opacity: 1, offset: 0.78 }, { opacity: 0 }], { duration: 500, easing: 'linear' }); // still visible as it lands
		arrive = 400;
	}
	// the target answers: a ring that spreads and fades (Reduce Motion: a glow, no spread)
	if (tr && arrive >= 0) {
		const ring = document.createElement('div');
		const rad = Math.min(12, tr.height / 2);
		ring.style.cssText = `position:fixed;left:${tr.left - 2}px;top:${tr.top - 2}px;width:${tr.width + 4}px;height:${tr.height + 4}px;border-radius:${rad + 2}px;border:2px solid var(--accent,#8286ff);background:color-mix(in srgb,var(--accent,#8286ff) 14%,transparent);opacity:0`;
		layer.append(ring);
		play(ring, reduce ? [{ opacity: 0 }, { opacity: 0.8, offset: 0.3 }, { opacity: 0 }] : [{ opacity: 0, transform: 'scale(.92)' }, { opacity: 1, transform: 'scale(1)', offset: 0.3 }, { opacity: 0, transform: 'scale(1.06)' }],
			{ duration: reduce ? 220 : 200, delay: arrive, easing: 'ease-out' });
	}
	document.body.append(layer);
	const done = Promise.all(anims.map((a) => a.finished.catch(() => {})));
	return Promise.race([done, new Promise((r) => setTimeout(r, T(1200)))]).then(() => layer.remove()); // a hidden tab may never finish them
}
