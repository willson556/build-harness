// The file viewer's PDF view: the pages as pictures that zoom, with their Outline panel (js/outline.js). Moved out of js/viewer.js
// (2026-12-04) when the outline and the refresh memory were added. Nothing runs at load: viewer.js calls zoomDoc() per PDF or office file shown.
import { h } from '/js/core.js';
import { docOutline } from '/js/outline.js';
import { pageUnit } from '/js/office-view.js';
import { pageWrap, textLayers } from '/js/text-layer.js';

/* PDFs in the viewer zoom too (Ben, 2026-11-24: "make sure pdf can zoom too"). The browser's own PDF viewer in a frame cannot be
   zoomed on an iPhone or in the iPhone app, and the page's zoom lock gets in its way elsewhere, so the viewer shows the pages as
   pictures (the server's pdftoppm pages, as the chat's inline preview does) in a column that scrolls natively (momentum on a
   phone) and zooms: the column is fit width × zoom, so the browser lays it out and scrolls it. Pinch (two touches: the box keeps
   touch-action pan-x pan-y and cancels a two-finger move, as pdf.js does), Safari's trackpad pinch (gesture events), ⌃+wheel,
   + − 0 (out to ZMIN, the column centred; no double-tap or double-click zoom, Ben 2026-12-07: a double-click only selects a word). Once a zoom settles the pages are fetched again at the width they are drawn at
   (up to the server's 3200 px). Zoomed in, the viewer's swipe-away stands aside. A PDF the server cannot render, or one on
   another machine, keeps the browser's own viewer in a frame (Raw opens it in a tab either way). */
