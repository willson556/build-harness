/* CAN databases in the file viewer (Ben, 2026-12-11, task board: "can you add a dbc viewer to build"): a .dbc (Vector), .kcd (Kayak),
   .sym (PEAK) or .arxml (AUTOSAR) file opens as its messages and signals, in the viewer, its New tab and the pop-out (dbcView), and as
   a short table in inline previews (dbcInline). viewer.js imports this module the first time one is shown; nothing runs at load.
   Every value is text (textContent through h()): nothing in a file is ever read as HTML.
   - Reading: js/dbc-worker.js fetches the file's raw bytes (any size up to the caps below, not the viewer's 2 MB text), decodes UTF-8
     or Windows-1252, parses it (js/dbc-parse.js, js/can-formats.js) and checks it, off the page's thread; the model comes back whole.
   - Layout: a summary (counts, version, bus speed, nodes), a toolbar (tabs, one search box, a node filter, Copy), and the tab:
     Messages (a sortable list and the selected message: its fields, a bit layout of the frame and its signals), Nodes, Values,
     Decode (a frame typed or pasted as hex, decoded here in the browser) and Problems. Wide (980 px and up) the list and the message
     sit side by side; narrower the message opens over the list (drill-in) with a Back button, Esc or Alt+← to go back.
   - Search: the box filters every tab at once: messages by their name, ID, sender, comment or anything in their signals (names,
     units, comments, value texts; a list row says what matched), nodes, value tables and problems.
   - Keys: / focuses the search; ↑ ↓ Page Home End move in the list and Enter opens the message; ↑ ↓ in the signal table; ← → on
     the tabs; Esc clears the search, then goes back from a message, then closes the viewer (viewer.js asks _esc first).
   - Place (js/viewer-split.js capturePlace/applyPlace, like the CSV table's): _place() is the tab, the message, the search, the node,
     the sort and the list's scroll; _restore() puts them back once the file is read (a reopen, a live redraw, a pop-out). */
import { h } from '/js/core.js';
import { icon } from '/js/icons.js';
import { bitsOf, j1939, isJ1939Db, isJ1939Msg, decode, parseHex, parseId, hexId, decodeText } from '/js/dbc-parse.js';

