/* See-through words over the viewer's PDF and Word/PowerPoint page pictures (Ben, 2026-12-07: "why is docx viewer highlighting all
   offset?"). A page is a picture (pdftoppm), so a double-click or a drag selected the whole picture and painted the page blue, and
   the browser's Find saw no words. Each page now gets a layer of transparent words from the server (`&page=N&text=1`,
   lib/pdf-text.mjs), each word placed over its twin in the picture, as pdf.js does: selection, copy, a double-click on a word and
   Find highlight the words themselves, at every zoom, on a phone (long press) too; a copy gives the text with its spaces and lines.
   How a word lines up: its box comes as fractions of the page (x of the width, y of the height). left and top are percentages of
   the page; the font size is in cqw (the page wrapper is an inline-size container), so the layer scales with the picture and
   never needs redrawing on a zoom. The font size makes the font's content box (ascent + descent, what a selection or Find
   highlight paints) as tall as the word's box, and scaleX stretches the word to its box's width (measured once on a canvas).
   A layer is fetched when its page comes within about two screens; nothing runs at load: zoomDoc calls pageWrap and textLayers. */
import { h } from '/js/core.js';

const FONT = 'sans-serif';
let metrics = null; // the layer font's content-box height and ascent per em, and a canvas to measure words on
function measure() {
	if (metrics) return metrics;
	const ctx = document.createElement('canvas').getContext('2d');
	let r = 1.15, asc = 0.9;
	if (ctx) {
		ctx.font = `100px ${FONT}`;
		const m = ctx.measureText('Hg');
		if (m.fontBoundingBoxAscent > 0 && m.fontBoundingBoxDescent >= 0) { asc = m.fontBoundingBoxAscent / 100; r = (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent) / 100; }
	}
	metrics = { r, asc, ctx, cache: new Map() };
	return metrics;
}
// a word's width in em of the layer font
function emWidth(t) {
	const m = measure(); let w = m.cache.get(t);
	if (w == null) { w = m.ctx ? m.ctx.measureText(t).width / 100 : t.length * 0.5; if (m.cache.size > 20000) m.cache.clear(); m.cache.set(t, w); }
	return w;
}

// the page's picture in a wrapper the text layer sits in (the picture stays .zpg, as the rest of the viewer expects)
export const pageWrap = (im) => h('div', { class: 'zpw' }, im);

// a page's layer from its answer { ar, lines: [[[x0, y0, x1, y1, text], ...], ...] }
export function fillLayer(layer, ans) {
	const { r } = measure(), ar = Number(ans?.ar) || 1.2941, kids = [];
	for (const line of ans?.lines || []) {
		line.forEach(([x0, y0, x1, y1, t], i) => {
			const fs = ((y1 - y0) * ar) / r; // in page widths: the content box is the word box's height
			const em = emWidth(t), k = em > 0 ? (x1 - x0) / (fs * em) : 1;
			const top = y0 * 100, lead = ((r - 1) / 2) * fs * 100; // line-height 1: the content box starts (r - 1) / 2 em above the span's box
			const next = line[i + 1], gap = next ? Math.max(0, next[0] - x1) / (fs * k) : 0; // the space after it (for copy) fills the gap to the next word, no more: overlapping highlights would show seams
			const ws = next ? `;word-spacing:${(gap - emWidth(' ')).toFixed(4)}em` : '';
			kids.push(h('span', { style: `left:${(x0 * 100).toFixed(3)}%;top:calc(${top.toFixed(3)}% + ${lead.toFixed(4)}cqw);font-size:${(fs * 100).toFixed(4)}cqw;transform:scaleX(${k.toFixed(4)})${ws}` }, next ? t + ' ' : t));
		});
		kids.push(h('br', { role: 'presentation' }));
	}
	layer.replaceChildren(...kids);
	layer.dataset.words = String(kids.length - (ans?.lines?.length || 0));
}

/* the selected words as text: each word is a box of its own, so the browser's own copy would put a line break after every one. A
   word, cut where the selection starts or ends in it, then its space; a line break per line and between pages. */
export function selectedText(sel) {
	if (!sel?.rangeCount || sel.isCollapsed) return null;
	const rg = sel.getRangeAt(0), root = rg.commonAncestorContainer.nodeType === 1 ? rg.commonAncestorContainer : rg.commonAncestorContainer.parentElement;
	const scope = root.closest('.ztl') || root;
	const parts = scope.matches('.ztl > span') ? [scope] : [...scope.querySelectorAll('.ztl > span, .ztl > br')].filter((n) => rg.intersectsNode(n));
	if (!parts.length) return null;
	let out = '', page = null;
	for (const n of parts) {
		if (page && n.parentElement !== page && out) out = out.replace(/\n*$/, '\n\n'); // a blank line between pages
		page = n.parentElement;
		if (n.tagName === 'BR') { out = out.replace(/ +$/, '') + '\n'; continue; }
		const tn = n.firstChild; if (!tn) continue;
		const a = rg.startContainer === tn ? rg.startOffset : 0, b = rg.endContainer === tn ? rg.endOffset : tn.length;
		out += tn.data.slice(a, b);
	}
	return out.replace(/ +$/, '').replace(/\n+$/, '');
}

/* every page's layer, fetched the first time its page comes within two screens; a page that goes further than that drops its words
   (kept as data, drawn again when it comes back) unless the selection is in them, so a long document holds a few pages' spans.
   box: what scrolls; wraps: the pages' .zpw; url(k): page k's text URL. While a zoom moves (zoomDoc's moving()), the layers are
   hidden (.zdoc.zmoving), so a pinch frame restyles no spans. */
export function textLayers(box, wraps, url) {
	if (typeof IntersectionObserver !== 'function') return;
	const io = new IntersectionObserver((es) => {
		for (const e of es) {
			const w = e.target, k = Number(w.dataset.page);
			let layer = w.querySelector(':scope > .ztl');
			if (!e.isIntersecting) { const s = getSelection(); if (layer && w._ans && !(s?.rangeCount && !s.isCollapsed && s.getRangeAt(0).intersectsNode(layer))) layer.replaceChildren(); continue; }
			if (!layer) { layer = h('div', { class: 'ztl' }); w.append(layer); }
			if (w._ans) { if (!layer.firstChild) fillLayer(layer, w._ans); continue; }
			if (w._asked) continue; w._asked = true;
			fetch(url(k), { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((ans) => { if (!ans || !w.isConnected) return; w._ans = ans; fillLayer(layer, ans); }).catch(() => {});
		}
	}, { root: box, rootMargin: '200% 0px' });
	wraps.forEach((w, i) => { w.dataset.page = String(i + 1); io.observe(w); });
	// only a selection that starts and ends in the pages: anything wider (select all) keeps the browser's own copy
	box.addEventListener('copy', (e) => { const s = getSelection(), rg = s?.rangeCount ? s.getRangeAt(0) : null; if (!rg || !box.contains(rg.startContainer) || !box.contains(rg.endContainer)) return; const t = selectedText(s); if (t == null || !e.clipboardData) return; e.clipboardData.setData('text/plain', t); e.preventDefault(); });
}