const PDF_MAX = 200, ZMIN = 0.25; // ZMIN: pictures and PDFs zoom out to a quarter of fit, centred (Ben, 2026-12-01; js/viewer.js has the same for pictures)
// d: the file's /api/file answer (pages, path, mtime, name); fileUrl: viewer.js's
export function zoomDoc(d, { fileUrl, refresh = false }) {
	const n = Math.min(d.pages, PDF_MAX), base = fileUrl(d.path, { v: d.mtime }); // v: a changed file's pages are not the browser's cached pictures
	const col = h('div', { class: 'zcol' });
	const box = h('div', { class: 'zdoc', tabindex: -1 }, col);
	const fitBtn = h('button', { class: 'zfit', type: 'button', title: 'Back to fit width (0)', hidden: true });
	const wrap = h('div', { class: 'zdocwrap' }, box, fitBtn);
	const imgs = [];
	for (let i = 1; i <= n; i++) {
		// not loaded yet: the page's ratio (aspect-ratio without auto); Safari sizes a lazy picture still loading by its alt text (119 px),
		// so the column was too short to scroll to a page further down (a pop-out's or a reopened file's place, js/file-places.js)
		const im = h('img', { class: 'zpg', alt: `${d.name}, page ${i}`, loading: i <= 2 ? 'eager' : 'lazy', decoding: 'async', draggable: 'false', style: 'aspect-ratio: var(--ar, 612 / 792)' }); // style-ok: cleared on load so the page's own ratio takes over
		im.addEventListener('load', () => { im.dataset.ok = im.src; delete im.dataset.bad; im.style.aspectRatio = ''; /* its own ratio from now (a landscape page in a portrait file) */ if (i === 1 && im.naturalWidth) col.style.setProperty('--ar', `${im.naturalWidth} / ${im.naturalHeight}`); });
		// a sharper copy that fails (a slow or refused render) falls back to the last one that loaded; with none, the page says so
		im.addEventListener('error', () => { if (im.dataset.ok && im.src !== im.dataset.ok) { im.src = im.dataset.ok; return; } im.dataset.bad = '1'; im.style.aspectRatio = ''; im.alt = `Page ${i} could not be drawn`; });
		imgs.push(im); col.append(pageWrap(im)); // the page's see-through words go in its wrapper (js/text-layer.js)
	}
	if (d.pages > n) col.append(h('div', { class: 'vmsg' }, `The first ${n} of ${d.pages} pages. The raw file button in the header opens the whole PDF.`));
	let s = 1, fitW = 0, want = 0, settle = 0;
	const PAD = 8, off = () => Math.abs(s - 1) > 0.01;
	let still = 0; const moving = () => { box.classList.add('zmoving'); clearTimeout(still); still = setTimeout(() => box.classList.remove('zmoving'), 200); }; // the see-through words hide while a zoom moves (js/text-layer.js)
	let lastW = 0; const width = () => { const w = Math.round(fitW * s); if (lastW && w !== lastW) moving(); lastW = w; col.style.width = w + 'px'; col.style.setProperty('--z', s); col.style.marginLeft = s < 1 ? Math.max(PAD, Math.round((box.clientWidth - w) / 2)) + 'px' : ''; }; // zoomed out: centred
	const sharpen = () => {
		const w = Math.min(3200, Math.max(800, Math.ceil((fitW * s * (devicePixelRatio || 1)) / 400) * 400));
		if (w === want) return;
		want = w;
		for (const [k, im] of imgs.entries()) im.src = `${base}&page=${k + 1}&w=${w}`; // the shown picture stays until the new one has loaded
	};
	const layout = () => {
		const bw = box.clientWidth; if (!bw) return;
		const old = fitW, nw = Math.max(100, bw - 2 * PAD); if (nw === old) return;
		const x = old ? (box.scrollLeft) / old : 0, y = old ? (box.scrollTop - col.offsetTop) / old : 0; // a turned phone or a dragged pane keeps the place it was showing
		fitW = nw; width();
		if (old) { box.scrollLeft = x * fitW; box.scrollTop = col.offsetTop + y * fitW; } else if (keep) { goTo(keep); keep = null; } // a live redraw: keepPlace's (js/viewer-split.js)
		draw(); sharpen();
	};
	function draw() {
		const z = s > 1.01;
		wrap.classList.toggle('zoomed', z); box.classList.toggle('zoomed', z); fitBtn.hidden = !off();
		if (off()) fitBtn.textContent = Math.round(s * 100) + '%';
	}
	// the point (px, py) of the box stays over the same spot of the document
	const zoomAt = (ns, px, py) => {
		ns = Math.min(5, Math.max(ZMIN, ns)); if (Math.abs(ns - s) < 1e-4 || !fitW) return;
		const x = (box.scrollLeft + px - col.offsetLeft) / s, y = (box.scrollTop + py - col.offsetTop) / s;
		s = ns; width();
		box.scrollLeft = col.offsetLeft + x * s - px; box.scrollTop = col.offsetTop + y * s - py;
		draw(); clearTimeout(settle); settle = setTimeout(sharpen, 250);
	};
	const at = (cx, cy) => { const r = box.getBoundingClientRect(); return [cx - r.left, cy - r.top]; };
	new ResizeObserver(layout).observe(box);
	fitBtn.addEventListener('click', () => { zoomAt(1, box.clientWidth / 2, box.clientHeight / 2); box.focus({ preventScroll: true }); });
	// two fingers: pinch (and the midpoint drags the page along); one finger is the browser's own scrolling
	let pinch = null, raf = 0;
	const mid = (t) => at((t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);
	const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1;
	box.addEventListener('touchstart', (e) => {
		if (e.touches.length === 2) {
			const [mx, my] = mid(e.touches);
			pinch = { d: dist(e.touches), s, x: (box.scrollLeft + mx - col.offsetLeft) / s, y: (box.scrollTop + my - col.offsetTop) / s };
		}
	}, { passive: true });
	box.addEventListener('touchmove', (e) => {
		if (!pinch || e.touches.length < 2) return;
		if (e.cancelable) e.preventDefault();
		const t = [...e.touches], p = pinch; // this pinch: a release in the same frame clears `pinch` before the frame runs
		cancelAnimationFrame(raf);
		raf = requestAnimationFrame(() => {
			const ns = Math.min(5, Math.max(ZMIN, (p.s * dist(t)) / p.d)), [mx, my] = mid(t);
			s = ns; width();
			box.scrollLeft = col.offsetLeft + p.x * s - mx; box.scrollTop = col.offsetTop + p.y * s - my;
			draw();
		});
	}, { passive: false });
	const tend = (e) => { if (pinch && e.touches.length < 2) { pinch = null; clearTimeout(settle); settle = setTimeout(sharpen, 250); } };
	box.addEventListener('touchend', tend); box.addEventListener('touchcancel', tend);
	// Safari's trackpad pinch (macOS); on iOS the same events come with two touches, handled above
	let g = null, gAt = 0;
	box.addEventListener('gesturestart', (e) => {
		e.preventDefault(); if (pinch) return;
		const r = box.getBoundingClientRect();
		g = { s, x: Number.isFinite(e.clientX) ? e.clientX - r.left : box.clientWidth / 2, y: Number.isFinite(e.clientY) ? e.clientY - r.top : box.clientHeight / 2 }; gAt = Date.now();
	}, { passive: false });
	box.addEventListener('gesturechange', (e) => { e.preventDefault(); if (!g || pinch) return; gAt = Date.now(); zoomAt(g.s * e.scale, g.x, g.y); }, { passive: false });
	box.addEventListener('gestureend', (e) => { e.preventDefault(); g = null; gAt = Date.now(); }, { passive: false });
	box.addEventListener('wheel', (e) => {
		if (!e.ctrlKey) return; // a plain wheel or two-finger scroll scrolls the pages
		e.preventDefault(); if (g || Date.now() - gAt < 300) return;
		zoomAt(s * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.01)), ...at(e.clientX, e.clientY));
	}, { passive: false });
	wrap._key = (e) => {
		const cx = box.clientWidth / 2, cy = box.clientHeight / 2;
		if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAt(s * 1.5, cx, cy); }
		else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomAt(s / 1.5, cx, cy); }
		else if (e.key === '0') { e.preventDefault(); zoomAt(1, cx, cy); }
	};
	let keep = null; const goTo = (p) => { const im = imgs[Math.min(p.page, imgs.length - 1)]; s = p.s; width(); box.scrollLeft = p.x * fitW * s; box.scrollTop = p.end ? box.scrollHeight : im ? im.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + p.f * im.offsetHeight : 0; }; wrap._restore = (p) => { if (p.ar) col.style.setProperty('--ar', p.ar); if (fitW) { goTo(p); draw(); } else { keep = p; layout(); } return box; }; /* again while the pages settle (keepPlace) */ wrap._place = () => { const t = box.getBoundingClientRect().top, i = Math.max(0, imgs.findIndex((im) => im.getBoundingClientRect().bottom > t)), im = imgs[i]; return { s, page: i, f: im ? (t - im.getBoundingClientRect().top) / (im.offsetHeight || 1) : 0, x: box.scrollLeft / (fitW * s || 1), ar: col.style.getPropertyValue('--ar'), end: box.scrollTop > 0 && box.scrollTop >= box.scrollHeight - box.clientHeight - 4 }; }; // a live redraw keeps zoom, page and place (keepPlace in js/viewer-split.js)
	wrap._state = () => ({ s, fitW, want, colW: col.offsetWidth, colLeft: col.offsetLeft, boxW: box.clientWidth, left: box.scrollLeft, top: box.scrollTop, pages: imgs.length }); // read by the tests
	// the Outline panel (js/outline.js): bookmarks, headings or pages with thumbnails; beside the pages or sliding over them
	if (!d.host) textLayers(box, imgs.map((im) => im.parentElement), (k) => `${base}&page=${k}&text=1`); // selection, copy and Find on the words
	if (!d.host) docOutline(wrap, { d, url: base, box, imgs, unit: pageUnit(d, (/\.(\w+)$/.exec(d.name || '')?.[1] || '').toLowerCase()), thumb: (k) => `${base}&page=${k}&w=400&thumb=1`, focus: () => box, refresh }); // thumb=1: the server draws it after page pictures (routes/files.mjs)
	return wrap;
}
