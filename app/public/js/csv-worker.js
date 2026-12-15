/* The CSV table's worker (js/csv-view.js starts one per table shown): the parse, sort, filter and copy of a whole file happen here,
   off the page's thread, and the table holds only the rows on screen. One table per worker; messages {id, op, ...} get {id, ...} back.
   - load {text} or {url, size}: parse (a url is fetched here, with progress messages {op: 'progress', loaded, total}); answers the
     table's shape: rows, cols, sep, ragged, numeric columns, a header guess, rough widths. partial: the text is a file's first bytes.
   - view {header, sort: {c, dir} | null, q, hidden}: the rows to show, in order (header: the first row is the header, not data; q: the
     quick filter, any shown cell containing it, case-insensitive: hidden columns are not searched); answers {count, total}.
   - rows {from, to}: those rows of the view: [[row number in the file's data, ...cells]].
   - copy {r0, r1, cols}: those rows of the view, those columns, as tab-separated text.
   - stats {cols}: per column, over the rows of the view (the filter applies): filled and empty counts, distinct values (counted up
     to DISTINCT_MAX), and for a column of numbers min, max, mean and a BINS-bin histogram, else its TOP most common values. Asked
     only while the summaries are on or a chart is open (both off by default: they read every cell of the column); kept per view.
   Sorting: numbers as numbers in a column of numbers (js/csv-parse.js numericCols), else text in the reader's language with
   numbers inside compared as numbers; empty cells last either way; equal ones keep the file's order. */
import { parseCsv, detectSep, rowCells, cell, cellAt, numericCols, guessHeader, charWidths, rowSpan, numVal, toTsv } from '/js/csv-parse.js';

let T = null, numeric = null, header = true, order = null, keys = new Map(), low = null, statsKept = new Map();
const BINS = 24, TOP = 8, DISTINCT_MAX = 100_000;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

async function fetchText(url, size, id) {
	const res = await fetch(url, { credentials: 'same-origin' });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const total = Number(res.headers.get('content-length')) || size || 0;
	if (!res.body?.getReader) return res.text();
	const rd = res.body.getReader(), parts = []; let loaded = 0, last = 0;
	for (;;) {
		const { done, value } = await rd.read(); if (done) break;
		parts.push(value); loaded += value.length;
		if (loaded - last > 1 << 20) { last = loaded; postMessage({ id, op: 'progress', loaded, total }); }
	}
	postMessage({ id, op: 'progress', loaded, total, decoding: true });
	return new Blob(parts).text();
}

function load({ text, url, size, sep, ext, partial }, id) {
	return (url ? fetchText(url, size, id) : Promise.resolve(text)).then((tx) => {
		const s = sep || detectSep(tx, ext);
		T = parseCsv(tx, { sep: s, partial }); keys = new Map(); low = null; order = null; starts = null; // (a filter typed while a whole file was loading built starts from the first rows' table)
		const sample = Math.min(T.rows, 2000);
		numeric = numericCols(T, Math.min(1, T.rows - 1), sample);
		header = guessHeader(T, numeric);
		return { rows: T.rows, cols: T.cols, sep: s, ragged: T.ragged, numeric: [...numeric], header, names: T.rows ? rowCells(T, 0, T.cols) : [], widths: [...charWidths(T)], bytes: tx.length, end: T.end, cut: T.cut };
	});
}

