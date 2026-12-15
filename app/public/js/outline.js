// The file viewer's Outline panel, one component for every preview that has one (Ben, 2026-12-03: "add md document outlines as a
// toggleable pane in md preview"; 2026-12-04: "add an outline panel … for PDF previews and for Word documents … the same component").
// - Markdown (mdOutline below): the rendered file's headings.
// - PDF, and Word/PowerPoint through their converted PDF (docOutline below): GET /api/file?outline=1 (lib/pdf-outline.mjs) answers the
//   PDF's bookmarks (a Word file's heading styles: LibreOffice writes them as bookmarks), else headings found by type size, else the
//   pages, listed with thumbnails (a deck's slide titles beside them). Asked only once the panel is first opened.
// The panel: the header's Outline button or ⌃⇧O toggles it. A pane at least NARROW px wide shows it as a column beside the text
// (on or off kept for this browser, localStorage `md-outline`, one setting for every kind); narrower (a phone, a thin pane) it
// slides over the text from the left with a scrim, closed by picking an entry, Esc (viewer.js asks _closeFloat() first), a tap on
// the scrim or ⌃⇧O, and starts closed for a file just opened. A ResizeObserver follows the pane across NARROW live.
// The outline is a tree: entries with children have a ▸ that folds them; a long outline (over OPEN_ALL entries) opens with its top
// level only, and children are drawn the first time they are opened (a schematic's thousands of bookmarks cost nothing folded).
// ↑↓ walk the entries, ← → fold and unfold, Enter jumps. As the preview scrolls, the entry of the section being read is marked
// (a binary search over the entries in page order; inside a folded branch its nearest shown parent), kept in view in the list.
// A live refresh (the file changed on disk, viewer.js paintViewer({refresh})) draws a new panel: what was folded open, the list's
// scroll and a slide-over left open are carried over per file (MEM), so a refresh never closes or jumps it.
// The column's width (Ben, 2026-12-09, task board: "make the document outline pane … width adjustable"): a grip on its right edge
// (sizer below) drags it with a mouse, a pen or a finger, between WMIN and WMAX px (and never past 55% of the pane, so the text keeps
// room); ← → on the focused grip step it (⇧ for bigger steps), Home / End go to the ends, a double-click (a double tap) or Enter
// puts the default back. One width for every kind, kept for this browser (localStorage `outline-width`; none kept = the CSS default). The slide-over of
// a narrow pane keeps its own fixed width.
// Nothing runs at load: viewer.js calls these for each preview it draws (mdOutline for rendered Markdown, docOutline through
// js/zoom-doc.js for page pictures, outlineBtn for the header).
import { h } from '/js/core.js'; import { letter, kl } from '/js/keys.js';
import { icon } from '/js/icons.js';

const KEY = 'md-outline', NARROW = 480, OPEN_ALL = 150;
const sideOn = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
const setSide = (on) => { try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch {} };
const WKEY = 'outline-width', WMIN = 140, WMAX = 520, WSTEP = 16;
const savedW = () => { try { return Number(localStorage.getItem(WKEY)) || 0; } catch { return 0; } };
const MEM = new Map(); // file id -> { float, open: Set of entry indexes, listTop, n } (a refresh's new panel picks it up)
const remember = (id, v) => { if (!id) return; MEM.delete(id); MEM.set(id, v); if (MEM.size > 40) MEM.delete(MEM.keys().next().value); };
let shown = null; // the panel on screen (⌃⇧O)
let lastBtn = null; // the header's Outline button (a PDF's panel is drawn after it, once js/zoom-doc.js has loaded)
let keyOn = false;
function onKey(e) {
	if (!letter(e, 'O') || !e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey || !shown?.host.isConnected || shown.host.closest('[hidden]')) return;
	e.preventDefault(); e.stopPropagation(); if (!e.repeat) shown.toggle();
}

