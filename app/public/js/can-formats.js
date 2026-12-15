/* CAN databases (Ben, 2026-12-11): readers for Kayak KCD, PEAK PCAN SYM and AUTOSAR ARXML that fill the same model as js/dbc-parse.js
   (see its header for the model). Pure: no DOM, no fetch, nothing at load; it runs in js/dbc-worker.js and in Node tests.
   Start bits are DBC numbering (Intel = LSB, Motorola = MSB in the sawtooth), checked against cantools (test/fixtures/can/golden.json).
   A malformed file never throws: what could not be read goes to `errors`, the rest of the model is still returned. */

const model = (format) => ({ format, version: '', encoding: '', nodes: [], attrs: {}, attrDefs: [], valueTables: [], envVars: 0, bs: null, errors: [], warnings: [], messages: [] });
const mkSig = (o) => ({ name: '', start: 0, len: 1, order: 'le', signed: false, float: 0, factor: 1, offset: 0, min: null, max: null, unit: '', receivers: [], multiplexor: false, muxIds: null, muxSignal: null, values: [], comment: '', attrs: {}, line: null, ...o });
const mkMsg = (o) => ({ name: '', id: 0, ext: false, fd: false, dlc: 0, senders: [], cycle: null, comment: '', attrs: {}, line: null, pseudo: false, signals: [], ...o });
const sawtooth = (s) => 8 * (s >> 3) + (7 - (s & 7)); // Motorola start bit <-> linear bit (its own inverse)
const fail = (db, line, e) => db.errors.push({ line: line ?? null, msg: e instanceof Error ? e.message : String(e) });
const guard = (db, fn) => { try { fn(); } catch (e) { fail(db, null, e); } return db; }; // never throw
const addNode = (db, name, comment = '') => { if (name && !db.nodes.some((n) => n.name === name)) db.nodes.push({ name, comment, attrs: {} }); };

// ---- XML: elements { t: tag without prefix, a: attributes, c: children, x: text, l: line, up: parent } ----
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const chr = (n) => { try { return String.fromCodePoint(n); } catch { return ''; } };
const unent = (s) => (s.indexOf('&') < 0 ? s : s.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(\w+));/g, (m, d, h, n) => (d ? chr(+d) : h ? chr(parseInt(h, 16)) : ENT[n] ?? m)));
const local = (s) => { const i = s.indexOf(':'); return i < 0 ? s : s.slice(i + 1); };
// comment | CDATA | processing instruction | DOCTYPE | close tag | open tag with attributes
const TAG = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\][^>]*)?>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseXml(src, errors) {
	const top = { t: '#', a: {}, c: [], x: '', l: 1, up: null };
	let cur = top, pos = 0, line = 1;
	const nl = (a, b) => { for (let i = src.indexOf('\n', a); i >= 0 && i < b; i = src.indexOf('\n', i + 1)) line++; };
	const done = (el) => { if (el.c.length && el.x && !/\S/.test(el.x)) el.x = ''; };
	TAG.lastIndex = 0;
	for (let m; (m = TAG.exec(src));) {
		if (m.index > pos) { if (cur !== top) cur.x += unent(src.slice(pos, m.index)); nl(pos, m.index); }
		const start = line; nl(m.index, TAG.lastIndex); pos = TAG.lastIndex;
		if (m[1] !== undefined) { if (cur !== top) cur.x += m[1]; }
		else if (m[2] !== undefined) {
			const n = local(m[2]); let e = cur; while (e !== top && e.t !== n) e = e.up;
			if (e === top) { errors.push({ line: start, msg: `unexpected </${n}>` }); continue; }
			for (; cur !== e; cur = cur.up) { errors.push({ line: cur.l, msg: `<${cur.t}> is not closed` }); done(cur); }
			done(cur); cur = cur.up;
		} else if (m[3] !== undefined) {
			const el = { t: local(m[3]), a: {}, c: [], x: '', l: start, up: cur };
			if (m[4]) for (let a; (a = ATTR.exec(m[4]));) el.a[local(a[1])] = unent(a[2] ?? a[3]);
			ATTR.lastIndex = 0; cur.c.push(el);
			if (!m[5]) cur = el;
		}
	}
	for (; cur !== top; cur = cur.up) errors.push({ line: cur.l, msg: `<${cur.t}> is not closed` });
	if (!top.c.length) errors.push({ line: null, msg: 'no XML element found' });
	return top.c[0] || null;
}
const text = (el) => { let s = el.x; for (const k of el.c) s += text(k); return s; }; // all text, like ElementTree's itertext
const child = (el, t) => el.c.find((k) => k.t === t);
const kids = (el, t) => el.c.filter((k) => k.t === t);
const tx0 = (el, t) => { const k = child(el, t); return k ? k.x.trim() : null; };
const num = (s) => { const v = Number(String(s ?? '').trim()); return s == null || String(s).trim() === '' || Number.isNaN(v) ? null : v; };

