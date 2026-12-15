/* CSV and TSV files as a table (Ben, 2026-12-10, task board: "should add csv table render in preview as well"), in the file viewer,
   its New tab and the pop-out (csvView), and as a short table in inline previews (csvInline). viewer.js imports this module the
   first time a CSV is shown; nothing runs at load. Every value is text (textContent): nothing in a file is ever read as HTML.
   - Parsing (js/csv-parse.js): quotes, commas and line breaks inside quotes, CRLF, a byte-order mark, ragged rows, the delimiter
     found from the first rows (comma, tab, semicolon, pipe). The first 200 rows are parsed here at once so the table shows fast;
     the whole file is parsed, sorted, filtered and copied in a worker (js/csv-worker.js), and the table asks it for the rows on
     screen only (blocks of BLOCK rows, the newest MAX_BLOCKS kept).
   - Size: up to 2 MB the viewer's answer carries the text. Bigger: the first HEAD_BYTES are fetched at once (a Range request) and
     shown with an estimated row count, then the whole file loads in the worker by itself up to AUTO_MAX (25 MB, 10 MB on a touch
     device), with progress; above that "Load all" is the Try anyway (up to tryMax(), 300 MB; beyond, the raw file and Download).
   - The grid: rows and columns drawn only where they show (a sizer the full height, scaled past MAX_H px so a million rows still
     scroll), a sticky header and sticky row numbers, numbers right-aligned in tabular figures, long cells cut with an ellipsis.
   - Header row: guessed (a number in the first row of a column of numbers means no header), switchable; without one the columns
     are A, B, C. Sort: click, tap, Enter or Space on a header: ascending, descending, the file's order. Column width: drag a
     header's right edge (mouse or finger), double-click it to fit; Alt+← → on a focused header. The quick filter keeps the rows
     with any cell containing the text.
   - Selection: click or tap a cell; drag (mouse) or shift-click, or long-press another cell (touch), selects a block; a row number
     selects the row, the corner everything; arrows move, shift+arrows extend, ⌘/Ctrl+A all, ⌘/Ctrl+C copies (tab-separated, so it
     pastes into a spreadsheet). The bar below shows the selected cell's whole value (More opens it all: double-click, Enter or a
     second tap on the cell do the same) and a Copy button.
   - Place (js/file-places.js, js/viewer-split.js capturePlace/applyPlace): _place() is the top row, the sideways scroll, the sort,
     filter, header choice and widths; _restore() puts them back once the file is parsed (a reopen, a live redraw, a pop-out). */
import { h } from '/js/core.js';
import { icon } from '/js/icons.js';
import { parseCsv, detectSep, rowCells, numericCols, guessHeader, charWidths, colName, toTsv, rainbowHtml, RAINBOW_MAX } from '/js/csv-parse.js';
import { summaryCell, summaryTitle, chartPanel } from '/js/csv-charts.js';

