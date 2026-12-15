/* CSV and TSV parsing for the file viewer's table (Ben, 2026-12-10, task board: "should add csv table render in preview as well").
   Pure functions, no DOM: the table's worker (js/csv-worker.js) parses whole files with them, the inline preview (js/csv-view.js)
   only the first rows, and test/csv-parse.test.mjs table-tests them. Nothing runs at load.
   - parseCsv(text, {sep, maxRows, partial}) reads RFC 4180 and what real files do beside it: quoted fields with commas, quotes ("")
     and line breaks inside, CRLF, CR or LF line ends, a byte-order mark, rows of different lengths (the table is as wide as the
     widest row), blank lines (skipped), a stray quote in an unquoted field (kept as text), text after a closing quote (kept).
     It keeps no strings: each cell is its start and end in `text` (Uint32Arrays, the top bit of the end marks a quoted cell), so
     a 50 MB file costs the text plus 8 bytes a cell; cell(t, k) gives a cell's value on demand.
     maxRows stops early (the first rows of a big file, fast); partial: the text is a file's first bytes, so its last row may be cut
     and is dropped unless it ended with a line break.
   - detectSep(text, ext) picks the delimiter from the first rows: comma, tab, semicolon or pipe, whichever splits them into the most
     consistent number of fields (more than one); none does: tab for .tsv, else comma.
   - NUM / numVal / numericCols: which columns read as numbers (sorted as numbers, aligned right).
   - rainbowHtml(t): the Source view coloured by column (escaped HTML; js/csv-view.js rainbow). */
export const SEPS = [',', '\t', ';', '|'];
export const isCsvPath = (p) => /\.(csv|tsv)$/i.test(String(p || '').replace(/:\d+(-\d+)?$/, ''));
const QUOTE = 0x80000000, MASK = 0x7fffffff;

function grow(a, n) { const b = new Uint32Array(Math.max(n, a.length * 2)); b.set(a); return b; }

export function parseCsv(text, { sep = ',', maxRows = Infinity, partial = false } = {}) {
	const S = sep.charCodeAt(0), n = text.length;
	let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	let cs = new Uint32Array(1024), ce = new Uint32Array(1024), rs = new Uint32Array(256);
	let nc = 0, nr = 0, maxCols = 0, minCols = Infinity, rowStart = 0, rowAt = i, cut = false; // rowAt: where the row being read starts in text
	const push = (s, e, q) => { if (nc >= cs.length) { cs = grow(cs, nc + 1); ce = grow(ce, nc + 1); } cs[nc] = s; ce[nc] = q ? (e | QUOTE) >>> 0 : e; nc++; };
	const blank = (a, b) => { for (let j = a; j < b; j++) { const c = text.charCodeAt(j); if (c !== 32 && c !== 9) return false; } return true; }; // no string made
	const row = () => { // a row ends: keep it unless it is one empty or blank unquoted cell (a blank line)
		const k = nc - rowStart;
		if (k === 1 && !(ce[rowStart] & QUOTE) && blank(cs[rowStart], ce[rowStart])) { nc = rowStart; return; } // (spaces or tabs only count as blank too)
		if (nr + 1 >= rs.length) rs = grow(rs, nr + 2);
		rs[nr++] = rowStart; if (k > maxCols) maxCols = k; if (k < minCols) minCols = k;
		rowStart = nc;
	};
	if (i >= n) return { text, sep, cs, ce, rs, rows: 0, cols: 0, ragged: false, end: n, cut: false };
	for (;;) {
		const s = i;
		let q = false;
		if (text.charCodeAt(i) === 34) { // a quoted field: to its closing quote ("" is a quote inside)
			q = true; i++;
			for (;;) { const j = text.indexOf('"', i); if (j < 0) { i = n; break; } if (text.charCodeAt(j + 1) === 34) { i = j + 2; continue; } i = j + 1; break; }
		}
		while (i < n) { const c = text.charCodeAt(i); if (c === S || c === 10 || c === 13) break; i++; } // (text after a closing quote stays in the field)
		if (partial && i >= n) { cut = true; break; } // the chunk ends inside this row: it may be cut
		push(s, i, q);
		if (i >= n) { row(); break; }
		const c = text.charCodeAt(i);
		if (c === S) { i++; if (i >= n) { if (partial) { cut = true; break; } push(i, i, false); row(); break; } continue; }
		i += c === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1; row(); rowAt = i;
		if (nr >= maxRows) { cut = i < n; break; }
		if (i >= n) break;
	}
	if (cut && rowStart < nc) nc = rowStart; // the cells of an unfinished row
	const end = cut ? rowAt : n; // what was read: up to the first row not kept
	rs[nr] = nc;
	return { text, sep, cs, ce, rs, rows: nr, cols: maxCols, ragged: nr > 0 && minCols !== maxCols, end, cut };
}