/* host: the element that gets `.outlined` (the panel goes in before `before`); o:
   id: the file (MEM key); scroller(): what scrolls the preview; items: [{ t, lv, sub?, thumb?, off? }] or load(): Promise of
   { items, head?, alt? } (asked on first open); offset(it): its distance below the scroller's top edge now (px);
   order(items): the indexes in page order (default: as listed); empty: the words for no entries; float: 'sticky' (the panel sits in
   the scrolling element, Markdown) or 'abs' (beside it, PDF) */
export function outlinePanel(host, o) {
	const sc = o.scroller(), narrow = () => (o.width ? o.width() : sc.clientWidth) < NARROW; // width(): the whole preview's (a PDF's box narrows by the column it sits beside)
	const list = h('nav', { class: 'otin', 'aria-label': 'Outline', tabindex: -1 });
	const head = h('div', { class: 'othd', hidden: true });
	const scrim = h('div', { class: 'otscrim', 'aria-hidden': 'true' });
	const toc = h('div', { class: 'otoc ot-' + (o.float || 'sticky') }, scrim, h('div', { class: 'otpanel' }, head, list));
	host.insertBefore(toc, o.before || null);
	sizer(host, toc);
	const mem0 = MEM.get(o.id), mem = mem0 && !o.refresh ? { ...mem0, float: false } : mem0; // a slide-over left open comes back only on a live refresh, never on a file opened again
	let items = null, nodes = [], order = null, cur = null, raf = 0, quietUntil = 0, loading = null;
	let floatOpen = Boolean(mem?.float && narrow()), wasNarrow = narrow();
	const on = () => host.classList.contains('outlined');

	// the tree: each node's parent and children; a long outline opens with its top level only (or what this file had open)
	function build(list0) {
		items = list0; order = null; cur = null;
		const min = Math.min(99, ...items.map((x) => x.lv || 0)), roots = [], stack = [];
		nodes = items.map((it, i) => ({ it, i, lv: (it.lv || 0) - min, kids: [], parent: null, row: null, box: null, open: false }));
		for (const n of nodes) { while (stack.length && stack.at(-1).lv >= n.lv) stack.pop(); n.parent = stack.at(-1) || null; (n.parent ? n.parent.kids : roots).push(n); stack.push(n); }
		const kept = mem && mem.n === items.length ? mem.open : null;
		const all = items.length <= OPEN_ALL;
		for (const n of nodes) n.open = kept ? kept.has(n.i) : all || (n.lv === 0 && roots.length < 8);
		list.replaceChildren(...(roots.length ? drawRows(roots) : [h('div', { class: 'otnone' }, o.empty || 'No headings in this file')]));
		if (mem?.listTop) list.scrollTop = mem.listTop;
	}
	function drawRows(ns) {
		const out = [];
		for (const n of ns) {
			const it = n.it, kids = n.kids.length;
			const caret = kids ? h('button', { class: 'otc', type: 'button', tabindex: -1, 'aria-label': 'Fold or unfold', 'aria-expanded': String(n.open) }) : h('span', { class: 'otc none' });
			const thumb = it.thumb ? h('img', { class: 'otth', alt: '', 'data-src': it.thumb, draggable: 'false' }) : null;
			const btn = h('button', { class: 'oti', type: 'button', title: it.t, disabled: it.off ? '' : null, 'aria-expanded': kids ? String(n.open) : null }, thumb, h('span', { class: 'otl' }, it.t), it.sub ? h('span', { class: 'ots' }, it.sub) : null);
			n.row = h('div', { class: 'otr' + (thumb ? ' th' : ''), style: `--lv:${n.lv}` }, caret, btn);
			n.row._n = n;
			out.push(n.row);
			if (kids) { n.box = h('div', { class: 'otk', role: 'group', hidden: !n.open }); if (n.open) n.box.append(...drawRows(n.kids)); out.push(n.box); }
			if (thumb) thumbs().observe(thumb);
		}
		return out;
	}
	let io = null; // thumbnails load as they scroll into the list
	const thumbs = () => io ||= new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { e.target.src = e.target.dataset.src; io.unobserve(e.target); } }, { root: list, rootMargin: '300px 0px' });
	function fold(n, open) {
		if (!n.kids.length || n.open === open) return;
		n.open = open; for (const el of n.row.querySelectorAll('.otc, .oti')) el.setAttribute('aria-expanded', String(open)); // the entry too: ← → fold from it
		if (open && !n.box.childElementCount) n.box.append(...drawRows(n.kids));
		n.box.hidden = !open; cur = null; mark(true); save();
	}
	const save = () => remember(o.id, { float: floatOpen, open: new Set(nodes.filter((n) => n.open).map((n) => n.i)), listTop: list.scrollTop, n: items?.length ?? -1 });
	// the row that stands for node n: n itself, or the outermost folded branch it is inside
	const shownFor = (n) => { let s = n; for (let a = n.parent; a; a = a.parent) if (!a.open) s = a; return s; };
	const pick = (n) => {
		const s = n ? shownFor(n) : null; if (s === cur) return;
		cur?.row?.querySelector('.oti').classList.remove('on'); cur = s; if (!s?.row) return;
		const b = s.row.querySelector('.oti'); b.classList.add('on');
		const r = list.getBoundingClientRect(), ir = b.getBoundingClientRect(); // the list scrolls, never the preview
		if (ir.top < r.top) list.scrollTop -= r.top - ir.top + 8; else if (ir.bottom > r.bottom) list.scrollTop += ir.bottom - r.bottom + 8;
	};
	// the section being read: the last entry (in page order) at or above the top of the pane, with a little slack
	function mark(force) {
		if (!on() || !items?.length || (!force && performance.now() < quietUntil)) return;
		order ||= o.order ? o.order(items) : items.map((_, i) => i);
		let lo = 0, hi = order.length - 1, k = -1;
		while (lo <= hi) { const m = (lo + hi) >> 1, off = o.offset(items[order[m]]); if (off != null && off <= 24) { k = m; lo = m + 1; } else hi = m - 1; }
		pick(k >= 0 ? nodes[order[k]] : null);
	}
	const stop = new AbortController();
	const gone = () => { if (host.isConnected) return false; stop.abort(); ro.disconnect(); io?.disconnect(); if (shown?.host === host) shown = null; return true; };
	sc.addEventListener('scroll', () => { if (gone()) return; cancelAnimationFrame(raf); raf = requestAnimationFrame(() => mark()); }, { passive: true, signal: stop.signal });
	list.addEventListener('scroll', () => { clearTimeout(list._t); list._t = setTimeout(save, 200); }, { passive: true, signal: stop.signal });
	async function ensure() { // the entries, asked for the first time the panel shows
		if (items || loading) return;
		if (!o.load) return build(o.items || []);
		list.replaceChildren(h('div', { class: 'otnone' }, 'Loading…'));
		loading = o.load().catch(() => null).then((r) => {
			loading = null; if (gone()) return;
			if (r?.head) { head.hidden = false; head.replaceChildren(...[].concat(r.head)); }
			build(r?.items || []); requestAnimationFrame(() => mark(true));
		});
	}
	host._reload = (r) => { if (r.head) { head.hidden = false; head.replaceChildren(...[].concat(r.head)); } build(r.items || []); requestAnimationFrame(() => mark(true)); }; // the Outline/Pages switch (docOutline)
	const draw = (want) => {
		const was = on();
		host.classList.toggle('outlined', want); host.classList.toggle('onarrow', want && narrow());
		if (o.before) o.before.inert = want && narrow(); // the slide-over is modal: Tab stays in it, the preview behind the scrim is out of reach
		(host._btn || (lastBtn?.isConnected ? lastBtn : null))?._paint();
		if (want) { ensure(); cur = null; requestAnimationFrame(() => mark(true)); }
		if (was !== want) host.dispatchEvent(new Event('mdlayout', { bubbles: true })); // wide tables measure again (js/md-tables.js); the PDF lays its pages out again
	};
	// what shows for this width: the kept column when wide, the slide-over only if it was opened while narrow
	const fit = () => draw(narrow() ? floatOpen : sideOn());
	const ro = new ResizeObserver(() => {
		if (gone()) return;
		const n = narrow(); if (n === wasNarrow) return;
		wasNarrow = n; floatOpen = false; save(); fit();
	});
	ro.observe(host);
	const closeFloat = (focus = true) => { if (!narrow() || !floatOpen) return false; floatOpen = false; save(); fit(); if (focus) (o.focus?.() || sc).focus({ preventScroll: true }); return true; };
	const jump = (n) => {
		if (n.it.off) return;
		closeFloat(); // first: the slide-over takes no room, but the jump should land where it will be read
		const off = o.offset(n.it); if (off == null) return;
		sc.scrollTop += off - 8;
		quietUntil = performance.now() + 250; pick(n); // the entry picked is the one marked, even near the end where it cannot reach the top
	};
	list.addEventListener('click', (e) => {
		const row = e.target.closest('.otr'); if (!row) return;
		if (e.target.closest('.otc')) return fold(row._n, !row._n.open);
		if (e.target.closest('.oti')) jump(row._n);
	});
	// the keyboard inside the list: ↑↓ between the entries shown, ← folds (or goes to the parent), → unfolds (or into the first child)
	list.addEventListener('keydown', (e) => {
		const row = e.target.closest?.('.otr'); if (!row || e.altKey || e.ctrlKey || e.metaKey) return; // the entry or its ▸ (focused by a click)
		const n = row._n, rows = [...list.querySelectorAll('.otr')].filter((r) => r.offsetParent), at = rows.indexOf(n.row);
		const go = (r) => { if (!r) return; e.preventDefault(); r.querySelector('.oti').focus(); };
		if (e.key === 'ArrowDown') go(rows[at + 1]);
		else if (e.key === 'ArrowUp') go(rows[at - 1]);
		else if (e.key === 'ArrowLeft') { e.preventDefault(); if (n.open && n.kids.length) fold(n, false); else go(n.parent?.row); }
		else if (e.key === 'ArrowRight') { e.preventDefault(); if (n.kids.length && !n.open) fold(n, true); else if (n.open) go(n.kids[0]?.row); }
	});
	scrim.addEventListener('click', () => closeFloat());
	o.closeOn?.addEventListener('click', () => closeFloat(false), { signal: stop.signal }); // a click on the text (Markdown) closes the slide-over too
	const toggle = () => { const want = !on(); if (narrow()) { floatOpen = want; save(); fit(); if (want) requestAnimationFrame(() => (list.querySelector('.oti.on') || list.querySelector('.oti'))?.focus({ preventScroll: true })); else (o.focus?.() || sc).focus({ preventScroll: true }); } else { setSide(want); fit(); } };
	host._closeFloat = closeFloat; // Esc (viewer.js)
	host._outline = (want) => { if (want !== on()) toggle(); }; // from outlineBtn
	host._outlineState = () => ({ on: on(), narrow: narrow(), float: floatOpen, cur: cur ? cur.i : -1, n: items?.length ?? 0, shown: nodes.filter((n) => n.row?.offsetParent).length, side: sideOn(), w: on() && !narrow() ? Math.round(toc.getBoundingClientRect().width) : 0, kept: savedW() }); // read by the tests
	shown = { host, toggle };
	if (!keyOn) { keyOn = true; addEventListener('keydown', onKey, true); }
	if (narrow() ? floatOpen : sideOn()) draw(true);
	return host;
}

