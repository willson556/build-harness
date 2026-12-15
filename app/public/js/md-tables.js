// Wide tables (Ben, 2026-12-03: "do a similar thing for width of just tables in viewer as well as in transcript", then on the card
// "All tables, remembered"). A table in rendered Markdown sits in the text column (760 px in the chat, the reading column in the file
// viewer). When it is squeezed by that column (it takes the column's whole width, so it wraps or scrolls) and there is room beside
// the column, a small Wider button (an icon: arrows out to two edges; arrows in for Narrower) sits above it; pressing it lets every such table spread to the whole width of the chat pane or
// the viewer pane (`html.wide-tables`), until "Narrower" is pressed. One setting for this browser (localStorage `wide-tables`).
// - Where a table may spread: the chat (`.log`, centred) or the viewer's Markdown (`.vmd`: from the text's left edge, or centred in a
//   tab of its own; never over an open outline column). Not in inline previews, sheets or anything else: no button there.
// - How: one ResizeObserver on the tables' boxes (and one on each pane they live in) measures after layout, never during a render:
//   the room left and right of the text column becomes --tbl-l / --tbl-r on the box, and `.over` marks a squeezed table. A box
//   that leaves the page is let go. A column that moves without resizing (the outline, Full width) sends `mdlayout`.
// Nothing runs at load: md() (js/markdown.js) calls wrapTable() for each table; the first call reads the setting.
import { h } from '/js/core.js';
import { setIcon } from '/js/icons.js';
import { tableTools } from '/js/table-tools.js';

const KEY = 'wide-tables', ROOM = 40; // ROOM: px beside the column that make a button worth showing
let ro = null, paneRo = null;
const panes = new WeakSet(), proses = new WeakSet();
const on = () => document.documentElement.classList.contains('wide-tables');
function init() {
	try { if (localStorage.getItem(KEY) === '1') document.documentElement.classList.add('wide-tables'); } catch {}
	ro = new ResizeObserver((es) => measure(es.flatMap((e) => (e.target.classList.contains('tblbox') ? [e.target] : e.target.isConnected ? [...e.target.querySelectorAll('.tblbox')] : (ro.unobserve(e.target), []))))); // a box, or a text column holding boxes
	paneRo = new ResizeObserver((es) => measure(es.flatMap((e) => [...e.target.querySelectorAll('.tblbox')])));
	// the text column moved without resizing (the outline opened or closed, Full width): js/outline.js and js/md-zoom.js say so
	document.addEventListener('mdlayout', (e) => requestAnimationFrame(() => measure([...e.target.querySelectorAll('.tblbox')])));
}
const paneOf = (box) => (box.closest('.inl, .inldoc, .sheet, .otoc') ? null : box.closest('.vmd') || box.closest('.log'));
// reads first, then writes, so one pass forces no layout per table; a pane is read once a pass; unchanged boxes are not written
const inner = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el), x = r.left + el.clientLeft + parseFloat(cs.paddingLeft); return [x, r.left + el.clientLeft + el.clientWidth - parseFloat(cs.paddingRight)]; }; // content box (a reply's text keeps room for its speak button)
function measure(boxes) {
	const out = [], paneBox = new Map(), proseBox = new Map();
	for (const box of new Set(boxes)) {
		if (!box.isConnected) { ro.unobserve(box); continue; } // gone (or never shown): let go
		const pane = paneOf(box), prose = box.parentElement?.closest('.prose'), table = box.querySelector('table');
		if (!pane || !prose || !table) { out.push([box, 0, 0, false]); continue; }
		if (!panes.has(pane)) { panes.add(pane); paneRo.observe(pane); }
		if (!proses.has(prose)) { proses.add(prose); ro.observe(prose); } // the column moves without the pane resizing (the outline opens, Full width)
		if (!paneBox.has(pane)) paneBox.set(pane, inner(pane));
		if (!proseBox.has(prose)) proseBox.set(prose, inner(prose));
		const [left, right] = paneBox.get(pane), [pl, pr] = proseBox.get(prose);
		const l = pane.classList.contains('outlined') ? 0 : Math.max(0, Math.floor(pl - left)), rr = Math.max(0, Math.floor(right - pr));
		out.push([box, l, rr, l + rr >= ROOM && table.getBoundingClientRect().width >= pr - pl - 1]); // squeezed: as wide as the column (or wider)
	}
	for (const [box, l, r, over] of out) {
		const key = `${l} ${r} ${over}`; if (box._tbl === key) continue; box._tbl = key;
		box.style.setProperty('--tbl-l', l + 'px'); box.style.setProperty('--tbl-r', r + 'px');
		box.classList.toggle('over', over);
	}
}
function paint(b) {
	const w = on();
	setIcon(b, w ? 'narrow' : 'widen', 18); // an icon only (Ben, 2026-12-03); the words are its tooltip and label
	b.title = w ? 'Narrower: back to the text column (all tables)' : 'Wider: let wide tables use the whole width (all tables, kept for this browser)';
	b.setAttribute('aria-label', w ? 'Narrower tables' : 'Wider tables');
	b.setAttribute('aria-pressed', String(w));
}
function toggle() {
	const w = !on();
	document.documentElement.classList.toggle('wide-tables', w);
	try { if (w) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch {}
	for (const b of document.querySelectorAll('.tblwide')) paint(b);
}

// a streamed drawing kept as it is (closeLive in js/transcript.js): its tables get the tools they skipped
export function armTables(root) { for (const box of root.querySelectorAll('.tblbox')) if (box._arm) { const arm = box._arm; box._arm = null; arm(); } }

// table (still in md()'s box) -> its box: the Wider button above, the scrolling wrap around the table
export function wrapTable(table, { live = false } = {}) {
	if (!ro) init();
	const wrap = h('div', { class: 'tablewrap' });
	const btn = h('button', { class: 'tblwide', type: 'button' });
	paint(btn); btn.addEventListener('click', toggle);
	const tools = h('div', { class: 'tbltools' }, btn), box = h('div', { class: 'tblbox' }, tools, wrap);
	table.replaceWith(box); wrap.append(table);
	if (!live) tableTools(box, table, tools); // sort, column widths, hide/show columns, reset (js/table-tools.js); not on a reply still streaming, redrawn every moment
	else box._arm = () => tableTools(box, table, tools); // armTables() gives them if that drawing is kept
	ro.observe(box);
	return box;
}