// one cell's value (k: the cell's index in cs/ce)
export function cell(t, k) {
	const s = t.cs[k], e = t.ce[k] & MASK;
	if (!(t.ce[k] & QUOTE)) return t.text.slice(s, e);
	const x = t.text; let out = '', i = s + 1;
	for (;;) {
		const j = x.indexOf('"', i);
		if (j < 0 || j >= e) { out += x.slice(i, e); break; }
		out += x.slice(i, j);
		if (j + 1 < e && x.charCodeAt(j + 1) === 34) { out += '"'; i = j + 2; } else { out += x.slice(j + 1, e); break; }
	}
	return out;
}
export const rowLen = (t, r) => t.rs[r + 1] - t.rs[r];
export function rowCells(t, r, cols = rowLen(t, r)) { const a = new Array(cols), k0 = t.rs[r], k1 = t.rs[r + 1]; for (let c = 0; c < cols; c++) a[c] = k0 + c < k1 ? cell(t, k0 + c) : ''; return a; }
export const cellAt = (t, r, c) => (t.rs[r] + c < t.rs[r + 1] ? cell(t, t.rs[r] + c) : '');
// where a row's text starts and ends in t.text (for the quick filter)
export const rowSpan = (t, r) => [t.cs[t.rs[r]], t.ce[t.rs[r + 1] - 1] & MASK];

export function detectSep(text, ext = '') {
	const sample = text.slice(0, 64 * 1024), whole = sample.length === text.length;
	let best = null;
	for (const sep of SEPS) {
		const t = parseCsv(sample, { sep, maxRows: 40, partial: !whole });
		if (!t.rows) continue;
		const counts = new Map(); for (let r = 0; r < t.rows; r++) { const k = rowLen(t, r); counts.set(k, (counts.get(k) || 0) + 1); }
		let mode = 0, hits = 0; for (const [k, v] of counts) if (v > hits || (v === hits && k > mode)) { mode = k; hits = v; }
		if (mode < 2) continue;
		const score = hits / t.rows;
		if (!best || score > best.score + 0.001 || (Math.abs(score - best.score) <= 0.001 && mode > best.mode)) best = { sep, score, mode };
	}
	return best ? best.sep : String(ext).toLowerCase() === 'tsv' ? '\t' : ',';
}

// 1,234 / -5% / $3.50 / 2.5e3 / .5 / (with a semicolon file's decimal comma) 3,5
export const NUM = /^[-+]?[$€£¥]?\s*[-+]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?\s*%?$/i; // a digit before any exponent (not "e5")
const DEC_COMMA = /^[-+]?\d+,\d+$/;
export function isNum(v, sep) { v = v.trim(); return v !== '' && /\d/.test(v) && (NUM.test(v) || (sep === ';' && DEC_COMMA.test(v))); }
export function numVal(v, sep) {
	v = v.trim(); if (!isNum(v, sep)) return NaN;
	if (sep === ';' && DEC_COMMA.test(v)) v = v.replace(',', '.');
	return parseFloat(v.replace(/[$€£¥,%\s]/g, ''));
}
// columns whose filled cells (rows from..to) are 90% or more numbers, with at least one; a Uint8Array of 0/1
export function numericCols(t, from, to, cols = t.cols) {
	const num = new Uint32Array(cols), filled = new Uint32Array(cols);
	for (let r = from; r < to; r++) for (let c = 0, k = t.rs[r]; k < t.rs[r + 1] && c < cols; c++, k++) { const v = cell(t, k); if (v.trim()) { filled[c]++; if (isNum(v, t.sep)) num[c]++; } }
	return Uint8Array.from({ length: cols }, (_, c) => (num[c] > 0 && num[c] >= filled[c] * 0.9 ? 1 : 0));
}
// a header row unless the first row looks like data: a number in a column of numbers
export function guessHeader(t, numeric) {
	if (t.rows < 2) return true;
	for (let c = 0; c < t.cols; c++) if (numeric[c] && isNum(cellAt(t, 0, c), t.sep)) return false;
	return true;
}
// rough widths in characters, for the first layout: the first `head` rows and `spread` more spaced through the rest (a column of
// ids that grow from 1 to 611890 is measured at its widest too)
export function charWidths(t, head = 300, spread = 300, cols = t.cols) {
	const w = new Uint16Array(cols), at = (r) => { for (let c = 0, k = t.rs[r]; k < t.rs[r + 1] && c < cols; c++, k++) { const l = Math.min(200, (t.ce[k] & MASK) - t.cs[k]); if (l > w[c]) w[c] = l; } };
	const n = Math.min(t.rows, head); for (let r = 0; r < n; r++) at(r);
	if (t.rows > n) { const step = Math.max(1, (t.rows - n) / spread); for (let x = n; x < t.rows; x += step) at(Math.floor(x)); at(t.rows - 1); }
	return w;
}
export const colName = (c) => { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
// cells as tab-separated text for the clipboard (a cell with a tab, line break or quote is quoted, as spreadsheets expect)
export const tsvCell = (v) => (/[\t\n\r"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
export const toTsv = (rows) => rows.map((r) => r.map(tsvCell).join('\t')).join('\n');

// Source view in colour, one per column (Rainbow CSV's idea): the six validated text tints (--csv-1..6 in tokens.css) in turn
export const RAINBOW_MAX = 1 << 20; // larger Source views stay plain (one span a cell)
const esc = (t) => t.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
export function rainbowHtml(t) { // t: a whole parse (js/csv-parse.js parseCsv) of the text shown
	const x = t.text; let out = '', pos = 0;
	for (let r = 0; r < t.rows; r++) for (let k = t.rs[r]; k < t.rs[r + 1]; k++) {
		const s = t.cs[k], e = t.ce[k] & MASK;
		if (s > pos) out += esc(x.slice(pos, s));
		out += `<span class="rb${(k - t.rs[r]) % 6}">${esc(x.slice(s, e))}</span>`; pos = e;
	}
	return out + esc(x.slice(pos));
}