// ---- KCD ----
export function parseKcd(src) {
	const db = model('kcd');
	return guard(db, () => {
		const root = parseXml(String(src), db.errors);
		if (!root) return;
		if (root.t !== 'NetworkDefinition') { fail(db, root.l, `expected a NetworkDefinition element but found <${root.t}>`); return; }
		const ids = new Map();
		for (const n of kids(root, 'Node')) { ids.set(n.a.id, n.a.name); addNode(db, n.a.name); }
		const doc = child(root, 'Document');
		if (doc) { db.version = doc.a.version || ''; const c = doc.x.trim(); if (c) db.comment = c; }
		const refs = (el, tag) => { const p = child(el, tag); return p ? kids(p, 'NodeRef').map((r) => ids.get(r.a.id)).filter(Boolean) : []; };
		const sigOf = (el, extra) => {
			const o = el.a.endianess === 'big' ? 'be' : 'le', off = Number(el.a.offset);
			const s = mkSig({ name: el.a.name ?? '', start: o === 'be' ? sawtooth(off) : off, len: el.a.length == null ? 1 : Number(el.a.length), order: o, receivers: refs(el, 'Consumer'), line: el.l, ...extra });
			if (Number.isNaN(off)) { fail(db, el.l, `signal ${s.name}: missing or bad offset`); return null; }
			const v = child(el, 'Value');
			if (v) {
				const a = v.a; if (a.min != null) s.min = num(a.min); if (a.max != null) s.max = num(a.max);
				if (a.slope != null) s.factor = num(a.slope) ?? 1; if (a.intercept != null) s.offset = num(a.intercept) ?? 0; if (a.unit != null) s.unit = a.unit;
				s.signed = a.type === 'signed'; s.float = a.type === 'single' ? 32 : a.type === 'double' ? 64 : 0;
			}
			const notes = child(el, 'Notes'); if (notes) s.comment = text(notes);
			const ls = child(el, 'LabelSet'); if (ls) for (const l of kids(ls, 'Label')) s.values.push([Number(l.a.value), l.a.name ?? '']);
			return s;
		};
		for (const bus of kids(root, 'Bus')) {
			if (bus.a.baudrate != null && db.bs == null && num(bus.a.baudrate)) db.bs = num(bus.a.baudrate) / 1000;
			for (const me of kids(bus, 'Message')) {
				const id = Number(me.a.id);
				if (me.a.id == null || Number.isNaN(id)) { fail(db, me.l, `message ${me.a.name ?? ''}: missing or bad id`); continue; }
				const m = mkMsg({ name: me.a.name ?? '', id, ext: me.a.format === 'extended', cycle: me.a.interval != null ? num(me.a.interval) : null, senders: refs(me, 'Producer'), line: me.l });
				const notes = child(me, 'Notes'); if (notes) m.comment = text(notes);
				for (const mux of kids(me, 'Multiplex')) {
					const ms = sigOf(mux, { multiplexor: true }); if (!ms) continue;
					m.signals.push(ms);
					for (const g of kids(mux, 'MuxGroup')) for (const se of kids(g, 'Signal')) { const s = sigOf(se, { muxIds: [Number(g.a.count)], muxSignal: ms.name }); if (s) m.signals.push(s); }
				}
				for (const se of kids(me, 'Signal')) { const s = sigOf(se, {}); if (s) m.signals.push(s); }
				if (me.a.length == null || me.a.length === 'auto') m.dlc = m.signals.length ? (Math.max(...m.signals.map((s) => (s.order === 'be' ? sawtooth(s.start) : s.start) + s.len)) + 7) >> 3 : 0;
				else m.dlc = Number(me.a.length) || 0;
				db.messages.push(m);
			}
		}
	});
}

