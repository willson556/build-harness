// Table tools for rendered Markdown, in the chat and the file viewer (Ben, 2026-12-04: "for tables, can we add sort by headers as well
// as column width adjust. hide/show columns as well. and a reset view button"). md-tables.js gives every table a box with a tools row;
// this adds, per table:
// - sort: click (tap, Enter or Space on) a header: ascending, descending, then the original order (aria-sort, a small arrow). Cells
//   that read as numbers (1,234 / -5% / $3.50 / 2.5e3) sort as numbers when every filled cell of the column does, else all as text
//   (numbers inside compared as numbers);
//   empty cells go last.
// - column widths: drag a header's right edge (mouse or finger). The first drag fixes every column at its drawn width (table-layout
//   fixed, widths on the header cells), so only the dragged column changes; 40 px at least. The table may then scroll sideways.
// - hide / show columns: the columns button (tables of 3 columns or more) opens a list of the headers with a box each; the last
//   shown column cannot be hidden. Cells get `hidden`.
// - text size (Ben, 2026-12-05: "markdown tables should respond to pinch-to-zoom for text size, just for the table, same as the
//   Markdown preview zoom"): a pinch on the table (two fingers; Safari's trackpad pinch; ⌃+wheel), or ⌘/⌃ + − 0 with the pointer
//   over the table or the focus in it (its header, by Tab; a click in a table leaves the message box its cursor), sizes that table's text only (`--tz` on the table, app.css), 50% to 300%: keys and a
//   wheel's notch 5% a step, a pinch continuous. Its gestures stop at the table, so the viewer's whole-preview zoom (js/md-zoom.js)
//   and the page's own pinch do not also act. A % button in the tools row while it is not 100% puts it back.
// - reset: a button that shows once anything above changed; it puts back the order, the widths, every column and the text size.
// No tools on a reply still streaming (md()'s live drawing, redrawn every moment): they come with the finished reply. Headers are one Tab
// stop a table (← → between them); a link in a header is followed, not a sort.
// The view is remembered per table (Ben, same day: "remember views per table"): sort, widths and hidden columns are kept in this
// browser (localStorage `table-views`, the newest 300 tables) under a key made from the table itself (its headers, row count and
// first-column cells), so the same table in a reply, a reload or the viewer comes back the same way (read once a page); a changed header, an added row or
// a renamed first cell makes it a new table. Reset forgets it. Listeners are on the table's
// own box (one delegated click, keydown and pointerdown), nothing is global except while the columns list is open. Nothing runs at
// load: md-tables.js calls tableTools() for each table it wraps.
import { h } from '/js/core.js';
import { setIcon } from '/js/icons.js';

const MINW = 40, ZMIN = 0.5, ZMAX = 3, ZSTEP = 0.05;
const NUM = /^[-+]?[$€£¥]?\s*[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?(e[-+]?\d+)?\s*%?$/i;
const num = (s) => (NUM.test(s) ? Number(s.replace(/[,$€£¥%\s]/g, '')) : NaN);
const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const text = (c) => (c?.textContent || '').trim();
const VIEWS = 'table-views', CAP = 300;
const fnv = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193); } return (x >>> 0).toString(36); };
let cache = null, heard = false; // the kept views, read once a page (and again when another tab changes them)
const views = () => {
	if (cache) return cache;
	try { const m = JSON.parse(localStorage.getItem(VIEWS) || '{}'); cache = m && typeof m === 'object' ? m : {}; } catch { cache = {}; }
	if (!heard) { heard = true; addEventListener('storage', (e) => { if (e.key === VIEWS || e.key === null) cache = null; }); } // one listener a page: another tab's write makes the next read fresh
	return cache;
};
function keep(key, v) {
	const m = views(); delete m[key]; if (v) m[key] = v; // re-added last: the newest tables are kept (m is the cache, kept current)
	const ks = Object.keys(m); for (const k of ks.slice(0, Math.max(0, ks.length - CAP))) delete m[k];
	try { localStorage.setItem(VIEWS, JSON.stringify(m)); } catch {}
}