// the column's grip (see the top): host gets `--otw` and `.otsized` while a width is kept; toc is the column it sizes
function sizer(host, toc) {
	const g = h('div', { class: 'otgrip', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the outline', title: 'Drag to resize · double-click to reset', tabindex: 0, 'aria-valuemin': String(WMIN) });
	toc.append(g);
	const max = () => Math.max(WMIN, Math.min(WMAX, Math.round(host.clientWidth * 0.55)));
	const now = () => Math.round(toc.getBoundingClientRect().width);
	let w = savedW(), raf = 0, lastTap = 0;
	if (w) w = Math.round(Math.min(WMAX, Math.max(WMIN, w))); // a hand-edited or older value
	const paint = () => { host.classList.toggle('otsized', w > 0); if (w) host.style.setProperty('--otw', w + 'px'); else host.style.removeProperty('--otw'); };
	const sync = () => { g.setAttribute('aria-valuemax', String(max())); g.setAttribute('aria-valuenow', String(now() || w)); }; // the width shown (the CSS may cap a kept one)
	const laid = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; host.dispatchEvent(new Event('mdlayout', { bubbles: true })); }); }; // wide tables measure again (js/md-tables.js); a PDF lays out by its own ResizeObserver
	const set = (v, save) => {
		w = v ? Math.round(Math.min(max(), Math.max(WMIN, v))) : 0; paint(); sync(); laid();
		if (save) try { if (w) localStorage.setItem(WKEY, String(w)); else localStorage.removeItem(WKEY); } catch {}
	};
	paint();
	g.addEventListener('pointerdown', (e) => {
		if (e.button !== 0) return;
		e.preventDefault(); e.stopPropagation();
		try { g.setPointerCapture(e.pointerId); } catch {}
		const x0 = e.clientX, w0 = now(), press = new AbortController(), opt = { signal: press.signal }; let moved = false;
		host.classList.add('otresizing'); document.body.classList.add('resizing');
		const move = (ev) => { if (!moved && Math.abs(ev.clientX - x0) < 2) return; moved = true; set(w0 + ev.clientX - x0, false); };
		// the press ends once, however it ends: up, cancel, or the capture lost (the panel redrawn under it by a live refresh)
		const end = (ev) => {
			if (press.signal.aborted) return; press.abort();
			host.classList.remove('otresizing'); document.body.classList.remove('resizing');
			if (moved || ev.type !== 'pointerup' || e.pointerType === 'mouse') { lastTap = 0; return moved && set(w, true); } // only two taps in a row reset
			if (ev.timeStamp - lastTap < 350) { lastTap = 0; set(0, true); } else lastTap = ev.timeStamp; // a double tap resets: touch-action none leaves a finger no double-click
		};
		g.addEventListener('pointermove', move, opt);
		for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) g.addEventListener(t, end, opt);
	});
	g.addEventListener('dblclick', (e) => { e.preventDefault(); set(0, true); });
	g.addEventListener('keydown', (e) => {
		if (e.altKey || e.ctrlKey || e.metaKey) return;
		const step = e.shiftKey ? WSTEP * 4 : WSTEP, base = w || now();
		const v = e.key === 'ArrowLeft' ? base - step : e.key === 'ArrowRight' ? base + step : e.key === 'Home' ? WMIN : e.key === 'End' ? max() : e.key === 'Enter' ? 0 : null;
		if (v === null) return;
		e.preventDefault(); e.stopPropagation(); set(v, true); // stopped: ← → would page the preview (viewer-split.js pageKeys)
	});
	g.addEventListener('focus', sync); // aria-valuenow read when it is wanted, not at every draw
}