// ---- SYM (PEAK Symbol Editor) ----
const SYM_ATTR = /\/(u|f|o|min|max|spn|d|ln|e|p):(?:"((?:\\"|[^"])*)"|(\S+))/g;
const SYM_NAME = '(?:"((?:\\\\"|[^"])*)"|(\\S+))';
const hexOrDec = (s) => (/h$/i.test(s) ? parseInt(s.slice(0, -1), 16) : Number(s));

function splitComment(raw) { // code before a // outside quotes, and the comment (cantools drops the first character after //)
	let q = false;
	for (let i = 0; i < raw.length; i++) {
		const c = raw[i];
		if (c === '"' && raw[i - 1] !== '\\') q = !q;
		else if (!q && c === '/' && raw[i + 1] === '/') return { code: raw.slice(0, i).trim(), comment: raw.slice(i + 3).replace(/[\r\n]+$/, '') };
	}
	return { code: raw.trim(), comment: '' };
}

export function parseSym(src) {
	const db = model('sym');
	return guard(db, () => {
		const lines = String(src).split('\n'), enums = new Map(), defs = new Map(), blocks = [];
		let section = '', block = null, acc = null, sawVersion = false;
		const attrsOf = (rest) => { const a = {}; const left = rest.replace(SYM_ATTR, (m, k, q, w) => { a[k] = q ?? w; return ' '; }); return { a, left }; };
		const enumDone = (a) => { // an Enum=name(...) body is complete when its parenthesis closes outside quotes
			let q = false; for (let i = 0; i < a.text.length; i++) { const c = a.text[i]; if (c === '"' && a.text[i - 1] !== '\\') q = !q; else if (!q && c === ')') return i; }
			return -1;
		};
		const finishEnum = (a, end) => {
			const vals = [], re = /(-?[0-9A-Fa-f.]+h?)\s*=\s*"((?:\\"|[^"])*)"/g; let m;
			while ((m = re.exec(a.text.slice(0, end)))) vals.push([hexOrDec(m[1]), m[2].replace(/\\"/g, '"')]);
			enums.set(a.name, vals);
		};
		const sigType = (name, type, lenTok, line) => { // -> { len, signed, float, min, max, enumName } or null
			const l = lenTok == null ? null : Number(lenTok), r = { len: l, signed: false, float: 0, min: null, max: null, enumName: null };
			if (type === 'float') { r.float = 32; r.len = 32; } else if (type === 'double') { r.float = 64; r.len = 64; }
			else if (type === 'bit') { r.len = 1; r.min = 0; r.max = 1; } else if (type === 'char') r.len = 8;
			else { r.signed = type === 'signed'; if (!['signed', 'unsigned', 'string', 'raw'].includes(type)) { r.enumName = type; if (!enums.has(type)) fail(db, line, `Enum '${type}' is not defined`); } }
			if (r.len == null || Number.isNaN(r.len)) { fail(db, line, `missing length of signal '${name}'`); return null; }
			return r;
		};
		const build = (name, type, lenTok, a, comment, start, be, line) => {
			const t = sigType(name, type, lenTok, line); if (!t) return null;
			const en = a.e ?? t.enumName;
			return mkSig({ name, start: be ? sawtooth(start) : start, len: t.len, order: be ? 'be' : 'le', signed: t.signed, float: t.float, factor: a.f != null ? Number(a.f) : 1, offset: a.o != null ? Number(a.o) : 0,
				min: a.min != null ? Number(a.min) : t.min, max: a.max != null ? Number(a.max) : t.max, unit: a.u ?? '', values: en && enums.has(en) ? enums.get(en).map((v) => v.slice()) : [], comment, line });
		};
		for (let i = 0; i < lines.length; i++) {
			const ln = i + 1, { code, comment } = splitComment(lines[i].replace(/\r$/, ''));
			if (!code) continue;
			if (acc) { acc.text += ' ' + code; const e = enumDone(acc); if (e >= 0) { finishEnum(acc, e); acc = null; } continue; }
			let m;
			if (!sawVersion && (m = /^FormatVersion\s*=\s*(\S+)/.exec(code))) { db.version = m[1]; sawVersion = true; continue; }
			if ((m = /^Title\s*=\s*"?(.*?)"?$/.exec(code))) { db.attrs.Title = m[1]; continue; }
			if ((m = /^\{(ENUMS|SIGNALS|SEND|RECEIVE|SENDRECEIVE)\}$/.exec(code))) { section = m[1]; block = null; continue; }
			try {
				if (section === 'ENUMS') {
					if ((m = /^Enum\s*=\s*(\S+?)\s*\((.*)$/.exec(code))) { acc = { name: m[1], text: m[2] }; const e = enumDone(acc); if (e >= 0) { finishEnum(acc, e); acc = null; } }
				} else if (section === 'SIGNALS') {
					if ((m = new RegExp(`^Sig\\s*=\\s*${SYM_NAME}\\s+(\\S+)(?:\\s+(\\d+))?(.*)$`).exec(code))) {
						const { a, left } = attrsOf(m[5]); defs.set(m[1] ?? m[2], { type: m[3], len: m[4], a, be: /(^|\s)-m(\s|$)/.test(left), comment, line: ln });
					}
				} else if (section) {
					if ((m = /^\[\s*(?:"((?:\\"|[^"])*)"|([^\]]*?))\s*\]$/.exec(code))) { block = { section, name: m[1] ?? m[2], line: ln, items: [], idv: null, len: null, cycle: null, type: 'standard', mux: null, comment: '' }; blocks.push(block); continue; }
					if (!block) continue;
					if ((m = /^ID\s*=\s*([0-9A-Fa-f]+h)(?:\s*-\s*([0-9A-Fa-f]+h))?/.exec(code))) { block.idv = [m[1], m[2] ?? m[1]]; block.comment = comment; }
					else if ((m = /^Len\s*=\s*(\d+)/.exec(code))) block.len = Number(m[1]);
					else if ((m = /^CycleTime\s*=\s*(\d+)/.exec(code))) block.cycle = Number(m[1]);
					else if ((m = /^Type\s*=\s*(\S+)/.exec(code))) block.type = m[1].toLowerCase();
					else if ((m = new RegExp(`^Mux\\s*=\\s*${SYM_NAME}\\s+(\\d+)\\s*,\\s*(\\d+)\\s+(-?\\w+)(.*)$`).exec(code))) block.mux = { name: m[1] ?? m[2], start: Number(m[3]), len: Number(m[4]), id: hexOrDec(m[5]), be: /(^|\s)-m(\s|$)/.test(m[6]), comment, line: ln };
					else if ((m = new RegExp(`^Sig\\s*=\\s*${SYM_NAME}\\s+(\\d+)`).exec(code))) block.items.push({ kind: 'Sig', name: m[1] ?? m[2], start: Number(m[3]), line: ln });
					else if ((m = new RegExp(`^Var\\s*=\\s*${SYM_NAME}\\s+(\\S+)\\s+(\\d+)\\s*,\\s*(\\d+)(.*)$`).exec(code))) {
						const { a, left } = attrsOf(m[6]); block.items.push({ kind: 'Var', name: m[1] ?? m[2], type: m[3], start: Number(m[4]), len: m[5], a, be: /(^|\s)-m(\s|$)/.test(left), comment, line: ln });
					}
				}
			} catch (e) { fail(db, ln, e); }
		}
		const itemSig = (it, muxSignal, ids) => {
			let s;
			if (it.kind === 'Var') s = build(it.name, it.type, it.len, it.a, it.comment, it.start, it.be, it.line);
			else {
				const d = defs.get(it.name);
				if (!d) { fail(db, it.line, `Signal '${it.name}' is not defined`); return null; }
				s = build(it.name, d.type, d.len, d.a, d.comment, it.start, d.be, it.line);
			}
			if (s && muxSignal) { s.muxSignal = muxSignal; s.muxIds = [ids]; }
			return s;
		};
		for (const b of blocks) {
			if (!b.idv) continue;
			try {
				const ext = b.idv[0].length === 9 || b.type === 'extended' || b.type === 'fdextended', fd = b.type === 'fdstandard' || b.type === 'fdextended';
				const lo = parseInt(b.idv[0].slice(0, -1), 16), hi = parseInt(b.idv[1].slice(0, -1), 16);
				const conts = b.mux ? blocks.filter((o) => o !== b && o.name === b.name && !o.idv) : [];
				let dlc = b.len ?? 8; for (const o of conts) if (o.len != null) dlc = Math.max(dlc, o.len);
				const senders = b.section === 'SEND' ? ['ECU'] : b.section === 'RECEIVE' ? ['Peripherals'] : ['ECU', 'Peripherals'];
				for (let id = lo; id <= hi && id - lo < 4096; id++) {
					const m = mkMsg({ name: b.name, id, ext, fd, dlc, senders: senders.slice(), cycle: b.cycle, comment: b.comment, line: b.line });
					if (b.mux) {
						const x = b.mux; m.signals.push(mkSig({ name: x.name, start: x.be ? sawtooth(x.start) : x.start, len: x.len, order: x.be ? 'be' : 'le', multiplexor: true, comment: x.comment, line: x.line }));
						for (const blk of [b, ...conts]) {
							if (!blk.mux) { fail(db, blk.line, `Missing Mux entry in a definition of the multiplexed message '${b.name}'`); continue; }
							for (const it of blk.items) { const s = itemSig(it, x.name, blk.mux.id); if (s) m.signals.push(s); }
						}
					} else for (const it of b.items) { const s = itemSig(it, null); if (s) m.signals.push(s); }
					db.messages.push(m);
				}
			} catch (e) { fail(db, b.line, e); }
		}
		if (!sawVersion) fail(db, 1, 'no FormatVersion line (not a SYM file?)');
	});
}

// ---- ARXML ----
// AUTOSAR number text: true/false, 0x.., 0b.., leading-0 octal, plain or float; NaN when it is none of these
function an(s) {
	const t = String(s ?? '').trim().toLowerCase();
	if (!t) return 0; if (t === 'true') return 1; if (t === 'false') return 0;
	if (/^0[0-7]+$/.test(t)) return parseInt(t, 8);
	return /^[-+]?(0x[0-9a-f]+|0b[01]+|0o[0-7]+|(\d+\.?\d*|\.\d+)(e[-+]?\d+)?)$/.test(t) ? Number(t) : NaN;
}

export function parseArxml(src) {
	const db = model('arxml');
	return guard(db, () => {
		const root = parseXml(String(src), db.errors);
		if (!root) return;
		if (root.t !== 'AUTOSAR') { fail(db, root.l, `expected an AUTOSAR element but found <${root.t}>`); return; }
		const ns = root.a.xmlns || '', sl = (root.a.schemaLocation || '').match(/AUTOSAR_(?:00)?(\d+)-(\d+)-(\d+)/);
		const v4 = !/autosar\.org\/3/.test(ns) && !/^\s*3/.test((ns.match(/autosar\.org\/([\d.]+)\./) || [])[1] || '');
		db.version = sl ? `${+sl[1]}.${+sl[2]}.${+sl[3]}` : (ns.match(/r(4[\d.]*)$|org\/(3[\d.]*)$/) || []).slice(1).find(Boolean) || '';
		// index every element with a SHORT-NAME by its absolute path
		const paths = new Map(), bases = new Map(); // bases: package path -> { name or '' for the default: package it points at }
		for (const st = [[root, '', '']]; st.length;) {
			const [el, p, pk] = st.pop(); const sn = child(el, 'SHORT-NAME'); let ep = p, np = pk;
			if (sn) { ep = `${p}/${sn.x.trim()}`; if (paths.has(ep)) fail(db, el.l, `multiple elements with path '${ep}'`); else paths.set(ep, el); }
			el.p = ep; if (el.t === 'AR-PACKAGE') np = ep;
			if (el.t === 'REFERENCE-BASE') {
				const lab = tx0(el, 'SHORT-LABEL'), tgt = tx0(el, 'PACKAGE-REF'), b = bases.get(pk) || bases.set(pk, {}).get(pk);
				if (lab && tgt) { b[lab] = tgt; if (/^true$/i.test(tx0(el, 'IS-DEFAULT') || '')) b[''] = tgt; }
			}
			for (let i = el.c.length - 1; i >= 0; i--) st.push([el.c[i], ep, np]);
		}
		const deref = (r) => {
			let path = r.x.trim();
			if (!path.startsWith('/')) { // relative: the nearest package with a reference base of that name (or a default one)
				let base = null;
				for (let e = r.up; e && !base; e = e.up) if (e.t === 'AR-PACKAGE') base = bases.get(e.p)?.[r.a.BASE ?? ''] ?? null;
				if (!base) return null; path = `${base}/${path}`;
			}
			const t = paths.get(path); return t && (!r.a.DEST || t.t === r.a.DEST) ? t : null;
		};
		// children by location: 'A' one level down, '*A' several, '&' is accepted for readability; <A-REF> children are followed too
		const W = (base, spec) => {
			let cur = Array.isArray(base) ? base : base ? [base] : [];
			for (const s of spec) {
				const t = s.replace(/^[*&]+/, ''), out = [];
				for (const b of cur) for (const k of b.c) { if (k.t === t) out.push(k); else if (k.t === t + '-REF') { const r = deref(k); if (r) out.push(r); } }
				if (!(cur = out).length) break;
			}
			return cur;
		};
		const one = (el, spec) => (el ? W(el, spec)[0] ?? null : null);
		const tx = (el, spec) => { const e = one(el, spec); return e ? e.x.trim() : null; };
		const subs = (pk) => W(pk, v4 ? ['AR-PACKAGES', '*AR-PACKAGE'] : ['SUB-PACKAGES', '*AR-PACKAGE']);
		const top = W(root, v4 ? ['AR-PACKAGES', '*AR-PACKAGE'] : ['TOP-LEVEL-PACKAGES', '*AR-PACKAGE']);
		const eachPkg = (list, fn) => { for (const p of list) { fn(p); eachPkg(subs(p), fn); } };
		const desc = (el) => { // first language of DESC, lines trimmed
			const r = new Map();
			for (const l2 of W(el, ['DESC', '*L-2'])) if (l2.x) r.set(l2.a.L, l2.x.split('\n').map((x) => x.trim()).join('\n'));
			return r.size ? r.values().next().value : '';
		};

		if (top.length && W(top, ['ELEMENTS', '*ECUC-VALUE-COLLECTION']).length && !W(top, ['ELEMENTS', '*CAN-CLUSTER']).length) return ecuExtract(db, root, paths, top, W, one, tx);

		eachPkg(top, (pk) => {
			for (const ecu of W(pk, ['ELEMENTS', '*ECU-INSTANCE'])) addNode(db, tx(ecu, ['SHORT-NAME']), desc(ecu));
		});

		// signal pieces
		const compu = (cm, isFloat) => {
			const r = { min: null, max: null, factor: 1, offset: 0, values: [] }, cat = tx(cm, ['CATEGORY']);
			const scales = W(cm, ['COMPU-INTERNAL-TO-PHYS', 'COMPU-SCALES', '*COMPU-SCALE']);
			const lim = (sc, t) => { const e = one(sc, [t]); return e ? an(e.x) : null; };
			const linear = (sc) => {
				const co = one(sc, ['COMPU-RATIONAL-COEFFS']); let f = 1, o = 0;
				if (co) { const n = W(co, ['COMPU-NUMERATOR', '*V']), d = W(co, ['COMPU-DENOMINATOR', '*V']); if (n.length === 2 && d.length === 1 && an(d[0].x)) { f = an(n[1].x) / an(d[0].x); o = an(n[0].x) / an(d[0].x); } }
				const lo = lim(sc, 'LOWER-LIMIT'), hi = lim(sc, 'UPPER-LIMIT'), ok = lo != null && hi != null && lo <= hi;
				return { factor: f, offset: o, min: lo != null && (ok || hi == null) ? lo * f + o : null, max: hi != null && (ok || lo == null) ? hi * f + o : null };
			};
			if (cat === 'LINEAR') for (const sc of scales) Object.assign(r, linear(sc));
			else if (cat === 'TEXTTABLE' || cat === 'SCALE_LINEAR_AND_TEXTTABLE') {
				for (const sc of scales) {
					const vt = one(sc, ['COMPU-CONST', 'VT']);
					if (!vt) { if (cat !== 'TEXTTABLE') Object.assign(r, linear(sc)); continue; }
					let lo = lim(sc, 'LOWER-LIMIT'), hi = lim(sc, 'UPPER-LIMIT'); if (lo == null) lo = hi; else if (hi == null) hi = lo;
					if (lo == null || lo !== hi) continue;
					const i = r.values.findIndex((v) => v[0] === lo), e = [lo, vt.x]; if (i >= 0) r.values[i] = e; else r.values.push(e);
				}
			}
			return r;
		};
		const loadSignal = (mp) => {
			const isig = one(mp, [v4 ? 'I-SIGNAL' : 'SIGNAL']); if (!isig) return null;
			const sys = one(isig, ['SYSTEM-SIGNAL']); if (sys && sys.t !== 'SYSTEM-SIGNAL') return null;
			const nm = tx(isig, ['SHORT-NAME']); let len = tx(isig, ['LENGTH']);
			if (len == null && !v4 && sys) len = tx(sys, ['LENGTH']);
			const s = mkSig({ name: nm, start: an(tx(mp, ['START-POSITION'])), len: an(len), order: tx(mp, ['PACKING-BYTE-ORDER']) === 'MOST-SIGNIFICANT-BYTE-FIRST' ? 'be' : 'le', line: mp.l });
			const bt = one(isig, ['NETWORK-REPRESENTATION-PROPS', 'SW-DATA-DEF-PROPS-VARIANTS', 'SW-DATA-DEF-PROPS-CONDITIONAL', 'BASE-TYPE']);
			const enc = bt ? tx(bt, ['BASE-TYPE-ENCODING']) : null;
			if (enc === '2C' || enc === '1C' || enc === 'SM') s.signed = true; else if (enc === 'IEEE754') s.float = s.len === 64 ? 64 : 32;
			if (sys) {
				const cm = one(sys, v4 ? ['PHYSICAL-PROPS', 'SW-DATA-DEF-PROPS-VARIANTS', 'SW-DATA-DEF-PROPS-CONDITIONAL', 'COMPU-METHOD'] : ['DATA-TYPE', 'SW-DATA-DEF-PROPS', 'COMPU-METHOD']);
				let u = tx(sys, ['PHYSICAL-PROPS', 'SW-DATA-DEF-PROPS-VARIANTS', 'SW-DATA-DEF-PROPS-CONDITIONAL', 'UNIT', 'DISPLAY-NAME']);
				if (u == null && cm) u = tx(cm, ['UNIT', 'DISPLAY-NAME']);
				if (u && u !== 'NoUnit') s.unit = u;
				if (cm) Object.assign(s, compu(cm, s.float));
				s.comment = desc(sys);
			}
			return s;
		};
		const pduSignals = (pdu) => {
			const maps = v4 ? [...W(pdu, ['I-SIGNAL-TO-PDU-MAPPINGS', '*I-SIGNAL-TO-I-PDU-MAPPING']), ...W(pdu, ['I-SIGNAL-TO-I-PDU-MAPPINGS', '*I-SIGNAL-TO-I-PDU-MAPPING'])]
				: [...W(pdu, ['SIGNAL-TO-PDU-MAPPINGS', '*I-SIGNAL-TO-I-PDU-MAPPING']), ...W(pdu, ['I-SIGNAL-TO-I-PDU-MAPPINGS', '*I-SIGNAL-TO-I-PDU-MAPPING'])];
			const out = [];
			for (const mp of maps) { try { const s = loadSignal(mp); if (s) out.push(s); } catch (e) { fail(db, mp.l, e); } }
			return out;
		};
		// a PDU: { len, sigs, cycle, paths (PDUs it contains, for senders and receivers) }
		let selIdx = 1;
		const loadPdu = (pdu, fname) => {
			const r = { len: null, sigs: [], cycle: null, paths: [] };
			if (pdu.t === 'CONTAINER-I-PDU') {
				r.len = an(tx(pdu, ['LENGTH']));
				if (tx(pdu, ['HEADER-TYPE']) !== 'SHORT-HEADER') return r;
				for (const c of W(pdu, ['CONTAINED-PDU-TRIGGERING-REFS', '*CONTAINED-PDU-TRIGGERING', 'I-PDU'])) { r.paths.push(c.p, ...loadPdu(c, fname).paths); }
				return r;
			}
			if (pdu.t === 'SECURED-I-PDU') {
				const pl = one(pdu, ['PAYLOAD', 'I-PDU']); if (!pl) return r;
				const x = loadPdu(pl, fname); x.paths.push(pl.p); return x;
			}
			if (tx(pdu, ['LENGTH']) != null) r.len = an(tx(pdu, ['LENGTH']));
			const tp = tx(pdu, v4 ? ['I-PDU-TIMING-SPECIFICATIONS', 'I-PDU-TIMING', 'TRANSMISSION-MODE-DECLARATION', 'TRANSMISSION-MODE-TRUE-TIMING', 'CYCLIC-TIMING', 'TIME-PERIOD', 'VALUE'] : ['I-PDU-TIMING-SPECIFICATION', 'CYCLIC-TIMING', 'REPEATING-TIME', 'VALUE']);
			if (tp != null && !Number.isNaN(an(tp))) r.cycle = Math.trunc(an(tp) * 1000);
			r.sigs = pduSignals(pdu);
			if (pdu.t === 'MULTIPLEXED-I-PDU') muxPdu(pdu, r, fname);
			return r;
		};
		const muxPdu = (pdu, r, fname) => {
			const pos = an(tx(pdu, ['SELECTOR-FIELD-START-POSITION'])), len = an(tx(pdu, ['SELECTOR-FIELD-LENGTH'])), bo = tx(pdu, ['SELECTOR-FIELD-BYTE-ORDER']);
			const sel = mkSig({ name: `${fname}_selector${selIdx++}`, start: pos, len, order: bo === 'MOST-SIGNIFICANT-BYTE-FIRST' ? 'be' : 'le', multiplexor: true });
			const sigs = [sel], choices = [];
			for (const alt of W(pdu, v4 ? ['DYNAMIC-PARTS', '*DYNAMIC-PART', 'DYNAMIC-PART-ALTERNATIVES', '*DYNAMIC-PART-ALTERNATIVE'] : ['DYNAMIC-PART', 'DYNAMIC-PART-ALTERNATIVES', '*DYNAMIC-PART-ALTERNATIVE'])) {
				const code = an(tx(alt, ['SELECTOR-FIELD-CODE'])), ap = one(alt, ['I-PDU']); if (!ap) continue;
				r.paths.push(ap.p);
				const x = loadPdu(ap, fname); r.paths.push(...x.paths);
				if (x.cycle != null) r.cycle = r.cycle == null ? x.cycle : Math.min(r.cycle, x.cycle);
				const i = x.sigs.findIndex((s) => s.start === pos);
				if (i >= 0) { for (const v of x.sigs[i].values) if (!choices.some((c) => c[0] === v[0])) choices.push(v); x.sigs.splice(i, 1); }
				for (const s of x.sigs) if (!s.muxSignal) { s.muxSignal = sel.name; s.muxIds = [code]; }
				sigs.push(...x.sigs);
			}
			sel.values = choices;
			for (const sp of W(pdu, v4 ? ['STATIC-PARTS', '*STATIC-PART', 'I-PDU'] : ['STATIC-PART', 'I-PDU'])) { r.paths.push(sp.p); const x = loadPdu(sp, fname); r.paths.push(...x.paths); sigs.push(...x.sigs); }
			r.sigs.push(...sigs);
		};

		const secured = (m, pdu) => { // the truncated freshness value and authenticator sit behind the payload as pseudo signals
			const pl = one(pdu, ['PAYLOAD', 'I-PDU']), plen = pl ? an(tx(pl, ['LENGTH'])) : null; if (plen == null) return;
			const fresh = an(tx(pdu, ['FRESHNESS-PROPS', 'FRESHNESS-VALUE-TX-LENGTH']) ?? 0), auth = an(tx(pdu, ['AUTHENTICATION-PROPS', 'AUTH-INFO-TX-LENGTH']) ?? 0);
			if (fresh > 0) m.signals.push(mkSig({ name: `${m.name}_Freshness`, start: plen * 8 + 7, len: fresh, order: 'be', comment: `Truncated freshness value for '${m.name}'` }));
			if (auth > 0) m.signals.push(mkSig({ name: `${m.name}_Authenticator`, start: plen * 8 + (fresh >> 3) * 8 + (7 - (fresh % 8)), len: auth, order: 'be', comment: `Truncated authenticator value for '${m.name}'` }));
		};
		const byPdu = new Map(); // PDU path -> messages that carry it
		const msgs = [];
		const frameTriggerings = (cl) => (v4 ? W(cl, ['CAN-CLUSTER-VARIANTS', '*CAN-CLUSTER-CONDITIONAL', 'PHYSICAL-CHANNELS', '*CAN-PHYSICAL-CHANNEL', 'FRAME-TRIGGERINGS', '*CAN-FRAME-TRIGGERING'])
			: [...W(cl, ['PHYSICAL-CHANNELS', '*PHYSICAL-CHANNEL', 'FRAME-TRIGGERINGSS', '*CAN-FRAME-TRIGGERING']), ...W(cl, ['PHYSICAL-CHANNELS', '*PHYSICAL-CHANNEL', 'FRAME-TRIGGERINGS', '*CAN-FRAME-TRIGGERING'])]);
		eachPkg(top, (pk) => {
			for (const cl of W(pk, ['ELEMENTS', '*CAN-CLUSTER'])) {
				const br = tx(cl, v4 ? ['CAN-CLUSTER-VARIANTS', 'CAN-CLUSTER-CONDITIONAL', 'BAUDRATE'] : ['SPEED']);
				if (db.bs == null && br != null && an(br) > 0) db.bs = an(br) / 1000;
				for (const ft of frameTriggerings(cl)) {
					try {
						const frame = one(ft, ['FRAME']); if (!frame) { fail(db, ft.l, 'frame triggering without a frame'); continue; }
						const rx = tx(ft, ['CAN-FRAME-RX-BEHAVIOR']), t = tx(ft, ['CAN-FRAME-TX-BEHAVIOR']);
						const m = mkMsg({ name: tx(frame, ['SHORT-NAME']) ?? '', id: an(tx(ft, ['IDENTIFIER'])), ext: tx(ft, ['CAN-ADDRESSING-MODE']) === 'EXTENDED', fd: rx === 'CAN-FD' || t === 'CAN-FD', dlc: an(tx(frame, ['FRAME-LENGTH'])), comment: desc(frame), line: ft.l });
						if (Number.isNaN(m.id)) { fail(db, ft.l, `frame ${m.name}: bad IDENTIFIER`); continue; }
						const pdu = one(frame, ['PDU-TO-FRAME-MAPPINGS', 'PDU-TO-FRAME-MAPPING', 'PDU']);
						m.pduPaths = [];
						if (pdu) {
							selIdx = 1; const x = loadPdu(pdu, m.name);
							m.pduPaths = [pdu.p, ...x.paths]; m.signals = x.sigs; m.cycle = x.cycle;
							if (pdu.t === 'SECURED-I-PDU') secured(m, pdu);
						}
						msgs.push(m);
						for (const p of m.pduPaths) { let a = byPdu.get(p); if (!a) byPdu.set(p, (a = [])); if (!a.includes(m)) a.push(m); }
					} catch (e) { fail(db, ft.l, e); }
				}
			}
		});
		// senders (ECU sends a PDU group) and receivers (it receives one)
		const link = (pdus, name, dir) => {
			for (const pd of pdus) for (const m of byPdu.get(pd.p) || []) {
				if (dir === 'IN') { for (const s of m.signals) if (!s.receivers.includes(name)) s.receivers.push(name); }
				else if (dir === 'OUT' && !m.senders.includes(name)) m.senders.push(name);
			}
		};
		eachPkg(top, (pk) => {
			for (const ecu of W(pk, ['ELEMENTS', '*ECU-INSTANCE'])) {
				const name = tx(ecu, ['SHORT-NAME']);
				for (const g of W(ecu, v4 ? ['ASSOCIATED-COM-I-PDU-GROUP-REFS', '*ASSOCIATED-COM-I-PDU-GROUP'] : ['ASSOCIATED-I-PDU-GROUP-REFS', '*ASSOCIATED-I-PDU-GROUP']))
					link(W(g, v4 ? ['I-SIGNAL-I-PDUS', '*I-SIGNAL-I-PDU-REF-CONDITIONAL', 'I-SIGNAL-I-PDU'] : ['I-PDU-REFS', '*I-PDU']), name, tx(g, ['COMMUNICATION-DIRECTION']));
			}
			if (!v4) return;
			for (const cl of W(pk, ['ELEMENTS', '*NM-CONFIG', 'NM-CLUSTERS', '*CAN-NM-CLUSTER'])) for (const nd of W(cl, ['NM-NODES', '*CAN-NM-NODE'])) {
				const cr = tx(nd, ['CONTROLLER-REF']); if (!cr) continue;
				const ecu = paths.get(cr.split('/').slice(0, -1).join('/')); if (!ecu || ecu.t !== 'ECU-INSTANCE') continue;
				const name = tx(ecu, ['SHORT-NAME']);
				link(W(nd, ['RX-NM-PDU-REFS', '*RX-NM-PDU']), name, 'IN'); link(W(nd, ['TX-NM-PDU-REFS', '*TX-NM-PDU']), name, 'OUT');
			}
		});
		const sys = (function find(list) { for (const p of list) { const s = one(p, ['ELEMENTS', 'SYSTEM']); if (s) return s; const r = find(subs(p)); if (r) return r; } return null; })(top);
		if (sys) { const c = desc(sys); if (c) db.comment = c; }
		for (const m of msgs) { delete m.pduPaths; db.messages.push(m); }
	});
}

// AUTOSAR ECU extract (Com / CanIf configuration values, no signal conversions)
function ecuExtract(db, root, paths, top, W, one, tx) {
	const param = (el, name) => { const p = one(el, ['PARAMETER-VALUES']); if (!p) return null; for (const k of p.c) { const d = child(k, 'DEFINITION-REF'); if (d && d.x.trim().split('/').pop() === name) return tx(k, ['VALUE']); } return null; };
	const refv = (el, name) => { const p = child(el, 'REFERENCE-VALUES'); if (!p) return null; for (const k of p.c) { const d = child(k, 'DEFINITION-REF'); if (d && d.x.trim().split('/').pop() === name) { const v = child(k, 'VALUE-REF'); return v ? v.x.trim() : null; } } return null; };
	const coll = W(top, ['ELEMENTS', '*ECUC-VALUE-COLLECTION'])[0];
	const coms = W(coll, ['ECUC-VALUES']).flatMap((v) => W(v, ['ECUC-MODULE-CONFIGURATION-VALUES-REF-CONDITIONAL']).map((c) => tx(c, ['ECUC-MODULE-CONFIGURATION-VALUES-REF']))).filter((p) => p && p.endsWith('/Com'));
	if (coms.length !== 1) { fail(db, coll.l, `expected 1 /Com, but got ${coms.length}`); return; }
	const pkg = coms[0].split('/')[1], cfg = paths.get(`/${pkg}/Com/ComConfig`);
	if (!cfg) { fail(db, coll.l, `could not find ComConfig for ${coms[0]}`); return; }
	const pduCfg = (ref, tag) => {
		const initCfg = paths.get(`/${ref.split('/')[1]}/CanIf/CanIfInitCfg`); if (!initCfg) return null;
		for (const c of W(initCfg, ['SUB-CONTAINERS', '*ECUC-CONTAINER-VALUE'])) {
			const d = tx(c, ['DEFINITION-REF']) || ''; if (!d.endsWith(`CanIf${tag}PduCfg`)) continue;
			if (refv(c, `CanIf${tag}PduRef`) === ref) return c;
		}
		return null;
	};
	for (const c of W(cfg, ['SUB-CONTAINERS', '*ECUC-CONTAINER-VALUE'])) {
		try {
			if (!(tx(c, ['DEFINITION-REF']) || '').endsWith('ComIPdu')) continue;
			const dir = param(c, 'ComIPduDirection'), ref = refv(c, 'ComPduIdRef'), tag = dir === 'SEND' ? 'Tx' : dir === 'RECEIVE' ? 'Rx' : null;
			if (!ref || !tag) { fail(db, c.l, `${tx(c, ['SHORT-NAME'])}: no ComPduIdRef or unsupported direction`); continue; }
			const cc = pduCfg(ref, tag); if (!cc) continue;
			const id = an(param(cc, `CanIf${tag}PduCanId`)), dlc = an(param(cc, `CanIf${tag}PduDlc`)), idt = param(cc, `CanIf${tag}PduCanIdType`);
			if (Number.isNaN(id) || Number.isNaN(dlc) || idt == null) continue;
			const m = mkMsg({ name: tx(c, ['SHORT-NAME']), id, ext: idt === 'EXTENDED_CAN', dlc, line: c.l });
			for (const k of child(c, 'REFERENCE-VALUES').c) {
				if (!(tx(k, ['DEFINITION-REF']) || '').endsWith('ComIPduSignalRef')) continue;
				const sc = paths.get(`/${coms[0].split('/')[1]}/Com/ComConfig/${(child(k, 'VALUE-REF')?.x.trim() || '').split('/').pop()}`); if (!sc) continue;
				const bp = param(sc, 'ComBitPosition'), bs = param(sc, 'ComBitSize'), en = param(sc, 'ComSignalEndianness'), ty = param(sc, 'ComSignalType') || '';
				if (bp == null || bs == null || en == null) continue;
				m.signals.push(mkSig({ name: tx(sc, ['SHORT-NAME']), start: an(bp), len: an(bs), order: /big/i.test(en) ? 'be' : 'le', signed: /^SINT/.test(ty), float: ty === 'FLOAT32' ? 32 : ty === 'FLOAT64' ? 64 : 0, line: sc.l }));
			}
			db.messages.push(m);
		} catch (e) { fail(db, c.l, e); }
	}
}