// ⌘/⌃ + − 0 go to the table under the pointer, or the one holding the focus; elsewhere the page (or the viewer's preview zoom) has them.
// Capture phase; js/md-zoom.js leaves them alone when a table is the target. Added by the first table's tools.
let keysOn = false;
// the focus in the table itself (a header), not on its buttons; else the table under the pointer (a real pointer only: a touch screen's
// :hover sticks to the last tapped table)
export const tableUnder = () => { const f = document.activeElement?.closest?.('table')?.closest('.tblbox'); if (f?._zStep) return f; if (!matchMedia('(hover: hover)').matches) return null; const hv = [...document.querySelectorAll('.tblbox:hover')].pop(); return hv?._zStep && hv.querySelector('table:hover') ? hv : null; };
function onKey(e) {
	if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
	const k = e.key, c = e.code, d = k === '+' || k === '=' || c === 'NumpadAdd' ? 1 : k === '-' || k === '_' || c === 'NumpadSubtract' ? -1 : k === '0' || c === 'Numpad0' ? 0 : null;
	if (d == null) return;
	const box = tableUnder(); if (!box) return;
	e.preventDefault(); e.stopPropagation(); box._zStep(d);
}

export function tableTools(box, table, tools) {
	const head = table.tHead?.rows[0], body = table.tBodies[0];
	if (!head || !body || head.cells.length < 1) return;
	const ths = [...head.cells], n = ths.length;
	const rows = [...body.rows];
	rows.forEach((r, i) => { r._i = i; });
	let sortCol = -1, sortDir = 0, fixed = false;
	const hiddenCols = new Set();
	// the tools: columns list (3 columns or more) and reset; the Wider button is md-tables.js's
	const colsBtn = h('button', { class: 'tblcols', type: 'button', title: 'Show or hide columns', 'aria-label': 'Columns', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
	const resetBtn = h('button', { class: 'tblreset', type: 'button', title: 'Reset view: the order, column widths and columns as written', 'aria-label': 'Reset table view' });
	const zBtn = h('button', { class: 'tblz', type: 'button', title: 'Text size of this table: back to 100% (⌘0)', hidden: true });
	setIcon(colsBtn, 'columns', 16); setIcon(resetBtn, 'reset', 16);
	tools.prepend(zBtn, resetBtn, colsBtn);
	if (!keysOn) { keysOn = true; addEventListener('keydown', onKey, true); } // the first table's tools, not at load
	if (n >= 3) box.classList.add('cols');
	ths.forEach((th, i) => { th.tabIndex = i ? -1 : 0; th.append(h('span', { class: 'tblrz', 'aria-hidden': 'true' })); }); // one Tab stop a table; ← → move between headers
	const key = 't' + fnv(ths.map(text).join('\u0001') + '\u0002' + rows.length + '\u0002' + rows.map((r) => text(r.cells[0])).join('\u0001'));
	let restoring = false, z = 1;
	const changed = () => {
		const on = sortDir !== 0 || fixed || hiddenCols.size > 0 || z !== 1;
		box.classList.toggle('changed', on);
		if (!restoring) keep(key, on ? { s: sortDir ? [sortCol, sortDir] : null, w: fixed ? ths.map((th) => parseFloat(th.style.width) || 0) : null, h: [...hiddenCols], z: z !== 1 ? z : undefined } : null);
	};

	// text size: --tz on the table; a pinch saves once it settles
	let zSave = 0;
	const setZ = (nz, save = true) => {
		nz = Math.min(ZMAX, Math.max(ZMIN, Math.round(nz * 1000) / 1000)); if (Math.abs(Math.round(nz * 100) - 100) < 1) nz = 1;
		if (nz === z) return;
		z = nz;
		if (z === 1) table.style.removeProperty('--tz'); else table.style.setProperty('--tz', String(z));
		zBtn.hidden = z === 1; zBtn.textContent = Math.round(z * 100) + '%';
		box.classList.toggle('changed', sortDir !== 0 || fixed || hiddenCols.size > 0 || z !== 1); // Reset shows at once; the save waits for a pinch to settle
		if (save) { clearTimeout(zSave); zSave = setTimeout(changed, 200); }
	};
	const zStep = (d) => setZ(d ? Math.round((z + d * ZSTEP) * 100) / 100 : 1);
	zBtn.addEventListener('click', (e) => { e.stopPropagation(); setZ(1); });
	box.addEventListener('wheel', (e) => {
		if (!e.ctrlKey || !table.contains(e.target)) return;
		e.preventDefault(); e.stopPropagation();
		if (e.deltaMode || Math.abs(e.deltaY) >= 50) zStep(-Math.sign(e.deltaY)); else setZ(z * Math.exp(-e.deltaY * 0.01)); // a notch: 5%; a trackpad pinch: continuous
	}, { passive: false });
	let pinch = null, g = null, raf = 0;
	const dist = (tt) => Math.hypot(tt[0].clientX - tt[1].clientX, tt[0].clientY - tt[1].clientY) || 1;
	box.addEventListener('touchstart', (e) => { if (e.touches.length === 2 && table.contains(e.target)) { pinch = { d: dist(e.touches), z }; e.stopPropagation(); } }, { passive: true });
	box.addEventListener('touchmove', (e) => {
		if (!pinch || e.touches.length < 2) return;
		if (e.cancelable) e.preventDefault(); e.stopPropagation(); // not the page's pinch, nor the viewer's whole-preview zoom
		const tt = [...e.touches], p = pinch;
		cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setZ((p.z * dist(tt)) / p.d));
	}, { passive: false });
	const tend = (e) => { if (pinch && e.touches.length < 2) { pinch = null; e.stopPropagation(); } };
	box.addEventListener('touchend', tend); box.addEventListener('touchcancel', tend);
	// Safari's trackpad pinch (macOS); on iOS the same events come with the two touches above
	box.addEventListener('gesturestart', (e) => { if (!table.contains(e.target)) return; e.preventDefault(); e.stopPropagation(); if (!pinch) g = { z }; }, { passive: false });
	box.addEventListener('gesturechange', (e) => { if (!g) return; e.preventDefault(); e.stopPropagation(); if (!pinch) setZ(g.z * e.scale); }, { passive: false });
	box.addEventListener('gestureend', (e) => { if (!g) return; e.preventDefault(); e.stopPropagation(); g = null; }, { passive: false });

	// sort
	const sortBy = (c) => {
		if (c === sortCol) sortDir = sortDir === 1 ? -1 : sortDir === -1 ? 0 : 1; else { sortCol = c; sortDir = 1; }
		applySort();
	};
	const applySort = () => {
		if (!sortDir) sortCol = -1;
		const keyed = sortDir ? rows.map((r) => { const t = text(r.cells[sortCol]); return { r, t, v: num(t) }; }) : [];
		const numeric = keyed.every((k) => !k.t || !Number.isNaN(k.v)); // numbers only when every filled cell is one: one rule for the whole column
		const order = sortDir ? keyed.sort((a, b) => {
			if (!a.t !== !b.t) return a.t ? -1 : 1; // empty last, either way
			const d = numeric ? a.v - b.v : coll.compare(a.t, b.t);
			return (d || a.r._i - b.r._i) * (d ? sortDir : 1);
		}).map((k) => k.r) : rows;
		body.append(...order);
		ths.forEach((th, i) => { if (i === sortCol && sortDir) th.setAttribute('aria-sort', sortDir > 0 ? 'ascending' : 'descending'); else th.removeAttribute('aria-sort'); });
		changed();
	};
	box.addEventListener('click', (e) => {
		const th = e.target.closest?.('th');
		if (th && th.parentElement === head && !e.target.closest('.tblrz, a, [data-fp]')) { sortBy(th.cellIndex); return; } // a link in a header is followed, not a sort
		if (e.target.closest('.tblcols') === colsBtn) { menu ? closeMenu() : openMenu(); return; }
		if (e.target.closest('.tblreset') === resetBtn) reset();
	});
	box.addEventListener('keydown', (e) => {
		const th = e.target.closest?.('th');
		if (!th || th.parentElement !== head || e.target !== th || e.ctrlKey || e.metaKey || e.altKey) return;
		if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sortBy(th.cellIndex); return; }
		const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!step) return;
		let j = th.cellIndex + step; while (j >= 0 && j < n && hiddenCols.has(j)) j += step;
		if (j < 0 || j >= n) return;
		e.preventDefault(); th.tabIndex = -1; ths[j].tabIndex = 0; ths[j].focus();
	});

	// widths: fix every column at its drawn width once, then drag one
	const fixWidths = () => {
		if (fixed) return;
		const ws = ths.map((th) => th.getBoundingClientRect().width / zoomOf());
		ths.forEach((th, i) => { if (!hiddenCols.has(i)) th.style.width = Math.max(MINW, Math.round(ws[i])) + 'px'; });
		table.style.tableLayout = 'fixed'; fixed = true; sumWidth();
	};
	const zoomOf = () => { const t = table.getBoundingClientRect().width; return t && table.offsetWidth ? t / table.offsetWidth : 1; }; // the viewer zooms the wrap (CSS zoom): drawn px over layout px
	const sumWidth = () => { if (fixed) table.style.width = ths.reduce((s, th, i) => s + (hiddenCols.has(i) ? 0 : parseFloat(th.style.width) || 140), 0) + 'px'; };
	box.addEventListener('pointerdown', (e) => {
		const rz = e.target.closest?.('.tblrz'); if (!rz || e.button > 0) return;
		e.preventDefault(); e.stopPropagation();
		fixWidths();
		const th = rz.parentElement, x0 = e.clientX, w0 = parseFloat(th.style.width), z = zoomOf();
		rz.setPointerCapture?.(e.pointerId); box.classList.add('resizing');
		const move = (m) => { th.style.width = Math.max(MINW, Math.round(w0 + (m.clientX - x0) / z)) + 'px'; sumWidth(); };
		const up = () => { rz.removeEventListener('pointermove', move); rz.removeEventListener('pointerup', up); rz.removeEventListener('pointercancel', up); box.classList.remove('resizing'); changed(); };
		rz.addEventListener('pointermove', move); rz.addEventListener('pointerup', up); rz.addEventListener('pointercancel', up);
	});

	// hide / show columns
	const setHidden = (c, hide) => {
		if (hide) hiddenCols.add(c); else hiddenCols.delete(c);
		for (const r of [head, ...rows]) if (r.cells[c]) r.cells[c].hidden = hide;
		if (hide && ths[c].tabIndex === 0) { const k = ths.findIndex((_, i) => !hiddenCols.has(i)); const was = document.activeElement === ths[c]; ths[c].tabIndex = -1; if (k >= 0) { ths[k].tabIndex = 0; if (was) ths[k].focus(); } } // the Tab stop (and the focus) moves to a shown header
		if (!hide && fixed && !ths[c].style.width) ths[c].style.width = '140px';
		sumWidth(); changed();
	};
	let menu = null;
	const outside = (e) => { if (menu && !menu.contains(e.target) && !colsBtn.contains(e.target)) closeMenu(); };
	function openMenu() {
		const boxes = ths.map((th, i) => h('input', { type: 'checkbox', checked: !hiddenCols.has(i), onchange: (e) => { setHidden(i, !e.target.checked); lock(); } }));
		const lock = () => { const shown = n - hiddenCols.size; boxes.forEach((b) => { b.disabled = shown === 1 && b.checked; }); }; // the last shown column stays
		menu = h('div', { class: 'tblmenu', role: 'group', 'aria-label': 'Columns' }, ths.map((th, i) => h('label', null, boxes[i], h('span', null, text(th) || `Column ${i + 1}`))));
		menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); colsBtn.focus(); } });
		lock(); tools.append(menu); colsBtn.setAttribute('aria-expanded', 'true');
		document.addEventListener('pointerdown', outside, true);
	}
	function closeMenu() { menu?.remove(); menu = null; colsBtn.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', outside, true); }

	function reset() {
		closeMenu();
		for (const c of [...hiddenCols]) setHidden(c, false);
		sortCol = -1; sortDir = 0; body.append(...rows); ths.forEach((th) => { th.removeAttribute('aria-sort'); th.style.width = ''; });
		table.style.tableLayout = ''; table.style.width = ''; fixed = false;
		setZ(1, false); clearTimeout(zSave);
		changed(); // nothing left: the kept view is forgotten
	}
	// a kept view comes back as the table is drawn
	const v = views()[key];
	if (v) {
		restoring = true;
		try {
			for (const c of v.h || []) if (c >= 0 && c < n && hiddenCols.size < n - 1) setHidden(c, true);
			if (Array.isArray(v.w) && v.w.length === n) { ths.forEach((th, i) => { if (v.w[i] > 0) th.style.width = Math.max(MINW, Math.round(v.w[i])) + 'px'; }); table.style.tableLayout = 'fixed'; fixed = true; sumWidth(); }
			if (Array.isArray(v.s) && v.s[0] >= 0 && v.s[0] < n && (v.s[1] === 1 || v.s[1] === -1)) { sortCol = v.s[0]; sortDir = v.s[1]; applySort(); }
			if (typeof v.z === 'number' && v.z >= ZMIN && v.z <= ZMAX) setZ(v.z, false);
		} finally { restoring = false; }
		changed();
	}
	box._zStep = zStep; // onKey: ⌘+ ⌘− ⌘0
	box._tableState = () => ({ key, z, sortCol, sortDir, fixed, hidden: [...hiddenCols], widths: ths.map((th) => th.style.width), order: [...body.rows].map((r) => r._i) }); // read by the tests
}