// the viewer header's Outline button; target(): the shown preview's host (drawn just after the header, so it is read a beat later)
export function outlineBtn(target) {
	const b = h('button', { class: 'vbtn vicon vtocbtn', type: 'button', title: kl('Outline: the headings of this file (⌃⇧O)'), 'aria-label': 'Outline' }, icon('outline', 18));
	b._paint = () => { const el = target(); if (el) el._btn = b; b.setAttribute('aria-pressed', String(Boolean(el?.classList.contains('outlined')))); };
	b.addEventListener('click', () => { const el = target(); el?._outline?.(!el.classList.contains('outlined')); b._paint(); });
	queueMicrotask(b._paint);
	lastBtn = b;
	return b;
}

// a rendered Markdown file (Ben, 2026-12-03: "add md document outlines as a toggleable pane in md preview"): its headings h1-h6,
// nested by level, from the rendered `.prose` (the entries hold the heading elements, no ids needed; a heading with no text is left
// out, an image's alt stands in). el: the viewer's `.vmd` (js/md-zoom.js); scroller(): what scrolls it; id: the file
const hLabel = (hd) => hd.textContent.trim() || [...hd.querySelectorAll('img[alt]')].map((i) => i.alt).join(' ').trim();
export function mdOutline(el, scroller, id, refresh = false) {
	const prose = el.querySelector(':scope > .prose'), sc = scroller();
	const items = [...prose.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter((hd) => hLabel(hd) && !hd.closest('.inl')).map((hd) => ({ t: hLabel(hd), lv: Number(hd.tagName[1]), el: hd })); // not the headings of a linked file previewed inline (initMdInline)
	return outlinePanel(el, { id: 'md:' + (id || ''), refresh, scroller, before: prose, items, float: 'sticky', closeOn: prose, offset: (it) => it.el.getBoundingClientRect().top - sc.getBoundingClientRect().top });
}

/* A PDF's outline (also Word and PowerPoint, shown as their PDF): wrap is the viewer's `.zdocwrap`, box what scrolls, imgs the page
   pictures (page n = imgs[n-1]); url: the file's /api/file URL; unit: 'page' or 'slide'; thumb(n): a small picture of page n. */
export function docOutline(wrap, { d, url, box, imgs, unit = 'page', thumb, focus, refresh = false }) {
	const Unit = unit[0].toUpperCase() + unit.slice(1);
	const pageItems = (titles = []) => imgs.map((_, k) => { const t = (titles[k] || '').trim(), label = `${Unit} ${k + 1}`; return { t: t && t.toLowerCase() !== label.toLowerCase() ? t : label, sub: t && t.toLowerCase() !== label.toLowerCase() ? String(k + 1) : null, lv: 0, p: k + 1, y: 0, thumb: thumb(k + 1) }; });
	let got = null, mode = 'outline';
	const NAMES = { styles: 'Headings', bookmarks: 'Bookmarks', headings: 'Headings' };
	const headFor = () => {
		const n = got.source === 'pages' ? imgs.length : got.items.length;
		const parts = [h('span', { class: 'otsrc' }, mode === 'pages' || got.source === 'pages' ? `${Unit}s · ${imgs.length}` : `${NAMES[got.source]} · ${n}`)];
		if (got.source !== 'pages') parts.push(h('button', { class: 'otsw', type: 'button', onclick: () => { mode = mode === 'pages' ? 'outline' : 'pages'; wrap._reload(view()); } }, mode === 'pages' ? (NAMES[got.source] || 'Outline') : `${Unit}s`));
		if (got.more && mode !== 'pages') parts.push(h('span', { class: 'otmore' }, `${got.more.toLocaleString()} deeper not listed`));
		return parts;
	};
	const view = () => {
		if (mode === 'pages' || got.source === 'pages') { const ar = box.querySelector('.zcol')?.style.getPropertyValue('--ar'); if (ar) wrap.style.setProperty('--ar', ar); return { items: pageItems(got.titles), head: headFor() }; } // thumbnails take the pages' shape before they load
		return { items: got.items.map((it) => ({ ...it, off: !it.p || it.p > imgs.length ? true : undefined })), head: headFor() };
	};
	const offset = (it) => { const im = imgs[(it.p || 1) - 1]; if (!im) return null; const r = im.getBoundingClientRect(); return r.top + (it.y || 0) * r.height - box.getBoundingClientRect().top; };
	return outlinePanel(wrap, {
		refresh, width: () => wrap.clientWidth,
		id: 'doc:' + d.path, scroller: () => box, before: box, float: 'abs', focus, offset,
		order: (items) => items.map((it, i) => i).filter((i) => !items[i].off).sort((a, b) => (items[a].p - items[b].p) || ((items[a].y || 0) - (items[b].y || 0)) || b - a), // ties (bookmarks with no spot on the page): the first listed is the last in order, so it is the one marked
		empty: 'Nothing to list',
		load: async () => {
			try { const r = await fetch(url + '&outline=1', { credentials: 'same-origin' }); got = r.ok ? await r.json() : null; } catch { got = null; }
			if (!got || !Array.isArray(got.items)) got = { source: 'pages', items: [], titles: [] };
			if (got.source === 'pages') mode = 'pages';
			return view();
		},
	});
}