// the column's sort keys for the data rows (numbers, or strings), computed once a column
function keysOf(c) {
	if (keys.has(c)) return keys.get(c);
	let k;
	if (numeric[c]) { k = new Float64Array(T.rows); for (let r = 0; r < T.rows; r++) k[r] = numVal(cellAt(T, r, c), T.sep); }
	else { k = new Array(T.rows); for (let r = 0; r < T.rows; r++) k[r] = cellAt(T, r, c).trim(); }
	keys.set(c, k); return k;
}
const rowStarts = () => { const a = new Uint32Array(T.rows); for (let r = 0; r < T.rows; r++) a[r] = rowSpan(T, r)[0]; return a; };
let starts = null;
function rowOf(pos) { let lo = 0, hi = T.rows - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= pos) lo = m; else hi = m - 1; } return lo; }
// the rows with a shown cell containing q (lowercase). Fast: find q in a lowercase copy of the text and take the row each place is in,
// then check that row's shown cells (a match across a separator, a doubled quote, or in a hidden column is no match). No usable copy
// (lowercasing changed the length, or a text over LOW_MAX): every row's shown cells.
const LOW_MAX = 100 * 1024 * 1024;
function filterRows(q, first, hidden) {
	const hit = new Uint8Array(T.rows), shown = (r) => { const k0 = T.rs[r], k1 = T.rs[r + 1]; for (let k = k0; k < k1; k++) if (!hidden.has(k - k0) && cell(T, k).toLowerCase().includes(q)) return true; return false; };
	if (low == null) { const l = T.text.length <= LOW_MAX ? T.text.toLowerCase() : ''; low = l.length === T.text.length ? l : ''; }
	if (low && !q.includes('"')) {
		starts ||= rowStarts();
		for (let p = low.indexOf(q); p >= 0;) { const r = rowOf(p); if (!hit[r] && shown(r)) hit[r] = 1; const e = rowSpan(T, r)[1]; p = low.indexOf(q, Math.max(p + 1, e)); }
	} else for (let r = 0; r < T.rows; r++) if (shown(r)) hit[r] = 1;
	const out = []; for (let r = first; r < T.rows; r++) if (hit[r]) out.push(r);
	return Uint32Array.from(out);
}
function view({ header: hd, sort, q, hidden = [] }) {
	header = hd; const first = header ? 1 : 0;
	q = String(q || '').trim().toLowerCase();
	let o = q ? filterRows(q, first, new Set(hidden)) : Uint32Array.from({ length: Math.max(0, T.rows - first) }, (_, i) => i + first);
	if (sort && sort.c < T.cols) {
		const k = keysOf(sort.c), d = sort.dir === 'desc' ? -1 : 1, num = numeric[sort.c];
		const empty = num ? (r) => Number.isNaN(k[r]) : (r) => k[r] === '';
		const a = Array.from(o);
		a.sort((x, y) => { const ex = empty(x), ey = empty(y); if (ex || ey) return ex === ey ? x - y : ex ? 1 : -1; const c = num ? k[x] - k[y] : collator.compare(k[x], k[y]); return c ? c * d : x - y; });
		o = Uint32Array.from(a);
	}
	order = o; statsKept = new Map(); return { count: o.length, total: Math.max(0, T.rows - first) };
}
function rows({ from, to }) {
	const out = []; to = Math.min(to, order.length);
	for (let i = from; i < to; i++) { const r = order[i]; out.push([r + (header ? 0 : 1), ...rowCells(T, r, T.cols)]); }
	return { rows: out };
}
function copy({ r0, r1, cols }) { // cols: the file's columns, in the order shown (hidden ones left out)
	const out = [];
	for (let i = r0; i <= Math.min(r1, order.length - 1); i++) { const r = order[i]; out.push(cols.map((c) => cellAt(T, r, c))); }
	return { text: toTsv(out) };
}

function colStats(c) {
	if (statsKept.has(c)) return statsKept.get(c);
	const num = Boolean(numeric[c]), seen = new Map(); let filled = 0, min = Infinity, max = -Infinity, sum = 0, nums = 0, over = false;
	const vals = num ? new Float64Array(order.length) : null;
	for (let i = 0; i < order.length; i++) {
		const v = cellAt(T, order[i], c), t = v.trim(); if (!t) { if (vals) vals[i] = NaN; continue; }
		filled++;
		if (!over) { seen.set(t, (seen.get(t) || 0) + 1); if (seen.size > DISTINCT_MAX) over = true; }
		if (num) { const x = numVal(t, T.sep); vals[i] = x; if (!Number.isNaN(x)) { nums++; sum += x; if (x < min) min = x; if (x > max) max = x; } }
	}
	const out = { c, rows: order.length, filled, empty: order.length - filled, distinct: seen.size, distinctOver: over, num };
	if (num && nums) {
		const bins = new Uint32Array(min === max ? 1 : BINS), w = (max - min) / bins.length || 1;
		for (let i = 0; i < vals.length; i++) { const x = vals[i]; if (!Number.isNaN(x)) bins[Math.min(bins.length - 1, Math.floor((x - min) / w))]++; }
		Object.assign(out, { min, max, mean: sum / nums, nums, bins: [...bins] });
	} else out.top = [...seen].sort((a, b) => b[1] - a[1]).slice(0, TOP);
	statsKept.set(c, out); return out;
}

self.onmessage = async (e) => {
	const m = e.data || {}, id = m.id;
	try {
		if (m.op === 'load') { starts = null; postMessage({ id, ...(await load(m, id)) }); }
		else if (!T) postMessage({ id, error: 'not loaded' });
		else if (m.op === 'view') postMessage({ id, ...view(m) });
		else if (m.op === 'rows') postMessage({ id, ...rows(m) });
		else if (m.op === 'copy') postMessage({ id, ...copy(m) });
		else if (m.op === 'stats') postMessage({ id, stats: m.cols.filter((c) => c < T.cols).map(colStats) });
	} catch (err) { postMessage({ id, error: String(err?.message || err) }); }
};