const MB = 1 << 20, TOUCH = () => matchMedia('(pointer: coarse)').matches;
export const autoMax = () => (TOUCH() ? 8 : 24) * MB; // read by itself up to this size
export const tryMax = () => (TOUCH() ? 40 : 120) * MB; // "Read anyway" up to this; beyond it the raw file and Download
const INLINE_MAX = 4 * MB, SPLIT_W = 980, CARD_W = 600, OVER = 8;
const fmt = (n) => Number(n).toLocaleString();
const size = (b) => (b >= MB ? `${(b / MB).toFixed(b >= 10 * MB ? 0 : 1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;
const numText = (v) => (v == null || Number.isNaN(v) ? '' : typeof v === 'number' ? String(Number.isInteger(v) ? v : Number(v.toPrecision(12))) : String(v));
const kind = (s) => (s.float === 64 ? 'double' : s.float === 32 ? 'float' : s.signed ? 'signed' : 'unsigned');
const muxMark = (s) => (s.muxIds ? `m${s.muxIds.length > 3 ? s.muxIds.slice(0, 3).join(',') + '…' : s.muxIds.join(',')}` : '') + (s.multiplexor ? 'M' : '');
const range = (s) => (s.min == null && s.max == null ? '' : `${numText(s.min)} … ${numText(s.max)}`);
const COLORS = 6; let views = 0; // --csv-1..6 (tokens.css): validated categorical tints in both themes

// one stylesheet of its own (dbc-view.css), loaded with the module, so a chat page carries none of it
let cssReady = null;
const css = () => (cssReady ??= new Promise((ok) => { const l = h('link', { rel: 'stylesheet', href: '/dbc-view.css' }); l.onload = l.onerror = () => ok(); document.head.append(l); }));

// read a file in a worker: answers the model, or throws; onProgress(loaded, total)
export function readDb(url, { onProgress, signal } = {}) {
	return new Promise((ok, fail) => {
		const w = new Worker('/js/dbc-worker.js', { type: 'module' }), end = () => w.terminate();
		signal?.addEventListener('abort', () => { end(); fail(new DOMException('stopped', 'AbortError')); });
		w.onmessage = (e) => { const m = e.data; if (m.progress) { onProgress?.(m.progress.loaded, m.progress.total); return; } end(); if (m.db) ok(m.db); else fail(new Error(m.error || 'could not read the file')); };
		w.onerror = (e) => { end(); fail(new Error(e.message || 'the reader stopped')); };
		w.postMessage({ url });
	});
}

// derived lookups, once per file
function index(db) {
	const msgs = db.messages.filter((m) => !m.pseudo), dbJ = isJ1939Db(db), anyExt = msgs.some((m) => m.ext);
	const recv = new Map(), sends = new Map(), warnBy = new Map();
	msgs.forEach((m) => {
		for (const s of m.senders) (sends.get(s) || sends.set(s, []).get(s)).push(m);
		const seen = new Set(); for (const s of m.signals) for (const r of s.receivers) if (!seen.has(r)) { seen.add(r); (recv.get(r) || recv.set(r, []).get(r)).push(m); }
	});
	for (const w of db.warnings) if (w.mi != null) { const m = db.messages[w.mi]; warnBy.set(m, (warnBy.get(m) || 0) + 1); }
	const nodeNames = [...new Set([...db.nodes.map((n) => n.name), ...sends.keys(), ...recv.keys()])];
	return { msgs, dbJ, anyExt, recv, sends, warnBy, nodeNames, j: new Map(msgs.filter((m) => m.ext).map((m) => [m, j1939(m.id)])) };
}

// what in a message matches the search, or null: 'name' for the message itself, else the first signal, comment or value that does
function matchMsg(m, q) {
	if (!q) return { by: '' };
	if (m.name.toLowerCase().includes(q) || hexId(m).toLowerCase().includes(q) || String(m.id) === q || m.senders.some((s) => s.toLowerCase().includes(q))) return { by: '' };
	if (m.comment?.toLowerCase().includes(q)) return { by: 'comment' };
	for (const s of m.signals) {
		if (s.name.toLowerCase().includes(q)) return { by: s.name, sig: s.name };
		if (s.comment?.toLowerCase().includes(q)) return { by: `${s.name} comment`, sig: s.name };
		if (s.unit && s.unit.toLowerCase() === q) return { by: `${s.name} unit`, sig: s.name };
		const v = s.values.find(([, t]) => t.toLowerCase().includes(q)); if (v) return { by: `${s.name} = ${v[1]}`, sig: s.name };
	}
	return null;
}
const sigHit = (s, q) => q && (s.name.toLowerCase().includes(q) || s.comment?.toLowerCase().includes(q) || s.values.some(([, t]) => t.toLowerCase().includes(q)) || (s.unit && s.unit.toLowerCase() === q));

/* ---------- copy ---------- */
const csvCell = (v) => { let t = v == null ? '' : String(v); if (/^[=+@\t\r]|^-(?![\d.])/.test(t)) t = "'" + t; return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; }; // ' before = + @ (a spreadsheet would run it as a formula); negative numbers stay numbers
const csvRows = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
const SIG_HEAD = ['Message', 'ID', 'Signal', 'Start bit', 'Length', 'Byte order', 'Type', 'Factor', 'Offset', 'Minimum', 'Maximum', 'Unit', 'Receivers', 'Multiplex', 'Values', 'Comment'];
const sigRow = (m, s) => [m.name, hexId(m), s.name, s.start, s.len, s.order === 'le' ? 'Intel' : 'Motorola', kind(s), numText(s.factor), numText(s.offset), numText(s.min), numText(s.max), s.unit, s.receivers.join(' '), muxMark(s), s.values.map(([k, t]) => `${k}=${t}`).join('; '), s.comment || ''];
export const signalsCsv = (msgs) => csvRows([SIG_HEAD, ...msgs.flatMap((m) => m.signals.map((s) => sigRow(m, s)))]);
export const messagesCsv = (msgs, X) => csvRows([['Message', 'ID', 'ID (decimal)', 'Extended', 'CAN FD', 'Length', 'Senders', 'Cycle time (ms)', 'Signals', 'PGN', 'Priority', 'Source address', 'Comment'],
	...msgs.map((m) => { const j = X?.j.get(m); return [m.name, hexId(m), m.id, m.ext ? 'yes' : 'no', m.fd ? 'yes' : 'no', m.dlc, m.senders.join(' '), m.cycle ?? '', m.signals.length, j ? j.pgn : '', j ? j.pri : '', j ? j.sa : '', m.comment || '']; })]);
const msgJson = (m) => ({ name: m.name, id: m.id, idHex: hexId(m), extended: m.ext, fd: m.fd, length: m.dlc, senders: m.senders, cycleTime: m.cycle, comment: m.comment || undefined, attributes: Object.keys(m.attrs).length ? m.attrs : undefined,
	signals: m.signals.map((s) => ({ name: s.name, startBit: s.start, length: s.len, byteOrder: s.order === 'le' ? 'little_endian' : 'big_endian', type: kind(s), factor: s.factor, offset: s.offset, minimum: s.min, maximum: s.max, unit: s.unit || undefined, receivers: s.receivers, multiplexor: s.multiplexor || undefined, multiplexIds: s.muxIds || undefined, multiplexSignal: s.muxSignal || undefined, values: s.values.length ? Object.fromEntries(s.values.map(([k, t]) => [k, t])) : undefined, comment: s.comment || undefined })) });
export const dbJson = (db, msgs) => JSON.stringify({ format: db.format, version: db.version, attributes: db.attrs, nodes: db.nodes.map((n) => ({ name: n.name, comment: n.comment || undefined })), messages: msgs.map(msgJson) }, null, 2);
async function copy(text, toast, what) { try { await navigator.clipboard.writeText(text); toast?.(`${what} copied`); } catch { toast?.('Could not copy: the browser refused'); } }

/* ---------- the bit layout ---------- */
// one row per byte, bit 7 on the left (DBC numbering); consecutive bits of the same signal draw as one block with its name in it.
// show: the signals drawn (a multiplexed message draws one multiplex value at a time); bytes: a decoded frame's bits as 0/1
function bitGrid(m, show, { bytes = null, onPick, sel } = {}) {
	const n = Math.max(1, Math.min(64, m.dlc || 8)), owner = Array.from({ length: n * 8 }, () => []);
	const color = new Map(m.signals.map((s, i) => [s.name, (i % COLORS) + 1]));
	for (const s of show) for (const b of bitsOf(s)) if (b >= 0 && b < n * 8) owner[b].push(s);
	const msb = new Map(show.map((s) => { const b = bitsOf(s); return [s.name, s.order === 'le' ? b[b.length - 1] : b[0]]; }));
	const lsb = new Map(show.map((s) => { const b = bitsOf(s); return [s.name, s.order === 'le' ? b[0] : b[b.length - 1]]; }));
	const rows = [h('div', { class: 'dbc-gh' }, h('span', { class: 'dbc-gl' }, 'byte'), ...Array.from({ length: 8 }, (_, c) => h('span', null, String(7 - c))))];
	for (let r = 0; r < n; r++) {
		const cells = []; let c = 0;
		while (c < 8) {
			const b = r * 8 + 7 - c, o = owner[b], key = o.map((s) => s.name).join('\0');
			let w = 1; while (c + w < 8 && owner[r * 8 + 7 - c - w].map((s) => s.name).join('\0') === key) w++;
			const bitsTxt = bytes ? Array.from({ length: w }, (_, i) => { const x = r * 8 + 7 - c - i; return r < bytes.length ? String((bytes[r] >> (x & 7)) & 1) : '·'; }).join('') : null;
			if (!o.length) cells.push(h('span', { class: 'dbc-cell free', style: `grid-column: span ${w}` }, bitsTxt || ''));
			else if (o.length > 1) cells.push(h('span', { class: 'dbc-cell clash', style: `grid-column: span ${w}`, title: `${o.map((s) => s.name).join(' and ')} share ${w === 1 ? 'this bit' : 'these bits'}`, 'data-sigs': key }, bitsTxt || 'overlap'));
			else {
				const s = o[0], hi = [...Array(w).keys()].map((i) => r * 8 + 7 - c - i);
				const marks = (hi.includes(msb.get(s.name)) ? ' msb' : '') + (hi.includes(lsb.get(s.name)) ? ' lsb' : '');
				cells.push(h('span', { class: `dbc-cell sig c${color.get(s.name)}${marks}${sel === s.name ? ' on' : ''}`, style: `grid-column: span ${w}`, 'data-sig': s.name, title: `${s.name} · bits ${s.start}${s.len > 1 ? ` +${s.len}` : ''} · ${s.order === 'le' ? 'Intel' : 'Motorola'}${s.unit ? ' · ' + s.unit : ''}`, onclick: () => onPick?.(s.name) }, bitsTxt ? h('b', null, bitsTxt) : null, h('i', null, s.name)));
			}
			c += w;
		}
		rows.push(h('div', { class: 'dbc-gr' }, h('span', { class: 'dbc-gl' }, String(r)), ...cells));
	}
	return h('div', { class: 'dbc-grid' + (n > 8 ? ' long' : ''), role: 'img', 'aria-label': `Bit layout of ${m.name}: ${n} bytes` }, rows);
}

/* ---------- the view ---------- */
export function dbcView(d, { fileUrl, toast } = {}) {
	const wrap = h('div', { class: 'dbcwrap', tabindex: -1 }), url = fileUrl(d.path, { raw: true, v: d.mtime }), uid = `dbc${++views}`; // uid: ids of this view's own (two can be open)
	const st = { db: null, X: null, tab: 'messages', q: '', node: '', sort: 'id', dir: 1, sel: null, drill: false, mux: null, sig: null, want: null, top: 0, decId: '', decHex: '', err: null };
	let mode = 'split', rh = 32, list = [], listSc = null, winEl = null, sizer = null, focusSel = false, ro = null;
	const tooBig = d.size > autoMax(), never = d.size > tryMax();
	const msgPane = h('div', { class: 'dbc-main' }), srcHref = (line) => `#/view?p=${encodeURIComponent(`${d.path}:${line}`)}`;
	const status = (body) => wrap.replaceChildren(h('div', { class: 'vmsg' }, ...body.filter(Boolean)));
	const start = () => {
		status([h('b', null, 'Reading the CAN database…'), h('div', { class: 'sub dbc-prog' }, d.size ? size(d.size) : '')]);
		Promise.all([readDb(url, { onProgress: (l, t) => { const p = wrap.querySelector('.dbc-prog'); if (p) p.textContent = `${size(l)} of ${size(t || d.size || l)}`; } }), css()]).then(([db]) => {
			if (!db.messages.length && (db.errors.length || db.format !== 'dbc')) { status([h('b', null, db.errors.length ? 'This does not read as a CAN database' : 'No CAN messages in this file'), db.errors[0] ? h('div', { class: 'sub' }, `${db.errors[0].line ? `Line ${db.errors[0].line}: ` : ''}${db.errors[0].msg}`) : null, h('div', { class: 'sub' }, 'Source in the header shows the text.')]); return; }
			st.db = db; st.X = index(db); applyWant(); measure(false); draw();
		}, (e) => status([h('b', null, 'Could not read this file'), h('div', { class: 'sub' }, e.message), h('div', { class: 'sub' }, 'Source in the header shows the text.')]));
	};
	if (never) status([h('b', null, `Too big to read here (${size(d.size)})`), h('div', { class: 'sub' }, 'Use the raw file or Download in the header.')]);
	else if (tooBig) status([h('b', null, `A large CAN database (${size(d.size)})`), h('div', { class: 'sub' }, `Files over ${size(autoMax())} are read only when asked, since it takes memory on this device.`), h('button', { class: 'dbc-btn', type: 'button', onclick: start }, 'Read anyway')]);
	else start();

	// --- layout mode from the box's own width (not the window's: the viewer can be a pane, a tab or a phone)
	const measure = (redraw = true) => { const w = wrap.clientWidth || 800; const m = w >= SPLIT_W ? 'split' : w >= CARD_W ? 'drill' : 'cards'; const r = m === 'cards' ? 52 : TOUCH() ? 40 : 32; if (m !== mode || r !== rh) { mode = m; rh = r; if (st.db && redraw) draw(); } };
	queueMicrotask(() => { if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(() => measure()); ro.observe(wrap); } });
	const gone = setInterval(() => { if (!wrap.isConnected) { clearInterval(gone); ro?.disconnect(); } }, 4000);

	const applyWant = () => {
		const p = st.want; st.want = null; if (!p || !st.db) return;
		Object.assign(st, { tab: p.tab || 'messages', q: p.q || '', node: p.node || '', sort: p.sort || 'id', dir: p.dir || 1, drill: Boolean(p.drill), top: p.top || 0, decId: p.decId || '', decHex: p.decHex || '' });
		if (p.sel) st.sel = st.X.msgs.find((m) => m.name === p.sel.name && m.id === p.sel.id) || st.X.msgs.find((m) => m.name === p.sel.name) || null;
	};
	wrap._place = () => (st.db ? { tab: st.tab, q: st.q, node: st.node, sort: st.sort, dir: st.dir, drill: st.drill, top: Math.round(listSc?.scrollTop ?? st.top ?? 0), sel: st.sel ? { name: st.sel.name, id: st.sel.id } : null, decId: st.decId, decHex: st.decHex } : st.want);
	wrap._restore = (p) => { st.want = p || null; if (st.db) { applyWant(); draw(); } return wrap; };
	wrap._focus = () => (wrap.querySelector('.dbc-list') || wrap).focus({ preventScroll: true });
	wrap._esc = () => { // viewer.js asks before closing on Esc: true = handled here
		const ae = document.activeElement;
		if (ae?.classList?.contains('dbcq') && ae.value) { ae.value = ''; setQ(''); return true; }
		if (st.drill && mode !== 'split' && st.tab === 'messages') { back(); return true; }
		return false;
	};

	// --- the filtered, sorted message list
	const visible = () => {
		const { X } = st, q = st.q.trim().toLowerCase(), node = st.node;
		const out = [];
		for (const m of X.msgs) {
			if (node && !m.senders.includes(node) && !m.signals.some((s) => s.receivers.includes(node))) continue;
			const hit = matchMsg(m, q); if (hit) out.push({ m, by: hit.by });
		}
		const k = st.sort, dir = st.dir, key = { name: (r) => r.m.name.toLowerCase(), id: (r) => (r.m.ext ? 2 ** 32 : 0) + r.m.id, dlc: (r) => r.m.dlc, sender: (r) => (r.m.senders[0] || '￿').toLowerCase(), cycle: (r) => r.m.cycle ?? Infinity, sigs: (r) => r.m.signals.length, pgn: (r) => X.j.get(r.m)?.pgn ?? Infinity, warn: (r) => -(X.warnBy.get(r.m) || 0) }[k];
		if (key) out.sort((a, b) => { const x = key(a), y = key(b); return x < y ? -dir : x > y ? dir : 0; });
		return out;
	};
	const COLS = () => {
		const j = st.X.anyExt;
		if (mode === 'split') return [['name', 'Message', 'minmax(120px, 2fr)'], ['id', 'ID', '108px'], ...(j ? [['pgn', 'PGN', '72px']] : []), ['dlc', 'DLC', '44px'], ['sender', 'Sender', 'minmax(64px, 1fr)'], ['sigs', 'Sig', '40px']];
		return [['name', 'Message', 'minmax(140px, 2fr)'], ['id', 'ID', '112px'], ['dec', 'Dec', '88px'], ...(j ? [['pgn', 'J1939', '150px']] : []), ['dlc', 'DLC', '48px'], ['sender', 'Sender', 'minmax(80px, 1fr)'], ['cycle', 'Cycle', '72px'], ['sigs', 'Signals', '64px'], ['warn', '', '28px']];
	};
	const cellText = (k, m) => {
		const j = st.X.j.get(m);
		switch (k) {
			case 'id': return hexId(m); // 8 hex digits = extended
			case 'dec': return String(m.id);
			case 'pgn': return j ? (mode === 'split' ? j.pgn.toString(16).toUpperCase() : `${j.pgn.toString(16).toUpperCase()} · P${j.pri} · SA ${j.sa.toString(16).toUpperCase().padStart(2, '0')}`) : '';
			case 'dlc': return String(m.dlc);
			case 'sender': return m.senders.join(', ');
			case 'cycle': return m.cycle ? `${m.cycle} ms` : '';
			case 'sigs': return String(m.signals.length);
			default: return '';
		}
	};
	const row = (r, i) => {
		const m = r.m, w = st.X.warnBy.get(m) || 0, on = st.sel === m;
		const el = h('div', { class: 'dbc-row' + (on ? ' on' : ''), role: 'option', 'aria-selected': String(on), id: `${uid}-r${i}`, style: `transform: translateY(${i * rh}px)`, 'data-i': i });
		if (mode === 'cards') {
			const j = st.X.j.get(m);
			el.append(h('div', { class: 'dbc-c1' }, h('b', null, m.name), h('span', { class: 'mono' }, hexId(m))),
				h('div', { class: 'dbc-c2' }, [m.senders.join(', ') || 'no sender', `${m.dlc} B`, m.cycle ? `${m.cycle} ms` : '', plural(m.signals.length, 'signal'), j && st.X.dbJ ? `PGN ${j.pgn.toString(16).toUpperCase()}` : ''].filter(Boolean).join(' · '), r.by ? h('em', null, ' · ' + r.by) : null, w ? h('span', { class: 'dbc-wn' }, icon('warn', 14), String(w)) : null));
			return el;
		}
		for (const [k] of COLS()) {
			if (k === 'name') el.append(h('span', { class: 'dbc-name' }, h('b', null, m.name), r.by ? h('em', null, r.by) : null));
			else if (k === 'warn') el.append(h('span', { class: 'dbc-wn', title: w ? plural(w, 'problem') : null }, w ? icon('warn', 14) : null));
			else el.append(h('span', { class: k === 'sender' ? '' : 'mono', title: k === 'pgn' && st.X.j.get(m) ? j1939Title(st.X.j.get(m)) : null }, cellText(k, m)));
		}
		return el;
	};
	const j1939Title = (j) => `PGN ${j.pgn} (0x${j.pgn.toString(16).toUpperCase()}) · priority ${j.pri} · source address ${j.sa}${j.da != null ? ` · destination ${j.da}` : ' · broadcast'}${st.X.dbJ ? '' : ' (if this is J1939)'}`;
	const paintRows = () => {
		if (!listSc || !winEl) return;
		const top = listSc.scrollTop, hgt = listSc.clientHeight || 600, a = Math.max(0, Math.floor(top / rh) - OVER), b = Math.min(list.length, Math.ceil((top + hgt) / rh) + OVER);
		const kids = []; for (let i = a; i < b; i++) kids.push(row(list[i], i));
		winEl.replaceChildren(...kids);
	};
	const selectAt = (i, { open = false, scroll = true } = {}) => {
		if (!list.length) return; i = Math.max(0, Math.min(list.length - 1, i)); const m = list[i].m;
		if (st.sel !== m) { st.sel = m; st.mux = null; st.sig = list[i].by && m.signals.some((s) => s.name === list[i].by) ? list[i].by : null; }
		if (open) st.drill = true;
		if (scroll && listSc) { const y = i * rh; if (y < listSc.scrollTop) listSc.scrollTop = y; else if (y + rh > listSc.scrollTop + listSc.clientHeight - rh) listSc.scrollTop = y - listSc.clientHeight + 2 * rh; }
		if (mode === 'split' || !open) { paintRows(); listSc?.setAttribute('aria-activedescendant', `${uid}-r${i}`); drawDetail(); }
		else drawMain();
	};
	const back = () => { st.drill = false; drawMain(); focusSel = true; };

	// --- whole view
	const setQ = (q) => { st.q = q; drawMain(); drawTabs(); };
	let qTimer = 0, tabsEl = null;
	const draw = () => {
		const { db, X } = st; if (!db) return;
		const top = h('div', { class: 'dbc-top' }, summary(db, X), bar());
		wrap.replaceChildren(top, msgPane);
		drawMain();
	};
	const pick = (name) => { const s = st.sel?.signals.find((x) => x.name === name); st.sig = st.sig === name ? null : name; drawDetail(); if (s) wrap.querySelector(`.dbc-sig[data-sig="${CSS.escape(name)}"]`)?.focus({ preventScroll: true }); };
	const goMsg = (m, sig = null) => { st.tab = 'messages'; st.sel = m; st.sig = sig; st.mux = null; st.drill = true; drawTabs(); drawMain(); const i = list.findIndex((r) => r.m === m); if (i >= 0 && listSc) listSc.scrollTop = Math.max(0, i * rh - listSc.clientHeight / 3); };
	const summary = (db, X) => {
		const sigs = X.msgs.reduce((a, m) => a + m.signals.length, 0), vals = X.msgs.reduce((a, m) => a + m.signals.filter((s) => s.values.length).length, 0) + db.valueTables.length;
		const bus = [];
		for (const [k, v] of Object.entries(db.attrs)) if (/baud|bitrate|speed/i.test(k) && v !== '' && v != null) bus.push([k, typeof v === 'number' && v >= 1000 ? `${fmt(v / 1000)} kbit/s` : String(v)]);
		if (db.bs) bus.push([db.format === 'dbc' ? 'BS_' : 'Bus speed', `${fmt(db.bs)} kbit/s`]);
		const tags = [['Format', db.format.toUpperCase()], ...(db.version ? [['Version', db.version]] : []), ...bus, ...['BusType', 'ProtocolType', 'DBName'].filter((k) => db.attrs[k]).map((k) => [k, String(db.attrs[k])]), ['Text', db.encoding || 'UTF-8']];
		const errs = db.warnings.filter((w) => w.level === 'error').length;
		return h('div', { class: 'dbc-sum' },
			h('div', { class: 'dbc-counts' }, h('b', null, plural(X.msgs.length, 'message')), ` · ${plural(sigs, 'signal')} · ${plural(X.nodeNames.length, 'node')} · ${plural(vals, 'value table')}`, db.envVars ? ` · ${plural(db.envVars, 'environment variable')}` : '',
				db.warnings.length ? h('button', { class: 'dbc-plink' + (errs ? ' bad' : ''), type: 'button', onclick: () => { st.tab = 'problems'; drawTabs(); drawMain(); } }, icon('warn', 14), plural(db.warnings.length, 'problem')) : h('span', { class: 'dbc-ok' }, ' · no problems found')),
			h('div', { class: 'dbc-tags' }, tags.map(([k, v]) => h('span', { class: 'dbc-tag' }, h('i', null, k), ' ', v)),
				X.nodeNames.length ? h('span', { class: 'dbc-tag nodes' }, h('i', null, 'Nodes'), ' ', X.nodeNames.slice(0, 12).join(', '), X.nodeNames.length > 12 ? ` +${X.nodeNames.length - 12}` : '') : null));
	};
	const TABS = [['messages', 'Messages'], ['nodes', 'Nodes'], ['values', 'Values'], ['decode', 'Decode'], ['problems', 'Problems']];
	const tabCount = (k) => { const q = st.q.trim().toLowerCase(); if (k === 'problems') return st.db.warnings.length; if (k === 'messages') return q || st.node ? visible().length : st.X.msgs.length; return null; };
	const drawTabs = () => { if (!tabsEl) return; for (const b of tabsEl.children) { const on = b.dataset.tab === st.tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; const n = tabCount(b.dataset.tab); b.querySelector('.n').textContent = n == null ? '' : fmt(n); } };
	const bar = () => {
		tabsEl = h('div', { class: 'dbc-tabs', role: 'tablist', 'aria-label': 'Views' }, TABS.map(([k, t]) => h('button', { class: 'dbc-tab', type: 'button', role: 'tab', 'data-tab': k, onclick: () => { st.tab = k; drawTabs(); drawMain(); } }, t, h('span', { class: 'n' }))));
		tabsEl.addEventListener('keydown', (e) => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); const i = TABS.findIndex(([k]) => k === st.tab), j = (i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length; st.tab = TABS[j][0]; drawTabs(); drawMain(); tabsEl.children[j].focus(); });
		const q = h('input', { class: 'dbcq', type: 'search', placeholder: 'Search messages, signals, comments, values', 'aria-label': 'Search the database', value: st.q, enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false' });
		q.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => setQ(q.value), st.X.msgs.length > 2000 ? 160 : 60); });
		q.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); clearTimeout(qTimer); if (q.value !== st.q) setQ(q.value); (wrap.querySelector('.dbc-list') || msgPane).focus(); } });
		const node = h('select', { class: 'dbc-sel', 'aria-label': 'Only messages a node sends or receives', onchange: (e) => { st.node = e.target.value; drawMain(); drawTabs(); } }, h('option', { value: '' }, 'All nodes'), st.X.nodeNames.map((n) => h('option', { value: n, selected: st.node === n }, n)));
		const menu = h('select', { class: 'dbc-sel copy', 'aria-label': 'Copy', onchange: (e) => { const v = e.target.value; e.target.value = ''; const ms = visible().map((r) => r.m), part = ms.length < st.X.msgs.length ? ' (the ones shown)' : '';
			if (v === 'msgs') copy(messagesCsv(ms, st.X), toast, `${plural(ms.length, 'message')} as CSV${part}`); if (v === 'sigs') copy(signalsCsv(ms), toast, `Signals of ${plural(ms.length, 'message')} as CSV${part}`); if (v === 'json') copy(dbJson(st.db, ms), toast, `${plural(ms.length, 'message')} as JSON${part}`); } },
			h('option', { value: '' }, 'Copy…'), h('option', { value: 'msgs' }, 'Messages as CSV'), h('option', { value: 'sigs' }, 'Signals as CSV'), h('option', { value: 'json' }, 'All as JSON'));
		queueMicrotask(drawTabs);
		return h('div', { class: 'dbc-bar' }, tabsEl, q, st.X.nodeNames.length ? node : null, menu);
	};
	const drawMain = () => {
		if (listSc && st.tab !== 'messages') st.top = Math.round(listSc.scrollTop); // leaving the list: its scroll comes back with it
		const { tab } = st; msgPane.className = 'dbc-main ' + tab + ' ' + mode + (st.drill ? ' drill' : '');
		wrap.dataset.mode = mode; wrap.classList.toggle('drilled', tab === 'messages' && mode !== 'split' && st.drill && Boolean(st.sel)); // a message opened over the list takes the whole box
		if (tab === 'messages') return drawMessages();
		listSc = winEl = null;
		msgPane.replaceChildren(tab === 'nodes' ? nodesTab() : tab === 'values' ? valuesTab() : tab === 'decode' ? decodeTab() : problemsTab());
	};
	const drawMessages = () => {
		list = visible();
		if (st.sel && !list.some((r) => r.m === st.sel) && mode === 'split') st.sel = null;
		if (!st.sel && mode === 'split' && list.length) st.sel = list[0].m;
		if (mode !== 'split' && st.drill && st.sel) { msgPane.replaceChildren(h('div', { class: 'dbc-detail' }, detail(st.sel))); listSc = winEl = null; queueMicrotask(() => msgPane.querySelector('.dbc-back')?.focus({ preventScroll: true })); return; }
		const cols = mode === 'cards' ? null : COLS(), tpl = cols?.map((c) => c[2]).join(' ');
		const head = cols ? h('div', { class: 'dbc-lh', style: `grid-template-columns: ${tpl}` }, cols.map(([k, t]) => {
			const sortK = k === 'dec' ? 'id' : k, on = st.sort === sortK && k !== 'dec';
			return h('button', { type: 'button', class: 'dbc-sh' + (on ? ' on' : ''), 'aria-sort': on ? (st.dir > 0 ? 'ascending' : 'descending') : 'none', title: t ? `Sort by ${t}` : 'Sort by problems', onclick: () => { if (st.sort === sortK) { if (st.dir > 0) st.dir = -1; else { st.sort = 'id'; st.dir = 1; } } else { st.sort = sortK; st.dir = 1; } drawMessages(); } }, t, on ? (st.dir > 0 ? ' ↑' : ' ↓') : '');
		})) : null;
		sizer = h('div', { class: 'dbc-sz', style: `height: ${list.length * rh}px` });
		winEl = h('div', { class: 'dbc-win', style: cols ? `--cols: ${tpl}` : null });
		listSc = h('div', { class: 'dbc-list' + (mode === 'cards' ? ' cards' : ''), tabindex: 0, role: 'listbox', 'aria-label': 'Messages', style: `--rh: ${rh}px` }, head, h('div', { class: 'dbc-lb' }, sizer, winEl));
		let tick = false; listSc.addEventListener('scroll', () => { if (tick) return; tick = true; requestAnimationFrame(() => { tick = false; paintRows(); }); }, { passive: true }); // one paint a frame
		listSc.addEventListener('click', (e) => { const r = e.target.closest('.dbc-row'); if (r) selectAt(+r.dataset.i, { open: true, scroll: false }); });
		listSc.addEventListener('keydown', listKeys);
		const empty = !list.length ? h('div', { class: 'dbc-empty' }, st.q || st.node ? 'No message matches.' : 'No messages in this file.') : null;
		const listBox = h('div', { class: 'dbc-lwrap' }, listSc, empty);
		if (mode === 'split') msgPane.replaceChildren(listBox, h('div', { class: 'dbc-detail', 'aria-live': 'polite' }, st.sel ? detail(st.sel) : h('div', { class: 'dbc-empty' }, 'Pick a message.')));
		else msgPane.replaceChildren(listBox);
		const keepTop = st.top; st.top = 0;
		requestAnimationFrame(() => {
			if (!listSc) return;
			const i = list.findIndex((r) => r.m === st.sel);
			if (keepTop) listSc.scrollTop = keepTop; else if (i >= 0 && (focusSel || mode === 'split')) { const y = i * rh; if (y < listSc.scrollTop || y > listSc.scrollTop + listSc.clientHeight - 2 * rh) listSc.scrollTop = Math.max(0, y - listSc.clientHeight / 3); }
			paintRows(); if (i >= 0) listSc.setAttribute('aria-activedescendant', `${uid}-r${i}`);
			if (focusSel) { focusSel = false; listSc.focus({ preventScroll: true }); }
		});
	};
	const listKeys = (e) => {
		if (e.altKey || e.ctrlKey || e.metaKey) return;
		const i = Math.max(0, list.findIndex((r) => r.m === st.sel)), page = Math.max(1, Math.floor((listSc.clientHeight - rh) / rh) - 1);
		const to = { ArrowDown: i + 1, ArrowUp: i - 1, PageDown: i + page, PageUp: i - page, Home: 0, End: list.length - 1 }[e.key];
		if (to != null) { e.preventDefault(); selectAt(st.sel ? to : 0); return; }
		if (e.key === 'Enter' && list.length) { e.preventDefault(); if (mode === 'split') wrap.querySelector('.dbc-detail .dbc-sigs')?.focus(); else selectAt(i, { open: true }); }
	};
	wrap.addEventListener('keydown', (e) => {
		if (e.key === '/' && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) { e.preventDefault(); wrap.querySelector('.dbcq')?.focus(); return; }
		if (((e.key === 'ArrowLeft' && e.altKey) || (e.key === 'Backspace' && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName))) && st.drill && mode !== 'split' && st.tab === 'messages') { e.preventDefault(); e.stopPropagation(); back(); }
	});

	// --- one message
	const drawDetail = () => { const box = msgPane.querySelector('.dbc-detail'); if (box && st.sel) box.replaceChildren(detail(st.sel)); };
	const detail = (m) => {
		const { X } = st, j = X.j.get(m), q = st.q.trim().toLowerCase();
		const muxer = m.signals.find((s) => s.multiplexor && !s.muxSignal);
		const muxVals = muxer ? [...new Set(m.signals.filter((s) => s.muxSignal === muxer.name).flatMap((s) => s.muxIds || []))].sort((a, b) => a - b) : [];
		if (st.mux != null && st.mux !== 'all' && !muxVals.includes(st.mux)) st.mux = null;
		const mv = st.mux ?? (muxVals.length ? muxVals[0] : 'all');
		const shown = m.signals.filter((s) => mv === 'all' || !s.muxSignal || s.muxSignal !== muxer?.name || s.muxIds?.includes(mv));
		const kv = [['ID', `${hexId(m)} · ${m.id}`], ['Frame', `${m.ext ? 'Extended 29-bit' : 'Standard 11-bit'}${m.fd ? ' · CAN FD' : ''}`], ['Length', `${m.dlc} byte${m.dlc === 1 ? '' : 's'}`], ['Sender', m.senders.join(', ') || 'none'], ['Cycle', m.cycle ? `${m.cycle} ms` : '—']];
		if (j) kv.push([X.dbJ ? 'J1939' : 'J1939?', `PGN ${j.pgn} (0x${j.pgn.toString(16).toUpperCase().padStart(4, '0')}) · priority ${j.pri} · SA ${j.sa} (0x${j.sa.toString(16).toUpperCase().padStart(2, '0')})${j.da != null ? ` · DA ${j.da}` : ''}`]);
		for (const k of ['GenMsgSendType', 'GenMsgDelayTime', 'GenMsgStartDelayTime']) if (m.attrs[k] != null && m.attrs[k] !== '') kv.push([k.replace(/^GenMsg/, ''), String(m.attrs[k])]);
		const extraAttrs = Object.entries(m.attrs).filter(([k]) => !/^(GenMsgCycleTime|GenMsgSendType|GenMsgDelayTime|GenMsgStartDelayTime|VFrameFormat|SystemMessageLongSymbol)$/.test(k));
		const head = h('div', { class: 'dbc-dh' },
			mode !== 'split' ? h('button', { class: 'dbc-back', type: 'button', onclick: back, title: 'Back to the messages (Esc)' }, icon('back', 16), 'Messages') : null,
			h('h3', null, m.name), h('div', { class: 'dbc-acts' },
				h('button', { class: 'dbc-btn', type: 'button', onclick: () => copy(JSON.stringify(msgJson(m), null, 2), toast, `${m.name} as JSON`) }, icon('copy', 16), 'JSON'),
				h('button', { class: 'dbc-btn', type: 'button', onclick: () => copy(signalsCsv([m]), toast, `${m.name}'s signals as CSV`) }, icon('copy', 16), 'CSV'),
				h('button', { class: 'dbc-btn', type: 'button', onclick: () => { st.decId = m.name; st.tab = 'decode'; drawTabs(); drawMain(); msgPane.querySelector('.dbc-hex')?.focus(); } }, 'Decode a frame'),
				m.line ? h('a', { class: 'dbc-btn ghost', href: srcHref(m.line), 'data-fp': `${d.path}:${m.line}`, title: 'Show this message in the source' }, `line ${m.line}`) : null));
		const meta = h('dl', { class: 'dbc-kv' }, kv.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
		const muxBar = muxVals.length ? h('div', { class: 'dbc-mux', role: 'group', 'aria-label': `Multiplexor ${muxer.name}` }, h('span', null, `${muxer.name} =`), [...muxVals.slice(0, 64).map((v) => [v, String(v)]), ['all', 'All']].map(([v, t]) => h('button', { type: 'button', class: 'dbc-chip', 'aria-pressed': String(mv === v), onclick: () => { st.mux = v; drawDetail(); } }, t)), muxVals.length > 64 ? h('span', null, `+${muxVals.length - 64}`) : null) : null;
		const grid = bitGrid(m, shown, { onPick: pick, sel: st.sig });
		grid.addEventListener('pointerover', (e) => hover(e.target.closest('[data-sig]')?.dataset.sig || null));
		grid.addEventListener('pointerleave', () => hover(null));
		const info = st.sig ? sigInfo(m, m.signals.find((s) => s.name === st.sig)) : null;
		return h('div', { class: 'dbc-msg' }, head, meta, m.comment ? h('p', { class: 'dbc-cm' }, m.comment) : null, h('div', { class: 'dbc-gwrap' }, muxBar, grid, info), sigTable(m, shown, q),
			extraAttrs.length ? h('details', { class: 'dbc-attrs' }, h('summary', null, plural(extraAttrs.length, 'other attribute')), h('dl', { class: 'dbc-kv' }, extraAttrs.map(([k, v]) => [h('dt', null, k), h('dd', null, String(v))]))) : null);
	};
	const hover = (name) => { for (const el of wrap.querySelectorAll('.dbc-detail .hov')) el.classList.remove('hov'); if (!name) return; for (const el of wrap.querySelectorAll(`.dbc-detail [data-sig="${CSS.escape(name)}"]`)) el.classList.add('hov'); };
	const sigInfo = (m, s) => s ? h('div', { class: 'dbc-si' }, h('b', null, s.name), ` · start ${s.start} · ${s.len} bit${s.len === 1 ? '' : 's'} · ${s.order === 'le' ? 'Intel (little-endian)' : 'Motorola (big-endian)'} · ${kind(s)}`, s.unit ? ` · ${s.unit}` : '', ` · raw × ${numText(s.factor)} + ${numText(s.offset)}`) : null;
	const SIGC = [['name', 'Signal'], ['start', 'Start'], ['len', 'Len'], ['order', 'Order'], ['type', 'Type'], ['factor', 'Factor'], ['offset', 'Offset'], ['range', 'Range'], ['unit', 'Unit'], ['receivers', 'Receivers'], ['values', 'Values'], ['mux', 'Mux'], ['comment', 'Comment']];
	let sigSort = { k: 'start', dir: 1 };
	const sigTable = (m, shown, q) => {
		const color = new Map(m.signals.map((s, i) => [s.name, (i % COLORS) + 1]));
		const key = { name: (s) => s.name.toLowerCase(), start: (s) => s.start, len: (s) => s.len, unit: (s) => s.unit, factor: (s) => s.factor }[sigSort.k];
		const rows = shown.slice(); if (key) rows.sort((a, b) => { const x = key(a), y = key(b); return x < y ? -sigSort.dir : x > y ? sigSort.dir : 0; });
		const cell = (k, s) => {
			switch (k) {
				case 'name': return h('td', { class: 'nm' }, h('span', { class: `dbc-dot c${color.get(s.name)}` }), s.name);
				case 'start': return h('td', { class: 'mono r' }, String(s.start));
				case 'len': return h('td', { class: 'mono r' }, String(s.len));
				case 'order': return h('td', null, s.order === 'le' ? 'Intel' : 'Motorola');
				case 'type': return h('td', null, kind(s));
				case 'factor': return h('td', { class: 'mono r' }, numText(s.factor));
				case 'offset': return h('td', { class: 'mono r' }, numText(s.offset));
				case 'range': return h('td', { class: 'mono' }, range(s));
				case 'unit': return h('td', null, s.unit);
				case 'receivers': return h('td', null, s.receivers.join(', '));
				case 'values': return h('td', null, s.values.length ? h('details', { class: 'dbc-vt' }, h('summary', null, s.values.length <= 2 ? s.values.map(([k, t]) => `${k} ${t}`).join(', ') : plural(s.values.length, 'value')), valueList(s.values)) : '');
				case 'mux': return h('td', { class: 'mono' }, muxMark(s));
				default: return h('td', { class: 'cm' }, s.comment || '');
			}
		};
		const tb = h('tbody', null, rows.map((s) => h('tr', { class: 'dbc-sig' + (st.sig === s.name ? ' on' : '') + (sigHit(s, q) ? ' hit' : ''), tabindex: -1, 'data-sig': s.name, onclick: (e) => { if (!e.target.closest('details')) pick(s.name); } }, SIGC.map(([k]) => cell(k, s)))));
		tb.addEventListener('pointerover', (e) => hover(e.target.closest('tr')?.dataset.sig || null));
		tb.addEventListener('pointerleave', () => hover(null));
		const tbl = h('table', { class: 'dbc-st' }, h('thead', null, h('tr', null, SIGC.map(([k, t]) => h('th', { class: key && sigSort.k === k ? 'on' : '' }, ['name', 'start', 'len', 'unit', 'factor'].includes(k) ? h('button', { type: 'button', onclick: () => { sigSort = sigSort.k === k ? { k, dir: -sigSort.dir } : { k, dir: 1 }; drawDetail(); } }, t, sigSort.k === k ? (sigSort.dir > 0 ? ' ↑' : ' ↓') : '') : t)))), tb);
		const box = h('div', { class: 'dbc-sigs', tabindex: 0, 'aria-label': `Signals of ${m.name}` }, tbl);
		box.addEventListener('keydown', (e) => {
			if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault();
			const trs = [...tb.children], i = trs.findIndex((r) => r.dataset.sig === st.sig), j = Math.max(0, Math.min(trs.length - 1, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)));
			if (trs[j]) { st.sig = trs[j].dataset.sig; drawDetail(); const r = msgPane.querySelector(`.dbc-sig[data-sig="${CSS.escape(st.sig)}"]`); r?.focus({ preventScroll: false }); }
		});
		return rows.length ? box : h('div', { class: 'dbc-empty' }, m.signals.length ? 'No signal for this multiplex value.' : 'This message has no signals.');
	};
	const valueList = (values) => h('table', { class: 'dbc-vl' }, h('tbody', null, values.slice(0, 2000).map(([k, t]) => h('tr', null, h('td', { class: 'mono r' }, numText(k)), h('td', { class: 'mono r mute' }, Number.isInteger(k) && k >= 0 ? '0x' + k.toString(16).toUpperCase() : ''), h('td', null, t)))));

	// --- other tabs
	const nodesTab = () => {
		const { X } = st, q = st.q.trim().toLowerCase();
		const names = X.nodeNames.filter((n) => !st.node || n === st.node).filter((n) => !q || n.toLowerCase().includes(q) || (X.sends.get(n) || []).some((m) => m.name.toLowerCase().includes(q)) || (X.recv.get(n) || []).some((m) => m.name.toLowerCase().includes(q)));
		const chips = (ms) => ms.length ? h('div', { class: 'dbc-chips' }, ms.slice(0, 400).map((m) => h('button', { type: 'button', class: 'dbc-chip' + (q && m.name.toLowerCase().includes(q) ? ' hit' : ''), title: hexId(m), onclick: () => goMsg(m) }, m.name)), ms.length > 400 ? h('span', null, `+${ms.length - 400}`) : null) : h('span', { class: 'mute' }, 'none');
		return h('div', { class: 'dbc-pane' }, names.length ? names.map((n) => { const node = st.db.nodes.find((x) => x.name === n), at = node ? Object.entries(node.attrs).filter(([k]) => k !== 'SystemNodeLongSymbol') : [];
			return h('section', { class: 'dbc-card' }, h('h4', null, n, node ? null : h('span', { class: 'mute' }, ' · not in the node list')), node?.comment ? h('p', { class: 'dbc-cm' }, node.comment) : null,
				h('div', { class: 'dbc-ln' }, h('i', null, `Sends ${fmt((X.sends.get(n) || []).length)}`), chips(X.sends.get(n) || [])), h('div', { class: 'dbc-ln' }, h('i', null, `Receives ${fmt((X.recv.get(n) || []).length)}`), chips(X.recv.get(n) || [])),
				at.length ? h('dl', { class: 'dbc-kv' }, at.map(([k, v]) => [h('dt', null, k), h('dd', null, String(v))])) : null); }) : h('div', { class: 'dbc-empty' }, 'No node matches.'));
	};
	const valuesTab = () => {
		const { X } = st, q = st.q.trim().toLowerCase(), groups = [];
		for (const t of st.db.valueTables) groups.push({ title: t.name, sub: 'value table', values: t.values });
		for (const m of X.msgs) for (const s of m.signals) if (s.values.length) groups.push({ title: s.name, sub: m.name, values: s.values, m, s });
		const shown = groups.filter((g) => !q || g.title.toLowerCase().includes(q) || g.sub.toLowerCase().includes(q) || g.values.some(([, t]) => t.toLowerCase().includes(q)));
		const LIM = 300;
		return h('div', { class: 'dbc-pane' }, shown.length ? shown.slice(0, LIM).map((g) => h('details', { class: 'dbc-card vt', open: Boolean(q) || shown.length <= 12 },
			h('summary', null, h('b', null, g.title), h('span', { class: 'mute' }, ` · ${g.sub} · ${plural(g.values.length, 'value')}`), g.m ? h('button', { type: 'button', class: 'dbc-btn ghost sm', onclick: (e) => { e.preventDefault(); goMsg(g.m, g.s.name); } }, 'Open') : null),
			valueList(q ? g.values.filter(([k, t]) => t.toLowerCase().includes(q) || g.title.toLowerCase().includes(q) || g.sub.toLowerCase().includes(q) || String(k) === q) : g.values))) : h('div', { class: 'dbc-empty' }, groups.length ? 'No value table matches.' : 'No value tables in this file.'),
			shown.length > LIM ? h('div', { class: 'dbc-empty' }, `${fmt(shown.length - LIM)} more: search to narrow them.`) : null);
	};
	const problemsTab = () => {
		const q = st.q.trim().toLowerCase(), order = { error: 0, warn: 1, info: 2 };
		const ws = st.db.warnings.filter((w) => !q || w.msg.toLowerCase().includes(q)).slice().sort((a, b) => order[a.level] - order[b.level] || (a.line || 0) - (b.line || 0));
		const label = { error: 'Error', warn: 'Warning', info: 'Note' };
		return h('div', { class: 'dbc-pane' }, ws.length ? h('ul', { class: 'dbc-probs' }, ws.map((w) => { const m = w.mi != null ? st.db.messages[w.mi] : null;
			return h('li', { class: w.level }, h('span', { class: 'lv' }, icon('warn', 14), label[w.level]), h('span', { class: 'tx' }, w.msg), m && !m.pseudo ? h('button', { type: 'button', class: 'dbc-btn ghost sm', onclick: () => goMsg(m, w.sig) }, 'Open') : null, w.line ? h('a', { class: 'dbc-btn ghost sm', href: srcHref(w.line), 'data-fp': `${d.path}:${w.line}` }, `line ${w.line}`) : null); }))
			: h('div', { class: 'dbc-empty' }, st.db.warnings.length ? 'No problem matches.' : 'No problems found: no overlapping signals, nothing past a frame\'s length, no duplicate IDs or names, every message has a sender.'),
			st.db.warnings.length >= 5000 ? h('div', { class: 'dbc-empty' }, 'Only the first 5,000 are listed.') : null);
	};
	const findMsg = (idText) => {
		const t = idText.trim(); if (!t) return null;
		const byName = st.X.msgs.find((m) => m.name === t) || st.X.msgs.find((m) => m.name.toLowerCase() === t.toLowerCase()); if (byName) return { m: byName };
		const p = parseId(t); if (!p) return { err: 'Not a message name or an ID (like 0x123, 18FEF100 or 291).' };
		const exact = st.X.msgs.find((m) => m.id === p.id && m.ext === p.ext) || st.X.msgs.find((m) => m.id === p.id); if (exact) return { m: exact };
		if (/^\d+$/.test(t)) { const hx = parseId(t + 'h'), m = hx && (st.X.msgs.find((x) => x.id === hx.id && x.ext === hx.ext) || st.X.msgs.find((x) => x.id === hx.id)); if (m) return { m, note: `${t} read as hex (0x${t}): no message has the decimal ID ${t}` }; }
		if (p.ext) { const pg = j1939(p.id).pgn, m = st.X.msgs.find((x) => x.ext && st.X.j.get(x)?.pgn === pg); if (m) return { m, note: `matched by J1939 PGN ${pg} (0x${pg.toString(16).toUpperCase()}): the priority and source address differ` }; }
		return { err: `No message with ID 0x${p.id.toString(16).toUpperCase()} (${p.id}).` };
	};
	const decodeTab = () => {
		const idIn = h('input', { class: 'dbcin', list: `${uid}-ids`, placeholder: 'Message name or ID: 0x123, 18FEF100', 'aria-label': 'Message name or CAN ID', value: st.decId, autocomplete: 'off', spellcheck: 'false' });
		const hexIn = h('textarea', { class: 'dbcin dbc-hex', rows: 2, placeholder: 'Data as hex: 11 22 33 44 55 66 77 88, or a candump line 123#1122334455667788', 'aria-label': 'Frame data as hex', spellcheck: 'false' }); hexIn.value = st.decHex;
		const ids = h('datalist', { id: `${uid}-ids` }, st.X.msgs.slice(0, 3000).map((m) => h('option', { value: m.name }, hexId(m))));
		const out = h('div', { class: 'dbc-dout', 'aria-live': 'polite' }), put = (...kids) => out.replaceChildren(...kids.filter(Boolean)); // (replaceChildren writes a null as text)
		const run = () => {
			st.decId = idIn.value; st.decHex = hexIn.value;
			let idT = idIn.value, hexT = hexIn.value;
			const dump = /(?:^|\s)([0-9a-f]{1,8})#(R|[0-9a-f.]*)\s*$/i.exec(hexT.trim()) || /(?:^|\s)([0-9a-f]{1,8})##[0-9a-f]([0-9a-f.]*)\s*$/i.exec(hexT.trim());
			if (dump) { idT = '0x' + dump[1]; hexT = dump[2] === 'R' ? '' : dump[2].replace(/\./g, ''); } // candump: the ID is hex, 8 digits = extended
			if (!idT.trim() && !hexT.trim()) { out.replaceChildren(h('div', { class: 'dbc-empty' }, 'Type a message and its data: it is decoded here, nothing leaves this device.')); return; }
			const f = findMsg(idT); if (!f || f.err) { out.replaceChildren(h('div', { class: 'dbc-empty bad' }, f?.err || 'Which message? Type its name or ID.')); return; }
			const bytes = parseHex(hexT); if (!bytes) { out.replaceChildren(h('div', { class: 'dbc-empty bad' }, 'The data is not hex (two digits a byte, spaces optional).')); return; }
			const m = f.m, res = decode(m, bytes), notes = [];
			if (f.note) notes.push(f.note);
			if (bytes.length < m.dlc) notes.push(`${bytes.length} of ${m.dlc} bytes given: signals past them are missing`); else if (bytes.length > m.dlc) notes.push(`${bytes.length} bytes given, ${m.name} has ${m.dlc}: the extra ones are ignored`);
			const rows = res.map((r, i) => ({ ...r, sig: m.signals[i] })); // decode answers in signal order
			const phys = (r) => (r.missing ? 'missing' : !r.active ? '' : numText(r.phys));
			const text = () => csvRows([['Signal', 'Raw', 'Physical', 'Unit', 'Meaning', 'In this frame'], ...rows.map((r) => [r.name, r.raw, r.missing ? '' : numText(r.phys), r.unit, r.text || '', r.active && !r.missing ? 'yes' : 'no'])]);
			const json = () => JSON.stringify({ message: m.name, id: hexId(m), data: [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' '), signals: Object.fromEntries(rows.filter((r) => r.active && !r.missing).map((r) => [r.name, { raw: r.raw, value: r.phys, unit: r.unit || undefined, meaning: r.text || undefined }])) }, null, 2);
			const shown = m.signals.filter((s, i) => res[i].active);
			put(h('div', { class: 'dbc-dh' }, h('h3', null, m.name), h('span', { class: 'mono mute' }, `${hexId(m)} · ${[...bytes].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}`),
				h('div', { class: 'dbc-acts' }, h('button', { class: 'dbc-btn', type: 'button', onclick: () => copy(json(), toast, 'Decoded frame as JSON') }, icon('copy', 16), 'JSON'), h('button', { class: 'dbc-btn', type: 'button', onclick: () => copy(text(), toast, 'Decoded frame as CSV') }, icon('copy', 16), 'CSV'), h('button', { class: 'dbc-btn ghost', type: 'button', onclick: () => goMsg(m) }, 'Open message'))),
				notes.length ? h('div', { class: 'dbc-note' }, notes.join(' · ')) : null,
				h('div', { class: 'dbc-gwrap' }, bitGrid(m, shown, { bytes })),
				h('div', { class: 'dbc-sigs' }, h('table', { class: 'dbc-st dec' }, h('thead', null, h('tr', null, ['Signal', 'Raw', 'Value', 'Unit', 'Meaning'].map((t) => h('th', null, t)))),
					h('tbody', null, rows.map((r) => h('tr', { class: r.active && !r.missing ? '' : 'off' }, h('td', { class: 'nm' }, r.name), h('td', { class: 'mono r' }, r.active ? r.raw : ''), h('td', { class: 'mono r' }, r.active ? phys(r) : 'not in this frame'), h('td', null, r.unit), h('td', null, r.text || '')))))));
		};
		let t = 0; const soon = () => { clearTimeout(t); t = setTimeout(run, 120); };
		idIn.addEventListener('input', soon); hexIn.addEventListener('input', soon);
		hexIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run(); } });
		queueMicrotask(run);
		return h('div', { class: 'dbc-pane dbc-decode' }, h('div', { class: 'dbc-dform' }, h('label', null, h('i', null, 'Message'), idIn), h('label', null, h('i', null, 'Data'), hexIn), ids), out);
	};
	return wrap;
}

