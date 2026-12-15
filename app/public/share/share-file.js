/* A file shared on its own (lib/share-items.mjs, Ben 2026-12-10: "sharing just a reply or a file publicly ... rendered in the viewer, with
   previews for the supported types"). share.js loads the page and, when /data says the link is a file, hands its description here
   (window.shareFile, or shareFileLast if this module came second). Everything comes from this link's own answers: /s/<token>/raw (the copy
   frozen when the link was made) and /s/<token>/page/<n>.png (a PDF's or document's pages, rendered then). Runs in the same sandbox as the
   chat viewer (opaque origin, no cookies, no storage); Markdown goes through share.js's md() (marked + DOMPurify + KaTeX + highlight.js),
   code through its hlPre(), a CSV or TSV through build's own parser (js/csv-parse.js), a 3D mesh through build's own viewer
   (js/model-view.js, three.js), served here under /s/_/. */
const T = location.pathname.split('/')[2] || '', RAW = `/s/${T}/raw`;
const $ = (id) => document.getElementById(id);
const el = (tag, attrs, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) { if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v); } for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k))); return e; };
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10 * 1048576 ? 0 : 1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
const TEXT_MAX = 2 << 20, CSV_ROWS = 5000;
const msg = (t, sub) => el('div', { class: 'vmsg' }, el('b', null, t), sub ? el('div', { class: 'sub' }, sub) : null);
async function text() { const r = await fetch(RAW, { credentials: 'omit', cache: 'no-store' }); if (!r.ok) throw new Error(`could not load it (${r.status})`); return r.text(); }

function head(it) {
	return el('div', { class: 'sfhead' }, el('b', { class: 'sfname' }, it.name || 'File'), el('span', { class: 'sub' }, ` ${size(it.size || 0)}`),
		el('a', { class: 'btn sm sfdl', href: `${RAW}?dl=1`, target: '_blank', rel: 'noopener noreferrer' }, 'Download'));
}
async function body(it) {
	switch (it.view) {
		case 'markdown': { const t = await text(); const m = window.shareMd(t.length > TEXT_MAX ? t.slice(0, TEXT_MAX) : t); m.classList.add('sfmd'); return m; }
		case 'text': { const t = await text(); return window.shareHl(t.length > TEXT_MAX ? t.slice(0, TEXT_MAX) + '\n… (download for the rest)' : t, it.name || ''); }
		case 'csv': return csvTable(await text(), it);
		case 'image': return el('div', { class: 'sfimg' }, el('img', { src: RAW, alt: it.name || 'picture', decoding: 'async' }));
		case 'audio': return el('audio', { src: RAW, controls: true, preload: 'metadata', class: 'sfmedia' });
		case 'video': return el('video', { src: RAW, controls: true, playsinline: true, preload: 'metadata', class: 'sfmedia' });
		case 'pdf': case 'office': {
			const p = it.pages || { shown: 0, total: 0 };
			if (!p.shown) return msg('No preview of this document', 'Download it to read it.');
			return el('div', { class: 'sfpages' }, Array.from({ length: p.shown }, (_, i) => el('img', { src: `/s/${T}/page/${i + 1}.png`, alt: `Page ${i + 1}`, loading: i < 2 ? 'eager' : 'lazy', class: 'sfpage' })),
				p.total > p.shown ? el('div', { class: 'sub sfmore' }, `The first ${p.shown} of ${p.total} pages. Download it for the rest.`) : null);
		}
		case 'model': {
			const box = el('div', { class: 'sf3d' });
			setTimeout(async () => { try { const { modelView } = await import('/s/_/js/model-view.js'); modelView(box, { name: it.name, size: it.size }, RAW); } catch (e) { box.replaceChildren(msg('Could not show the 3D model', String(e.message || e))); } }, 0);
			return box;
		}
		default: return msg('No preview for this kind of file', 'Download it to open it.');
	}
}
async function csvTable(t, it) {
	const P = await import('/s/_/js/csv-parse.js');
	const sep = P.detectSep(t, it.ext || ''), tb = P.parseCsv(t, { sep, maxRows: CSV_ROWS + 1 });
	if (!tb.rows) return msg('This table is empty');
	const cols = Math.min(tb.cols, 200), num = P.numericCols(tb, Math.min(1, tb.rows - 1), Math.min(tb.rows, 500), cols), hasHead = P.guessHeader(tb, num); // the first row may be the names: judged from the rest, as build's own table does
	const first = hasHead ? 1 : 0, last = Math.min(tb.rows, CSV_ROWS + first);
	const q = el('input', { class: 'field sfq', type: 'search', placeholder: 'Filter rows', 'aria-label': 'Filter rows' });
	const thead = el('thead', null, el('tr', null, el('th', { class: 'rn' }, '#'), Array.from({ length: cols }, (_, c) => el('th', { class: num[c] ? 'num' : null }, hasHead ? P.cellAt(tb, 0, c) : P.colName ? P.colName(c) : String(c + 1)))));
	const rows = []; for (let r = first; r < last; r++) rows.push(el('tr', null, el('td', { class: 'rn' }, String(r - first + 1)), P.rowCells(tb, r, cols).map((v, c) => el('td', { class: num[c] ? 'num' : null }, v))));
	const tbody = el('tbody', null, rows);
	const info = el('div', { class: 'sub sfinfo' }, `${(last - first).toLocaleString()} rows · ${tb.cols} columns${tb.rows > last || tb.cut ? ' (the first ' + CSV_ROWS.toLocaleString() + ' rows; download for all)' : ''}`);
	q.addEventListener('input', () => { const w = q.value.trim().toLowerCase(); for (const tr of rows) tr.hidden = Boolean(w) && !tr.textContent.toLowerCase().includes(w); });
	return el('div', { class: 'sfcsv' }, el('div', { class: 'sfbar' }, q, info), el('div', { class: 'sftable' }, el('table', null, thead, tbody)));
}
async function show(it) {
	const log = $('log'); if (!log || !it) return;
	const box = el('div', { class: 'sfile' }, head(it), el('div', { class: 'sfbody' }, msg('Loading…')));
	log.replaceChildren(box);
	try { box.lastChild.replaceChildren(await body(it)); } catch (e) { box.lastChild.replaceChildren(msg('Could not show it', String(e.message || e))); }
}
window.shareFile = show;
if (window.shareFileLast) show(window.shareFileLast);