const TOUCH = () => matchMedia('(pointer: coarse)').matches;
const HEAD_BYTES = 256 * 1024, FIRST = 200, BLOCK = 200, MAX_BLOCKS = 40, MAX_H = 6_000_000, OVER_R = 10, OVER_C = 2;
const MB = 1 << 20, tryMax = () => (TOUCH() ? 100 : 300) * MB, autoMax = () => (TOUCH() ? 10 : 25) * MB, RAINBOW_CELLS = 80_000;
const MINW = 40, MAXW = 360, CH = 7.2, PAD = 22;
const fmt = (n) => Number(n).toLocaleString();
const size = (b) => (b >= MB ? `${(b / MB).toFixed(b >= 10 * MB ? 0 : 1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const pref = (k, def) => { try { const v = localStorage.getItem('csv-' + k); return v == null ? def : v === '1'; } catch { return def; } }; // this browser's switches: summary (off), rainbow (on)
const setPref = (k, on) => { try { localStorage.setItem('csv-' + k, on ? '1' : '0'); } catch {} };
export const rainbowOn = () => pref('rainbow', true);
export const setRainbow = (on) => setPref('rainbow', on);
// the Source view coloured by column (viewer.js vsrc calls this after drawing the plain text; larger files stay plain)
export function rainbow(pre, d) {
	if (!rainbowOn() || !d.text || d.text.length > RAINBOW_MAX) return;
	const t = parseCsv(d.text, { sep: detectSep(d.text, extOf(d.path)) }); if (t.rs[t.rows] > RAINBOW_CELLS) return; // one span a cell: a file of many small cells stays plain
	pre.innerHTML = rainbowHtml(t); pre.classList.add('rainbow'); // every character escaped (rainbowHtml)
}
// hidden columns, per file path, in this browser (localStorage csv-hidden: {path: {c: [columns], at}}, the newest HID_MAX files)
const HID_KEY = 'csv-hidden', HID_MAX = 200;
function hiddenAll() { try { const m = JSON.parse(localStorage.getItem(HID_KEY) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; } }
export function hiddenOf(path) { const r = hiddenAll()[path]; return new Set(Array.isArray(r?.c) ? r.c.filter((c) => Number.isInteger(c) && c >= 0) : []); }
function storeHidden(path, set) {
	const m = hiddenAll();
	if (set.size) m[path] = { c: [...set].sort((a, b) => a - b), at: Date.now() }; else delete m[path];
	const ks = Object.keys(m); if (ks.length > HID_MAX) for (const k of ks.sort((a, b) => (m[a].at || 0) - (m[b].at || 0)).slice(0, ks.length - HID_MAX)) delete m[k];
	try { localStorage.setItem(HID_KEY, JSON.stringify(m)); } catch {}
}
const LOADING = 'csv-loading'; // the file a Load all is reading: still set at the next open means that load never finished (a crashed tab), so it is not repeated by itself
const extOf = (p) => (/\.(csv|tsv)$/i.exec(String(p || '')) || [])[1]?.toLowerCase() || 'csv';

// the first bytes of a big file: decoded text up to its last complete line break (a UTF-8 character cut at the end is dropped)
async function headText(url, n) {
	const res = await fetch(url, { headers: { range: `bytes=0-${n - 1}` } });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const buf = await res.arrayBuffer();
	return { text: new TextDecoder().decode(buf.byteLength > n ? buf.slice(0, n) : buf), whole: res.status === 200 && buf.byteLength <= n };
}

// widths in px from rough character counts
const pxW = (ch, num, name) => Math.round(Math.min(MAXW, Math.max(num ? 56 : 64, Math.max(ch, (name || '').length + 3) * CH + PAD)));

export function csvView(d, { fileUrl, toast = () => {} }) {
	const RH0 = TOUCH() ? 32 : 28, ext = extOf(d.path);
	let Z = 1, RH = RH0, HH = RH + 4, SUMH = 40; // Z: the table's own text size (pinch, ⌘+ − 0, ⌃+wheel through js/md-zoom.js: viewer.js wraps the table in its zoom box)
	const raw = fileUrl(d.path, { raw: true, v: d.mtime });
	const st = { cols: 0, names: [], numeric: [], header: true, userHeader: null, sort: null, q: '', widths: [], userW: {}, count: 0, total: 0, sep: ',', summary: pref('summary', false), stats: new Map(), chart: null, hidden: hiddenOf(d.path), ready: false, partial: false, ragged: false, loading: '', err: '' };
	let V = [], X = [0], NW = 48, gen = 0, armed = null, armT = 0, menu = null, cache = new Map(), pending = new Set(), sel = null, open = false, want = null, rendered = null, raf = 0;
	// --- the worker
	let worker = null, seq = 0; const waits = new Map();
	const ask = (op, m = {}) => (worker ? new Promise((res, rej) => { const id = ++seq; waits.set(id, { res, rej }); worker.postMessage({ id, op, ...m }); }) : Promise.reject(new Error('closed')));
	function startWorker() {
		worker = new Worker('/js/csv-worker.js', { type: 'module' });
		worker.onmessage = (e) => { const m = e.data; if (m.op === 'progress') return progress(m); const w = waits.get(m.id); if (!w) return; waits.delete(m.id); if (m.error) w.rej(new Error(m.error)); else w.res(m); };
		worker.onerror = (e) => { for (const w of waits.values()) w.rej(new Error(e.message || 'worker failed')); waits.clear(); };
		let away = 0; const t = setInterval(() => { if (wrap.isConnected && !wrap.closest('[hidden]')) { away = 0; return; } if (++away < 2) return; clearInterval(t); closeMenu(); worker.terminate(); worker = null; for (const w of waits.values()) w.rej(new Error('closed')); waits.clear(); }, 4000); // left the page or the viewer closed (another file, a redraw, ✕): its memory goes (reopening draws a new table)
	}
	// --- the elements
	const q = h('input', { class: 'csvq', type: 'search', placeholder: 'Filter rows', 'aria-label': 'Filter rows', enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false' });
	const hdrBtn = h('button', { class: 'csvchip csvhdr', type: 'button', 'aria-pressed': 'true', title: 'The first row names the columns' }, 'Header row');
	const info = h('span', { class: 'csvinfo', role: 'status' });
	const sumBtn = h('button', { class: 'csvchip csvsumb', type: 'button', 'aria-pressed': String(st.summary), title: 'A summary of each column under its name (reads every cell: off for speed)' }, 'Summary');
	const colBtn = h('button', { class: 'csvchip csvcolb', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: 'Show or hide columns' }, 'Columns');
	const more = h('button', { class: 'csvchip csvall', type: 'button', hidden: true });
	const bar = h('div', { class: 'csvbar' }, q, hdrBtn, sumBtn, colBtn, info, more);
	const head = h('div', { class: 'csvhead', role: 'row', style: `height:${HH}px` });
	const win = h('div', { class: 'csvwin' });
	const body = h('div', { class: 'csvbody' }, win);
	const grid = h('div', { class: 'csvgrid' }, head, body);
	const sc = h('div', { class: 'csvsc', tabindex: '0', role: 'grid', 'aria-label': (d.name || 'CSV') + ' table' }, grid);
	const ref = h('span', { class: 'csvref' }), val = h('div', { class: 'csvval' });
	const moreBtn = h('button', { class: 'csvib', type: 'button', 'aria-label': 'Show all of it', title: 'Show all of it (Enter)' }, icon('down', 18));
	const copyBtn = h('button', { class: 'csvib', type: 'button', 'aria-label': 'Copy', title: 'Copy (⌘C / Ctrl+C)' }, icon('copy', 18));
	const chartBtn = h('button', { class: 'csvib', type: 'button', 'aria-label': 'Chart this column', title: 'Chart this column', 'aria-pressed': 'false' }, icon('chart', 18));
	const closeBtn = h('button', { class: 'csvib', type: 'button', 'aria-label': 'Close', title: 'Close' }, icon('close', 18));
	const chartBox = h('div', { class: 'csvchartbox', hidden: true });
	const cbar = h('div', { class: 'csvcbar', hidden: true }, h('div', { class: 'csvcbh' }, ref, chartBtn, moreBtn, copyBtn, closeBtn), val, chartBox);
	const wrap = h('div', { class: 'csvwrap', style: `--rh:${RH}px` }, bar, sc, cbar);

	// --- layout: column x positions, the sizer, which rows and columns show
	function layout(noDraw = false) {
		hookZoom();
		NW = Math.round(Math.max(40, String(st.total || st.count || 1).length * 8 + 20) * Z);
		V = []; for (let c = 0; c < st.cols; c++) if (!st.hidden.has(c)) V.push(c); // the columns shown, in the file's order (hidden ones left out)
		if (!V.length && st.cols) for (let c = 0; c < st.cols; c++) V.push(c); // every column hidden (the file lost some): all shown for now, the stored choice left alone
		X = [NW]; for (let p = 0; p < V.length; p++) X.push(X[p] + Math.round((st.userW[V[p]] || st.widths[V[p]] || 80) * Z)); // widths are kept at 100% and drawn at the size
		grid.style.width = X[V.length] + 'px'; paintCols(); sc.setAttribute('aria-rowcount', String(st.count + 1)); sc.setAttribute('aria-colcount', String(V.length));
		body.style.height = Math.min(MAX_H, st.count * RH) + 'px';
		rendered = null; if (noDraw) { head.dataset.cols = ''; return; } drawHead(); draw(); // noDraw: the caller moves the scroll first, then draw() redraws the header too
	}
	const headH = () => HH + (st.summary ? SUMH : 0);
	const vh = () => Math.max(RH, sc.clientHeight - headH());
	const scaleOf = () => { const H = st.count * RH, B = Math.min(MAX_H, H), v = vh(); return H <= B || B <= v ? 1 : (H - v) / (B - v); };
	const virt = () => sc.scrollTop * scaleOf();
	const topOfRow = (r) => { const s = scaleOf(); return s === 1 ? r * RH : Math.min(r * RH / s, Math.max(0, Math.min(MAX_H, st.count * RH) - vh())); };
	function colRange() {
		const L = sc.scrollLeft, R = L + sc.clientWidth;
		const n = V.length; let c0 = 0; while (c0 < n - 1 && X[c0 + 1] <= L + NW) c0++;
		let c1 = c0; while (c1 < n - 1 && X[c1 + 1] < R) c1++;
		return [Math.max(0, c0 - OVER_C), Math.min(n - 1, c1 + OVER_C)]; // positions in V
	}
	function drawHead() {
		const kids = [h('div', { class: 'csvcorner', role: 'columnheader', title: 'Select everything', style: `width:${NW}px;height:${headH()}px` }, '#')];
		const [h0, h1] = colRange(), fc = document.activeElement?.closest?.('.csvth')?.dataset.c; // only the headers in view (a file of thousands of columns)
		for (let p = h0; p <= h1 && V.length; p++) { // data-c: the file's column, data-p: its place on screen
			const c = V[p], name = st.header ? st.names[c] || '' : colName(c), s = st.sort?.c === c ? st.sort.dir : null, label = name || colName(c);
			kids.push(h('div', { class: 'csvth' + (st.numeric[c] ? ' num' : '') + (s ? ' sorted' : '') + (armed === c ? ' armed' : ''), role: 'columnheader', tabindex: p === h0 ? '0' : '-1', 'data-c': c, 'data-p': p, 'aria-sort': s === 'asc' ? 'ascending' : s === 'desc' ? 'descending' : 'none', title: label + ' · sort' + (V.length > 1 ? ' · Delete hides it' : ''), style: `left:${X[p]}px;width:${X[p + 1] - X[p]}px;height:${HH}px` },
				h('span', { class: 'csvtl' + (name ? '' : ' empty') }, label), s ? icon(s === 'asc' ? 'up' : 'down', 14) : null,
				V.length > 1 ? h('button', { class: 'csvhide', type: 'button', tabindex: '-1', 'data-c': c, 'aria-label': `Hide column ${label}`, title: `Hide ${label}` }, icon('eyeoff', 14)) : null,
				h('span', { class: 'tblrz', 'data-c': c, 'data-p': p, 'aria-hidden': 'true' })));
		}
		if (st.summary) { // the strip under the names: only the columns in view are asked for (the worker reads every cell of each)
			const [p0, p1] = colRange(); wantStats(V.slice(p0, p1 + 1));
			for (let p = p0; p <= p1; p++) { const c = V[p], s = st.stats.get(c), name = colLabel(c); kids.push(h('div', { class: 'csvsum' + (s?.num && s.bins ? ' num' : ''), 'data-sc': c, title: summaryTitle(s, name) + ' · tap for a chart', style: `left:${X[p]}px;width:${X[p + 1] - X[p]}px;top:${HH}px;height:${SUMH}px` }, summaryCell(s))); }
			head.dataset.sum = `${p0}-${p1}`;
		}
		head.replaceChildren(...kids); head.style.width = X[V.length] + 'px'; head.style.height = headH() + 'px'; head.dataset.cols = `${h0}-${h1}`;
		if (fc != null) head.querySelector(`.csvth[data-c="${fc}"]`)?.focus({ preventScroll: true }); // a redraw keeps the focused header
	}
	// column stats from the worker (for the strip and the chart), per view; asked once a column
	let statsAsked = new Set();
	function wantStats(list) { // file columns
		if (!st.ready) return Promise.resolve();
		const cols = []; for (const c of list) if (!st.stats.has(c) && !statsAsked.has(c)) { cols.push(c); statsAsked.add(c); }
		if (!cols.length) return Promise.resolve();
		const g = gen;
		return ask('stats', { cols }).then((m) => { if (g !== gen) return; for (const s of m.stats) st.stats.set(s.c, s); if (st.summary) drawHead(); paintCell(); }, () => { for (const c of cols) statsAsked.delete(c); if (cols.includes(st.chart)) chartBox.replaceChildren(h('div', { class: 'csvread' }, 'Could not count this column.')); });
	}
	// rows from the cache (null: not here yet, asked for)
	function rowAt(i) {
		const b = Math.floor(i / BLOCK), blk = cache.get(b);
		if (blk) return blk[i - b * BLOCK] || null;
		if (st.ready && !pending.has(b)) { pending.add(b); const g = gen; ask('rows', { from: b * BLOCK, to: (b + 1) * BLOCK }).then((m) => { if (g !== gen) return; pending.delete(b); cache.set(b, m.rows); if (cache.size > MAX_BLOCKS) cache.delete(cache.keys().next().value); rendered = null; schedule(); if (sel && Math.floor(sel.fr / BLOCK) === b) paintCell(); }, () => pending.delete(b)); }
		return null;
	}
	const inSel = (i, c) => sel && i >= Math.min(sel.ar, sel.fr) && i <= Math.max(sel.ar, sel.fr) && c >= Math.min(sel.ac, sel.fc) && c <= Math.max(sel.ac, sel.fc);
	function draw() {
		raf = 0; if (!st.cols) { win.replaceChildren(); return; }
		const s = scaleOf(), v = virt(), first = Math.floor(v / RH), n = Math.ceil(vh() / RH) + 1;
		const [c0, c1] = colRange(), r0 = Math.max(0, first - OVER_R), r1 = Math.min(st.count - 1, first + n + OVER_R);
		const top = s === 1 ? r0 * RH : sc.scrollTop - (v - r0 * RH);
		win.style.transform = `translateY(${Math.round(top)}px)`;
		if (rendered && rendered.c0 === c0 && rendered.c1 === c1 && first - OVER_R / 2 >= rendered.r0 && first + n + OVER_R / 2 <= rendered.r1 && s === 1) return; // still inside what is drawn
		const rows = [];
		for (let i = r0; i <= r1; i++) {
			const r = rowAt(i), kids = [h('div', { class: 'csvn' + (sel && i >= Math.min(sel.ar, sel.fr) && i <= Math.max(sel.ar, sel.fr) ? ' on' : ''), 'data-r': i, style: `width:${NW}px` }, r ? fmt(r[0]) : '')];
			for (let p = c0; p <= c1; p++) { // a cell's data-c is its place on screen (the selection's column)
				const fc = V[p], t = r ? r[fc + 1] ?? '' : '', cls = 'csvc' + (st.numeric[fc] ? ' num' : '') + (inSel(i, p) ? ' sel' : '') + (sel && sel.fr === i && sel.fc === p ? ' cur' : '');
				kids.push(h('div', { class: cls, 'data-r': i, 'data-c': p, role: 'gridcell', style: `left:${X[p]}px;width:${X[p + 1] - X[p]}px` }, t.length > 400 ? t.slice(0, 400) + '…' : t));
			}
			rows.push(h('div', { class: 'csvr' + (r ? '' : ' wait'), role: 'row', style: `width:${X[V.length]}px` }, kids));
		}
		win.replaceChildren(...rows); rendered = { r0, r1, c0, c1 };
		if (head.dataset.cols !== `${c0}-${c1}`) drawHead(); // the headers (and the strip) follow the columns in view
	}
	const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
	const redraw = () => { rendered = null; schedule(); };
	sc.addEventListener('scroll', schedule, { passive: true });
	new ResizeObserver(() => { rendered = null; draw(); }).observe(sc);

	// --- the toolbar's words
	function paintInfo() {
		const rows = st.total;
		const cols = st.hidden.size ? `${fmt(V.length)} of ${fmt(st.cols)} columns` : `${fmt(st.cols)} column${st.cols === 1 ? '' : 's'}`;
		let t = st.err ? st.err : st.loading ? st.loading : `${st.q ? `${fmt(st.count)} of ` : ''}${fmt(rows)} row${rows === 1 ? '' : 's'} · ${cols}`;
		if (!st.err && !st.loading && st.partial) t = `${st.q ? `${fmt(st.count)} of ` : ''}first ${fmt(rows)} rows of about ${fmt(st.estimate)} · ${size(d.size)}`;
		if (!st.err && !st.loading && st.ragged) t += ' · uneven rows';
		if (!st.err && !st.loading && st.q && st.hidden.size) t += ' · hidden columns not searched';
		info.textContent = t; info.title = st.sep === '\t' ? 'Tab-separated' : `Separated by ${st.sep === ',' ? 'commas' : st.sep === ';' ? 'semicolons' : 'pipes'}`;
		const canAll = st.partial && !st.loading && d.size <= tryMax();
		more.hidden = !canAll; more.textContent = `Load all (${size(d.size)})`; more.title = 'Load and parse the whole file in this browser (it may be slow or run out of memory)';
		if (st.partial && d.size > tryMax() && !st.loading) info.textContent += ' · too big to load here: use Download';
		hdrBtn.setAttribute('aria-pressed', String(st.header));
	}
	function progress(m) { st.loading = m.decoding ? 'Reading the rows…' : `Loading ${size(m.loaded)} of ${size(m.total || d.size)}…`; paintInfo(); }

	// --- shape from a parse (here or the worker's)
	function shape(m) {
		st.cols = m.cols; st.names = m.names; st.numeric = m.numeric; st.sep = m.sep; st.ragged = m.ragged;
		st.header = st.userHeader ?? m.header;
		st.widths = Array.from({ length: m.cols }, (_, c) => pxW(m.widths[c] || 0, m.numeric[c], st.header ? m.names[c] : colName(c)));
	}
	// the quick first rows, drawn before the worker has the whole file
	function quick(text, partial) {
		const sep = detectSep(text, ext), t = parseCsv(text, { sep, maxRows: FIRST + 1, partial });
		const numeric = numericCols(t, Math.min(1, t.rows - 1), t.rows);
		shape({ cols: t.cols, names: t.rows ? rowCells(t, 0, t.cols) : [], numeric: [...numeric], sep, ragged: t.ragged, header: guessHeader(t, numeric), widths: [...charWidths(t)] });
		const from = st.header ? 1 : 0, rows = []; for (let r = from; r < t.rows; r++) rows.push([r + (st.header ? 0 : 1), ...rowCells(t, r, t.cols)]);
		cache = new Map(); for (let b = 0; b * BLOCK < rows.length; b++) cache.set(b, rows.slice(b * BLOCK, (b + 1) * BLOCK));
		st.count = st.total = rows.length; st.same = st.header; layout(); // st.same: the cache holds the file's own order (with this header choice)
	}
	async function ready(m) {
		shape(m); st.ready = true; st.partial = Boolean(m.cut || m.partial); st.loading = '';
		if (st.partial) st.estimate = Math.max(m.rows, Math.round((m.rows * d.size) / Math.max(1, m.end || m.bytes)));
		if (want) await applyWant(); else await applyView();
	}
	// a kept place (a reopen, a redraw, a pop-out): its header choice, widths, sort and filter, then its rows
	async function applyWant() {
		const p = want; if (!p) return;
		let crashed = false; try { const f = JSON.parse(localStorage.getItem(LOADING) || 'null'); crashed = f?.path === d.path && Date.now() - (f.at || 0) > 120_000; if (crashed) localStorage.removeItem(LOADING); } catch {} // (a load of it under way in another tab, under 2 minutes old, is not a crash)
		if (p.all && st.partial && d.size <= tryMax() && !st.all && !crashed) { st.all = true; loadAll({ url: raw, size: d.size, ext }); return; } // it was loaded whole last time: again (the place waits for it)
		if (p.hd != null) { st.userHeader = p.hd; st.header = p.hd; } if (p.w) st.userW = { ...p.w }; st.sort = p.sort || null; st.q = p.q || ''; q.value = st.q;
		await applyView(); if (want !== p) return; want = null;
		sc.scrollLeft = (p.x || 0) * Z; if (p.r) sc.scrollTop = topOfRow(Math.min(p.r, st.count - 1)) + (scaleOf() === 1 ? 0 : RH / 2 / scaleOf()); redraw(); // (half a row in a scaled table: the browser rounds scrollTop)
	}
	async function applyView() {
		if (!st.ready) return;
		const g = ++gen; pending = new Set(); st.stats = new Map(); statsAsked = new Set();
		if (st.same === st.header && !st.sort && !st.q) { for (const [b, blk] of cache) if (blk.length < BLOCK) cache.delete(b); } // the same rows in the same order: kept (no blank flash), all but a short last block
		else { cache = new Map(); st.same = !st.sort && !st.q ? st.header : null; }
		let m; try { m = await ask('view', { header: st.header, sort: st.sort, q: st.q, hidden: [...st.hidden] }); } catch { return; } // the filter looks in the shown columns only (closed: nothing to draw)
		if (g !== gen) return;
		st.count = m.count; st.total = m.total;
		if (sel && (sel.fr >= st.count || sel.ar >= st.count)) setSel(null);
		layout(); paintInfo();
	}
	// the whole file in the worker
	function loadAll(msg) {
		st.loading = 'Reading the rows…'; paintInfo();
		const mark = msg.url && d.size > autoMax() ? Math.random().toString(36).slice(2) : null; if (mark) try { localStorage.setItem(LOADING, JSON.stringify({ path: d.path, at: Date.now(), id: mark })); } catch {}
		const done = () => { if (mark) try { if (JSON.parse(localStorage.getItem(LOADING) || 'null')?.id === mark) localStorage.removeItem(LOADING); } catch {} }; // only its own mark
		ask('load', msg).then((m) => { done(); return ready({ ...m, partial: msg.partial }); }, (e) => { done(); st.loading = ''; st.err = 'Could not read this file: ' + e.message; paintInfo(); });
	}

	// --- interactions: header (sort, resize), cells (select), keys, copy
	function setSel(s, { scroll = false } = {}) {
		sel = s; redraw(); sc.classList.toggle('hassel', Boolean(s)); // the selected cell shows where the keys go: no ring round the whole table
		if (!s) open = false;
		if (s && st.chart != null) st.chart = V[s.fc]; // an open chart follows the selected column
		paintCell(); // first: the bar takes height from the table, then the cell is brought into what is left
		if (s && scroll) reveal(s.fr, s.fc);
	}
	const colLabel = (c) => (st.header ? st.names[c] || colName(c) : colName(c));
	// the bar under the table: the selected cell's whole value, or a block's size, or a column's chart
	function paintCell() {
		const c = st.chart;
		cbar.hidden = !sel && c == null; if (cbar.hidden) return;
		cbar.classList.toggle('open', open || c != null); chartBtn.setAttribute('aria-pressed', String(c != null)); chartBtn.hidden = !sel; copyBtn.hidden = !sel; closeBtn.hidden = sel != null && c == null;
		chartBox.hidden = c == null; val.hidden = c != null; moreBtn.hidden = c != null;
		if (c != null) {
			ref.textContent = `${colLabel(c)} · ${st.q ? 'the filtered rows' : st.partial ? 'the rows loaded' : 'every row'}`;
			const s = st.stats.get(c);
			if (!s) { chartBox.replaceChildren(h('div', { class: 'csvread' }, 'Counting…')); wantStats([c]); return; }
			if (chartBox._for !== s) { chartBox._for = s; chartBox.replaceChildren(chartPanel(s, { width: cbar.clientWidth - 24 })); }
			return;
		}
		moreBtn.replaceChildren(icon(open ? 'up' : 'down', 18)); moreBtn.setAttribute('aria-label', open ? 'Show less' : 'Show all of it');
		const rr = Math.abs(sel.fr - sel.ar) + 1, cc = Math.abs(sel.fc - sel.ac) + 1;
		if (rr * cc > 1) { ref.textContent = `${fmt(rr)} × ${fmt(cc)} cells`; val.textContent = TOUCH() ? 'Long-press another cell to select up to it. Copy puts them on the clipboard as tab-separated text.' : 'Copy puts them on the clipboard as tab-separated text.'; val.classList.add('hint'); moreBtn.hidden = true; return; }
		const r = rowAt(sel.fr);
		ref.textContent = `${colLabel(V[sel.fc])} · row ${r ? fmt(r[0]) : '…'}`; val.classList.remove('hint');
		const t = r ? r[V[sel.fc] + 1] ?? '' : '';
		val.textContent = t || (r ? '(empty)' : 'Loading…'); val.classList.toggle('empty', !t);
	}
	function openChart(c) { st.chart = c; paintCell(); }
	function reveal(r, c) {
		const s = scaleOf();
		if (s === 1) { const y = r * RH; if (y < sc.scrollTop) sc.scrollTop = y; else if (y + RH > sc.scrollTop + vh()) sc.scrollTop = y + RH - vh(); }
		else { const f = Math.floor(virt() / RH); if (r < f || r > f + Math.floor(vh() / RH) - 1) sc.scrollTop = topOfRow(Math.max(0, r - 2)); }
		if (c != null) { const L = X[c] - NW, R = X[c + 1]; if (L < sc.scrollLeft) sc.scrollLeft = L; else if (R > sc.scrollLeft + sc.clientWidth) sc.scrollLeft = R - sc.clientWidth; }
	}
	const range = () => sel && { r0: Math.min(sel.ar, sel.fr), r1: Math.max(sel.ar, sel.fr), c0: Math.min(sel.ac, sel.fc), c1: Math.max(sel.ac, sel.fc) };
	function writeClip(text) {
		const fall = () => { const ta = h('textarea', { class: 'clip-ghost' }); ta.value = text; document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch {} ta.remove(); };
		return navigator.clipboard?.writeText ? navigator.clipboard.writeText(text).catch(fall) : Promise.resolve(fall());
	}
	function copySel() {
		const R = range(); if (!R) return;
		const n = (R.r1 - R.r0 + 1) * (R.c1 - R.c0 + 1), said = n === 1 ? 'Cell copied' : `${fmt(n)} cells copied`, rows = [];
		const cols = V.slice(R.c0, R.c1 + 1); // the shown columns of the block (hidden ones are not copied)
		for (let i = R.r0; i <= R.r1; i++) { const r = cache.get(Math.floor(i / BLOCK))?.[i % BLOCK]; if (!r) { rows.length = 0; break; } rows.push(cols.map((c) => r[c + 1] ?? '')); }
		if (rows.length === R.r1 - R.r0 + 1) { writeClip(n === 1 ? rows[0][0] : toTsv(rows)).then(() => toast(said)); return; } // all on hand: copied within the key press or tap
		const p = ask('copy', { r0: R.r0, r1: R.r1, cols }).then((m) => m.text);
		if (window.ClipboardItem && navigator.clipboard?.write) navigator.clipboard.write([new ClipboardItem({ 'text/plain': p.then((t) => new Blob([t], { type: 'text/plain' })) })]).then(() => toast(said), () => p.then(writeClip).then(() => toast(said)).catch(() => toast('Could not copy'))); // Safari: the clipboard waits for the worker inside the gesture
		else p.then(writeClip).then(() => toast(said), () => toast('Could not copy'));
	}
	function sortBy(c) {
		const s = st.sort?.c === c ? st.sort.dir : null;
		st.sort = s === 'asc' ? { c, dir: 'desc' } : s === 'desc' ? null : { c, dir: 'asc' };
		setSel(null); applyView().then(() => head.querySelector(`.csvth[data-c="${c}"]`)?.focus({ preventScroll: true }), () => {});
		drawHead();
	}
	function fitCol(c) {
		let w = (st.header ? (st.names[c] || '').length + 2 : 3);
		for (const blk of cache.values()) for (const r of blk) w = Math.max(w, Math.min(80, String(r[c + 1] ?? '').length));
		st.userW[c] = Math.round(Math.max(MINW, Math.min(600, w * CH + PAD))); layout();
	}
	hdrBtn.addEventListener('click', () => { st.userHeader = !st.header; st.header = st.userHeader; setSel(null); applyView(); paintInfo(); });
	more.addEventListener('click', () => { st.all = true; loadAll({ url: raw, size: d.size, ext }); }); // remembered with the place: the file opens whole next time
	let qt = 0;
	q.addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { st.q = q.value; setSel(null); sc.scrollTop = 0; applyView(); }, 160); });
	q.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && q.value) { e.preventDefault(); e.stopPropagation(); q.value = ''; q.dispatchEvent(new Event('input')); }
		else if ((e.key === 'ArrowDown' || e.key === 'Enter') && st.count) { e.preventDefault(); e.stopPropagation(); sc.focus({ preventScroll: true }); setSel({ ar: 0, ac: 0, fr: 0, fc: 0 }, { scroll: true }); }
	});
	moreBtn.addEventListener('click', () => { open = !open; paintCell(); });
	chartBtn.addEventListener('click', () => { if (sel) { st.chart = st.chart == null ? V[sel.fc] : null; paintCell(); } });
	closeBtn.addEventListener('click', () => { if (st.chart != null && sel) { st.chart = null; paintCell(); } else { st.chart = null; setSel(null); } });
	sumBtn.addEventListener('click', () => { st.summary = !st.summary; setPref('summary', st.summary); sumBtn.setAttribute('aria-pressed', String(st.summary)); layout(); });
	copyBtn.addEventListener('click', copySel);
	const cellOf = (el) => el?.closest?.('.csvc');
	let swallowClick = false; // a width drag that ends over a header is not also a sort
	let press = null; // {x, y, t: long-press timer, kind, i, c, moved, drag}
	sc.addEventListener('pointerdown', (e) => {
		if (e.button) return;
		const rz = e.target.closest('.tblrz');
		if (rz) { // column width: drag the header's right edge
			e.preventDefault(); e.stopPropagation(); // (the header is redrawn as it moves, the edge with it: so the window follows the pointer, not the edge)
			const c = +rz.dataset.c, p = +rz.dataset.p, x0 = e.clientX, w0 = X[p + 1] - X[p], id = e.pointerId;
			const move = (ev) => { if (ev.pointerId !== id) return; st.userW[c] = Math.max(MINW, Math.round((w0 + ev.clientX - x0) / Z)); layout(); };
			const up = (ev) => { if (ev.pointerId !== id) return; removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); document.body.classList.remove('resizing'); swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); };
			document.body.classList.add('resizing'); addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
			return;
		}
		const cellEl = cellOf(e.target), num = e.target.closest('.csvn');
		if (!cellEl && !num) return;
		const i = +(cellEl || num).dataset.r, c = cellEl ? +cellEl.dataset.c : null;
		if (e.pointerType === 'mouse') {
			if (!cellEl) { sc.focus({ preventScroll: true }); setSel(e.shiftKey && sel ? { ...sel, fr: i, fc: V.length - 1 } : { ar: i, ac: 0, fr: i, fc: V.length - 1 }); return; }
			e.preventDefault(); sc.focus({ preventScroll: true });
			setSel(e.shiftKey && sel ? { ...sel, fr: i, fc: c } : { ar: i, ac: c, fr: i, fc: c });
			const move = (ev) => { const el = cellOf(document.elementFromPoint(ev.clientX, ev.clientY)); if (el && sel && (+el.dataset.r !== sel.fr || +el.dataset.c !== sel.fc)) setSel({ ...sel, fr: +el.dataset.r, fc: +el.dataset.c }); };
			const up = () => { removeEventListener('pointermove', move); paintCell(); };
			addEventListener('pointermove', move); addEventListener('pointerup', up, { once: true });
			return;
		}
		// touch or pen: a tap selects, a second tap on it opens it, a long press selects up to it
		press = { x: e.clientX, y: e.clientY, i, c, t: setTimeout(() => { if (!press || !sel || c == null) return; press.long = true; navigator.vibrate?.(8); setSel({ ...sel, fr: i, fc: c }); }, 500) };
	});
	sc.addEventListener('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) { clearTimeout(press.t); press = null; } }, { passive: true });
	const endPress = (e) => {
		const p = press; press = null; if (!p) return; clearTimeout(p.t);
		if (e.type !== 'pointerup' || p.long) return;
		if (p.c == null) { setSel({ ar: p.i, ac: 0, fr: p.i, fc: V.length - 1 }); return; }
		if (sel && sel.ar === p.i && sel.fr === p.i && sel.ac === p.c && sel.fc === p.c) { open = !open; paintCell(); return; }
		setSel({ ar: p.i, ac: p.c, fr: p.i, fc: p.c });
	};
	sc.addEventListener('pointerup', endPress); sc.addEventListener('pointercancel', endPress);
	sc.addEventListener('contextmenu', (e) => { if (e.target.closest('.csvc') && TOUCH()) e.preventDefault(); }); // a long press is the range, not the menu
	sc.addEventListener('dblclick', (e) => { const rz = e.target.closest('.tblrz'); if (rz) { fitCol(+rz.dataset.c); return; } if (cellOf(e.target)) { open = true; paintCell(); } });
	sc.addEventListener('click', (e) => {
		if (e.target.closest('.tblrz') || (swallowClick && !e.target.closest('.csvhide'))) return; // (the click that ends a long press or a width drag is not a sort; the hide button it revealed still works)
		const sm = e.target.closest('.csvsum'); if (sm) { openChart(+sm.dataset.sc); return; }
		const hb = e.target.closest('.csvhide'); if (hb) { hideCol(+hb.dataset.c); return; }
		if (e.target.closest('.csvcorner')) { if (st.count) setSel({ ar: 0, ac: 0, fr: st.count - 1, fc: V.length - 1 }); return; }
		const th = e.target.closest('.csvth'); if (th) sortBy(+th.dataset.c);
	});
	sc.addEventListener('keydown', (e) => {
		const mod = e.metaKey || e.ctrlKey, th = e.target.closest?.('.csvth');
		if (th) { // a focused header: Enter/Space sort, ← → the next header, Alt+← → its width
			const c = +th.dataset.c, p = +th.dataset.p;
			if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); sortBy(c); return; }
			if ((e.key === 'Delete' || e.key === 'Backspace') && V.length > 1) { e.preventDefault(); e.stopPropagation(); Promise.resolve(hideCol(c)).then(() => head.querySelector(`.csvth[data-p="${Math.min(p, V.length - 1)}"]`)?.focus({ preventScroll: true })); return; } // hide it; the focus goes to the next header (once a filtered view is redrawn)
			if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
				e.preventDefault(); e.stopPropagation(); const dx = e.key === 'ArrowLeft' ? -1 : 1;
				if (e.altKey) { st.userW[c] = Math.max(MINW, Math.round((X[p + 1] - X[p]) / Z) + dx * 16); layout(); head.querySelector(`.csvth[data-c="${c}"]`)?.focus(); return; }
				const n = Math.max(0, Math.min(V.length - 1, p + dx)); reveal(0, n); drawHead(); head.querySelector(`.csvth[data-p="${n}"]`)?.focus(); return;
			}
			if (e.key === 'ArrowDown' && st.count) { e.preventDefault(); e.stopPropagation(); sc.focus({ preventScroll: true }); setSel({ ar: 0, ac: p, fr: 0, fc: p }, { scroll: true }); }
			return;
		}
		if (mod && (e.key === 'c' || e.key === 'C') && sel && !getSelection()?.toString()) { e.preventDefault(); e.stopPropagation(); copySel(); return; }
		if (mod && (e.key === 'a' || e.key === 'A') && st.count) { e.preventDefault(); e.stopPropagation(); setSel({ ar: 0, ac: 0, fr: st.count - 1, fc: V.length - 1 }); return; }
		if (!sel) { if (/^(Arrow|Page|Home|End)/.test(e.key) && !mod && !e.altKey) e.stopPropagation(); if (e.key === 'Enter' && st.count) { e.preventDefault(); e.stopPropagation(); setSel({ ar: 0, ac: 0, fr: 0, fc: 0 }, { scroll: true }); } return; } // nothing selected: the arrows scroll the table (not the viewer's page keys)
		const page = Math.max(1, Math.floor(vh() / RH) - 1);
		const go = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageUp: [-page, 0], PageDown: [page, 0] }[e.key];
		let fr = sel.fr, fc = sel.fc;
		if (e.key === 'ArrowUp' && !sel.fr && !e.shiftKey && !mod) { e.preventDefault(); e.stopPropagation(); reveal(0, sel.fc); head.querySelector(`.csvth[data-p="${sel.fc}"]`)?.focus({ preventScroll: true }); return; } // up from the first row: its header (Enter sorts)
		if (go && !e.altKey) { fr += mod && go[0] ? go[0] * st.count : go[0]; fc += mod && go[1] ? go[1] * V.length : go[1]; }
		else if (e.key === 'Home') { fc = 0; if (mod) fr = 0; } else if (e.key === 'End') { fc = V.length - 1; if (mod) fr = st.count - 1; }
		else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); open = !open; paintCell(); return; }
		else return;
		e.preventDefault(); e.stopPropagation();
		fr = Math.max(0, Math.min(st.count - 1, fr)); fc = Math.max(0, Math.min(V.length - 1, fc));
		setSel(e.shiftKey ? { ...sel, fr, fc } : { ar: fr, ac: fc, fr, fc }, { scroll: true });
	});
	sc.addEventListener('copy', (e) => { if (sel && !getSelection()?.toString()) { e.preventDefault(); copySel(); } }); // the browser's Copy menu item

	// --- text size (Ben, 2026-12-10: "pinch zoom not working on table view"): js/md-zoom.js owns the gestures, the keys, the % pill and
	// the size kept per file (`csv:` + path); its box is this table's parent (class vcsvz) and says each change with an `mdzoom` event.
	// Rows, widths and text scale together; the row at the top and the column at the left stay put. The pill moves into the toolbar.
	let zhost = null;
	function hookZoom() {
		if (zhost || !wrap.isConnected) return;
		zhost = wrap.closest('.vcsvz'); if (!zhost) return;
		const pill = zhost.querySelector(':scope > .mdzbar > .mdzpill'); if (pill) bar.append(pill);
		zhost.addEventListener('mdzoom', () => liveZoom(zhost._size?.() || 1));
		setZoom(zhost._size?.() || 1, true);
	}
	/* A pinch feels like the Markdown table's (Ben, 2026-12-10: "why isn't it as responsive as regular table? its pinch feel"): while the
	   size moves, the drawn grid is only scaled (a GPU transform from the top-left of the view, nothing rebuilt; ~80 ms a frame on a
	   phone-speed CPU before, rows and headers redrawn each frame); SETTLE_MS after the last change it is laid out once at the new size,
	   from the same top-left, so nothing jumps. */
	let liveZ = null, zT = 0;
	const SETTLE_MS = 140;
	function liveZoom(z) {
		if (liveZ == null && Math.abs(z - Z) < 1e-4) return;
		if (liveZ == null) grid.style.transformOrigin = `${sc.scrollLeft}px ${sc.scrollTop}px`; // once a gesture: a pan meanwhile does not move it
		liveZ = z; grid.style.transform = `scale(${z / Z})`; grid.style.willChange = 'transform';
		clearTimeout(zT); zT = setTimeout(() => {
			const zz = liveZ; liveZ = null; grid.style.transform = grid.style.transformOrigin = grid.style.willChange = '';
			if (wrap.isConnected) setZoom(zz); // gone meanwhile (closed, another file): nothing to lay out
		}, SETTLE_MS);
	}
	function setZoom(z, first = false) {
		if (Math.abs(z - Z) < 1e-4) return;
		const r = virt() / RH, x = sc.scrollLeft / Math.max(1, Z); // the top row (with its fraction) and the sideways place, at 100%
		Z = z; RH = Math.round(RH0 * Z); HH = RH + 4; SUMH = Math.round(40 * Z);
		wrap.style.setProperty('--rh', RH + 'px'); wrap.style.setProperty('--cz', String(Z)); head.style.height = headH() + 'px';
		if (first) return;
		layout(true); const s = scaleOf(); sc.scrollTop = s === 1 ? r * RH : (r * RH) / s; sc.scrollLeft = x * Z; rendered = null; draw(); // one draw, at the new place
	}

	// --- hidden columns (Ben, 2026-12-10: "mouse over the column disclose a discrete hide button on the right. the column select should show
	// the hidden columns at top of list with a small divider"): the file is never changed; kept per path (csv-hidden); the last shown column stays
	const saveHidden = () => storeHidden(d.path, st.hidden);
	function paintCols() {
		const n = [...st.hidden].filter((c) => c < st.cols).length;
		colBtn.textContent = n ? `Columns · ${n} hidden` : 'Columns'; colBtn.classList.toggle('on', n > 0); colBtn.hidden = st.cols < 2 && !n;
		if (menu) paintMenu();
	}
	function changed(view = false) { setSel(null); if (st.q || view) return applyView(); layout(); paintInfo(); return Promise.resolve(); } // the filter looks in the shown columns: a new view
	function setHidden(c, on) {
		if (on ? V.length <= 1 || st.hidden.has(c) : !st.hidden.has(c)) return;
		if (on) st.hidden.add(c); else st.hidden.delete(c);
		saveHidden(); if (on && st.chart === c) st.chart = null; armed = null;
		const unsort = on && st.sort?.c === c; if (unsort) st.sort = null; // no sort by a column that cannot be seen: the file's order again
		return changed(unsort);
	}
	const hideCol = (c) => setHidden(c, true);
	function showAll() { if (!st.hidden.size) return; st.hidden.clear(); saveHidden(); return changed(); }
	// the Columns list: Show all, then the hidden columns, a thin divider, the shown ones, each in the file's order; a box each
	function paintMenu() {
		const f = document.activeElement?.closest?.('.csvcolmenu') ? document.activeElement : null, fk = f?.dataset.c ?? (f?.classList.contains('csvshowall') ? 'all' : null);
		const hid = [...st.hidden].filter((c) => c < st.cols).sort((a, b) => a - b);
		const item = (c) => { const on = !st.hidden.has(c); return h('label', { class: 'csvcoli' + (on ? '' : ' off') }, h('input', { type: 'checkbox', 'data-c': c, checked: on ? '' : null, disabled: on && V.length <= 1 ? '' : null }), h('span', null, colLabel(c))); };
		menu.replaceChildren(h('div', { class: 'csvcolh' }, h('span', null, hid.length ? `${hid.length} hidden` : 'All columns shown'), h('button', { class: 'csvchip csvshowall', type: 'button', disabled: hid.length ? null : '' }, 'Show all')),
			h('div', { class: 'csvcoll', role: 'group', 'aria-label': 'Columns' }, hid.map(item), hid.length && V.length ? h('div', { class: 'csvcoldiv', role: 'separator' }) : null, V.map(item)));
		if (fk != null) (menu.querySelector(fk === 'all' ? '.csvshowall:not([disabled])' : `input[data-c="${fk}"]`) || menu.querySelector('input'))?.focus({ preventScroll: true }); // the box follows its column to the other group
	}
	const outside = (e) => { if (menu && !menu.contains(e.target) && !colBtn.contains(e.target)) closeMenu(); };
	function closeMenu(focus = false) { if (!menu) return; menu.remove(); menu = null; removeEventListener('pointerdown', outside, true); colBtn.setAttribute('aria-expanded', 'false'); if (focus) colBtn.focus({ preventScroll: true }); }
	function openMenu() {
		if (menu) { closeMenu(true); return; }
		menu = h('div', { class: 'csvcolmenu', role: 'dialog', 'aria-label': 'Columns', style: `top:${colBtn.offsetTop + colBtn.offsetHeight + 4}px;left:${Math.max(8, Math.min(colBtn.offsetLeft, wrap.clientWidth - 308))}px` }); // under its chip
		menu.addEventListener('change', (e) => { if (e.target.dataset.c != null) setHidden(+e.target.dataset.c, !e.target.checked); });
		menu.addEventListener('click', (e) => { if (e.target.closest('.csvshowall')) showAll(); });
		menu.addEventListener('focusout', (e) => { if (menu && e.relatedTarget && !menu.contains(e.relatedTarget) && e.relatedTarget !== colBtn) closeMenu(); }); // Tab out of the list: it closes (so Esc is the viewer's again)
		menu.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); return; }
			if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
			const all = [...menu.querySelectorAll('input:not([disabled]), button:not([disabled])')], i = all.indexOf(document.activeElement), n = all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
			if (n) { e.preventDefault(); e.stopPropagation(); n.focus(); }
		});
		wrap.append(menu); paintMenu(); colBtn.setAttribute('aria-expanded', 'true');
		setTimeout(() => { if (menu) addEventListener('pointerdown', outside, true); }, 0);
		menu.querySelector('input')?.focus({ preventScroll: true });
	}
	colBtn.addEventListener('click', openMenu);
	// touch has no hover: a long press on a header shows its hide button for a few seconds (the press is not also a sort)
	function arm(c) { armed = c; clearTimeout(armT); armT = setTimeout(() => { armed = null; drawHead(); }, 4000); navigator.vibrate?.(8); drawHead(); }
	let hpress = null;
	sc.addEventListener('pointerdown', (e) => {
		const th = e.target.closest('.csvth'); if (!th || e.pointerType === 'mouse' || e.target.closest('.csvhide, .tblrz')) return;
		const c = +th.dataset.c; hpress = { x: e.clientX, y: e.clientY, t: setTimeout(() => { if (hpress) { hpress.long = true; arm(c); } }, 500) };
	});
	sc.addEventListener('pointermove', (e) => { if (hpress && Math.hypot(e.clientX - hpress.x, e.clientY - hpress.y) > 10) { clearTimeout(hpress.t); hpress = null; } }, { passive: true });
	const hEnd = () => { const p = hpress; hpress = null; if (!p) return; clearTimeout(p.t); if (p.long) { swallowClick = true; setTimeout(() => { swallowClick = false; }, 400); } };
	sc.addEventListener('pointerup', hEnd); sc.addEventListener('pointercancel', hEnd);
	sc.addEventListener('contextmenu', (e) => { if (e.target.closest('.csvth') && TOUCH()) e.preventDefault(); });

	// --- place (js/file-places.js)
	wrap._place = () => {
		if (want) return { ...want }; // not put back yet (still parsing or loading): what was asked for stays
		if (!st.ready) return null;
		const p = {}, r = Math.floor(virt() / RH);
		if (r > 0) p.r = r; if (sc.scrollLeft > 0) p.x = Math.round(sc.scrollLeft / Z); // at 100%: right at any text size if (st.sort) p.sort = st.sort; if (st.q) p.q = st.q;
		if (st.all) p.all = true; if (st.userHeader != null) p.hd = st.userHeader; if (Object.keys(st.userW).length) p.w = st.userW;
		return Object.keys(p).length ? p : null;
	};
	wrap._restore = (p) => { want = p || null; if (st.ready) applyWant(); return wrap; };
	wrap._focus = () => sc.focus({ preventScroll: true });

	// --- start
	startWorker();
	if (!d.tooBig && d.text != null) {
		quick(d.text, false); st.loading = 'Reading the rows…'; paintInfo();
		ask('load', { text: d.text, ext }).then(ready, (e) => { st.loading = ''; st.err = 'Could not read this file: ' + e.message; paintInfo(); });
	} else {
		st.loading = `Loading the first rows of ${size(d.size)}…`; paintInfo();
		headText(raw, HEAD_BYTES).then(({ text, whole }) => {
			quick(text, !whole);
			if (whole) return loadAll({ text, ext });
			if (d.size <= autoMax()) return loadAll({ url: raw, size: d.size, ext }); // first rows now, the rest by itself
			ask('load', { text, ext, partial: true }).then((m) => ready({ ...m, partial: true }), () => {}); // sort and filter the first rows; "Load all" for the rest
		}, (e) => { st.loading = ''; st.err = 'Could not read this file: ' + e.message; paintInfo(); });
	}
	return wrap;
}

// an inline preview's table: the first rows (INL_ROWS, More shows up to INL_MAX), a sticky header, row numbers, numbers right-aligned
const INL_ROWS = 12, INL_MAX = 200;
export async function csvInline(d, { fileUrl }) {
	const ext = extOf(d.path);
	let text = d.text, partial = false;
	if (d.tooBig || text == null) { const r = await headText(fileUrl(d.path, { raw: true, v: d.mtime }), 96 * 1024); text = r.text; partial = !r.whole; }
	const sep = detectSep(text, ext), t = parseCsv(text, { sep, maxRows: INL_MAX + 1, partial });
	if (!t.rows) return h('div', { class: 'sub' }, 'Empty file.');
	const numeric = numericCols(t, Math.min(1, t.rows - 1), t.rows), hd = guessHeader(t, numeric), from = hd ? 1 : 0;
	const all = t.cut || partial ? `${fmt(t.rows - from)}+` : fmt(t.rows - from);
	const names = hd ? rowCells(t, 0, t.cols) : Array.from({ length: t.cols }, (_, c) => colName(c));
	const hid = hiddenOf(d.path); let cols = Array.from({ length: t.cols }, (_, c) => c).filter((c) => !hid.has(c)); if (!cols.length) cols = Array.from({ length: t.cols }, (_, c) => c); // the columns hidden in the table stay hidden here
	const nhid = t.cols - cols.length;
	const tbody = h('tbody');
	const fill = (n) => { const out = []; for (let r = from; r < Math.min(t.rows, from + n); r++) out.push(h('tr', null, h('th', { class: 'csvn', scope: 'row' }, fmt(r - from + 1)), ((cells) => cols.map((c) => [cells[c], c]))(rowCells(t, r, t.cols)).map(([v, c]) => h('td', { class: numeric[c] ? 'num' : null, title: v.length > 60 ? v.slice(0, 2000) : null }, v.length > 200 ? v.slice(0, 200) + '…' : v)))); tbody.replaceChildren(...out); return out.length; };
	const shown = fill(INL_ROWS), note = h('span', { class: 'inlnote' });
	const say = (n) => { note.textContent = `${fmt(n)} of ${all} rows · ${fmt(t.cols)} column${t.cols === 1 ? '' : 's'}${nhid ? ` · ${nhid} hidden` : ''}`; };
	say(shown);
	const btn = t.rows - from > shown ? h('button', { class: 'csvchip', type: 'button' }, 'More rows') : null;
	btn?.addEventListener('click', () => { say(fill(INL_MAX)); btn.remove(); });
	return h('div', { class: 'csvinl' },
		h('div', { class: 'csvinlsc' }, h('table', null, h('thead', null, h('tr', null, h('th', { class: 'csvn' }, '#'), cols.map((c) => h('th', { class: numeric[c] ? 'num' : null }, names[c] || colName(c))))), tbody)),
		h('div', { class: 'csvinlfoot' }, note, btn));
}