/* ---------- the inline preview (replies, the Markdown viewer's inline previews) ---------- */
export async function dbcInline(d, { fileUrl }) {
	if (d.size > INLINE_MAX) return h('div', { class: 'sub' }, `A CAN database of ${size(d.size)}: open it to read it.`);
	const [db] = await Promise.all([readDb(fileUrl(d.path, { raw: true, v: d.mtime })), css()]);
	const X = index(db), N = 12, sigs = X.msgs.reduce((a, m) => a + m.signals.length, 0);
	const ms = X.msgs.slice().sort((a, b) => (a.ext - b.ext) || a.id - b.id);
	return h('div', { class: 'dbcinl' }, h('div', { class: 'dbc-counts' }, h('b', null, plural(X.msgs.length, 'message')), ` · ${plural(sigs, 'signal')} · ${plural(X.nodeNames.length, 'node')}`, db.warnings.length ? ` · ${plural(db.warnings.length, 'problem')}` : ''),
		h('table', { class: 'dbc-st' }, h('thead', null, h('tr', null, ['Message', 'ID', 'DLC', 'Sender', 'Signals'].map((t) => h('th', null, t)))),
			h('tbody', null, ms.slice(0, N).map((m) => h('tr', null, h('td', { class: 'nm' }, m.name), h('td', { class: 'mono' }, hexId(m)), h('td', { class: 'mono r' }, String(m.dlc)), h('td', null, m.senders.join(', ')), h('td', { class: 'mono r' }, String(m.signals.length)))))),
		ms.length > N ? h('div', { class: 'sub' }, `${N} of ${fmt(ms.length)} messages`) : null);
}

// the Source view of a Windows-1252 file: the server sends text as UTF-8, so its °, µ and umlauts come as U+FFFD; read the bytes again
export async function fixSource(pre, d, fileUrl) {
	const r = await fetch(fileUrl(d.path, { raw: true, v: d.mtime })); if (!r.ok) return;
	const { text, encoding } = decodeText(await r.arrayBuffer());
	if (encoding !== 'UTF-8' && pre.isConnected) { pre.textContent = text; pre.classList.remove('hl'); }
}
