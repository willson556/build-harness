/* CAN databases (Ben, 2026-12-11, task board: "can you add a dbc viewer to build"): the pure part of the viewer. Reads a Vector DBC
   file into one model, which js/can-formats.js also fills from KCD, SYM and ARXML; checks it for problems; decodes frames. No DOM,
   no fetch, nothing at load: js/dbc-worker.js runs it off the page, test/dbc-parse.test.mjs checks it against cantools' answers
   (test/fixtures/can/golden.json).

   The model (structured-clone safe; every string is plain text, the view only ever sets textContent):
     { format: 'dbc'|'kcd'|'sym'|'arxml', version, encoding, nodes: [{ name, comment, attrs }], attrs: { db-level name: value },
       attrDefs: [{ name, scope: ''|'BU_'|'BO_'|'SG_'|'EV_', type, min, max, enums, def }], valueTables: [{ name, values }],
       envVars: count, bs: bus speed from BS_ (kbit/s) or null, errors: [{ line, msg }] (what could not be read),
       warnings: [{ level: 'error'|'warn'|'info', msg, line, mi (message index), sig (signal name) }],
       messages: [{ name, id (11 or 29 bits), ext, fd, dlc (bytes), senders: [names], cycle (ms) | null, comment, attrs, line,
         pseudo (VECTOR__INDEPENDENT_SIG_MSG), signals: [{ name, start, len, order: 'le'|'be', signed, float (0, 32 or 64),
           factor, offset, min, max, unit, receivers, multiplexor, muxIds: [n] | null, muxSignal: name | null, values: [[raw, text]],
           comment, attrs, line }] }] }
   Start bits use DBC numbering: Intel (le) = the least significant bit, Motorola (be) = the most significant bit, counted
   7..0 within each byte (the "sawtooth"). values are [raw number, text] pairs in file order. */

export const KW = new Set('VERSION NS_ NS_DESC_ BS_ BU_ VAL_TABLE_ BO_ SG_ BO_TX_BU_ EV_ ENVVAR_DATA_ SGTYPE_ SGTYPE_VAL_ CM_ BA_DEF_ BA_DEF_REL_ BA_DEF_DEF_ BA_DEF_DEF_REL_ BA_ BA_REL_ VAL_ SIG_GROUP_ SIG_VALTYPE_ SIGTYPE_VALTYPE_ CAT_DEF_ CAT_ FILTER SG_MUL_VAL_ BA_DEF_SGTYPE_ BA_SGTYPE_ SIG_TYPE_REF_ BU_SG_REL_ BU_EV_REL_ BU_BO_REL_ EV_DATA_'.split(' '));
const PSEUDO_ID = 0xC0000000; // Vector's message holding signals that belong to no message
const NO_NODE = /^Vector__XXX$/i;

// text from bytes: UTF-8 when it is valid UTF-8, else Windows-1252 (what Vector's tools write; a superset of ISO-8859-1 for text)
export function decodeText(buf) {
	const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	const bom = u[0] === 0xEF && u[1] === 0xBB && u[2] === 0xBF;
	try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bom ? u.subarray(3) : u), encoding: 'UTF-8' }; } catch {}
	return { text: new TextDecoder('windows-1252').decode(u), encoding: 'Windows-1252' };
}

// a token at a time, with its line and whether it is the first on its line (statements without a ';' end at the next keyword that
// starts a line)
function lexer(src, onOpen) {
	const RE = /"([^"\\]*(?:\\[\s\S][^"\\]*)*)"?|([^\s:;,|@()[\]"]+)|([:;,|@()[\]])/y, RAW = /"([^"]*)"/y; // RAW: a string whose backslash is just a character (a Windows path "C:\")
	let pos = 0, line = 1, lastLine = 0, lineStart = 0, ahead = null;
	const read = () => {
		const n = src.length;
		for (;;) {
			for (; pos < n; pos++) { const c = src.charCodeAt(pos); if (c === 10) { line++; lineStart = pos + 1; } else if (c !== 32 && c !== 9 && c !== 13 && c !== 12 && c !== 11 && c !== 0xA0 && c !== 0xFEFF) break; }
			if (pos >= n) return null;
			if (src.charCodeAt(pos) !== 47 || src.charCodeAt(pos + 1) !== 47) break;
			const e = src.indexOf('\n', pos); pos = e < 0 ? n : e; // a // comment, to the end of its line
		}
		RE.lastIndex = pos; let m = RE.exec(src); const at = line, col0 = pos === lineStart;
		if (m && m[1] !== undefined && m[1].includes('\\"')) { // a \" inside: an escaped quote, or a path's last backslash ("C:\";)? the plain reading wins when the
			RAW.lastIndex = pos; const r = RAW.exec(src); // string it gives ends the statement on its line, or when the escaped one never closes
			if (r && ((r[1].endsWith('\\') && /^[ \t]*;[ \t]*(?:\n|$)/.test(src.slice(RAW.lastIndex, RAW.lastIndex + 64))) || m[0].length !== m[1].length + 2)) m = [r[0], r[1]];
		}
		if (!m) { pos++; const first = at !== lastLine; lastLine = at; return { k: 'p', v: src[pos - 1], line: at, first, col0 }; }
		pos += m[0].length; // (RE or RAW)
		let k = 'w', v = m[2];
		if (m[1] !== undefined) { k = 's'; v = m[1]; for (let i = 0; i < m[0].length; i++) if (m[0].charCodeAt(i) === 10) { line++; lineStart = pos - m[0].length + i + 1; } if (m[0].length !== m[1].length + 2) onOpen?.(at); if (v.includes('\\') && m.length > 2) v = v.replace(/\\(["\\])/g, '$1'); }
		else if (m[3] !== undefined) { k = 'p'; v = m[3]; }
		const first = at !== lastLine; lastLine = line;
		return { k, v, line: at, first, col0 };
	};
	return {
		peek: () => (ahead ??= read()),
		next: () => { const t = ahead ?? read(); ahead = null; return t; },
		get line() { return ahead ? ahead.line : line; },
	};
}

const num = (s) => (s == null || s === '' ? NaN : Number(s));
class Bad extends Error {}

export function parseDbc(text) {
	const L = lexer(text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text, (line) => db.errors.push({ line, msg: 'a text in quotes is never closed: it runs to the end of the file' }));
	const db = { format: 'dbc', version: '', encoding: '', nodes: [], attrs: {}, attrDefs: [], valueTables: [], envVars: 0, bs: null, errors: [], warnings: [], messages: [] };
	const byRaw = new Map(), nodeBy = new Map(), defs = new Map(), defaults = new Map();
	const sigAttrs = [], msgAttrs = [], nodeAttrs = []; let cur = null;
	const want = (v) => { const t = L.next(); if (!t || t.v !== v) throw new Bad(`expected "${v}"${t ? ` but found "${t.v}"` : ' at the end of the file'}`); return t; };
	const word = (what) => { const t = L.next(); if (!t || t.k === 'p') throw new Bad(`expected ${what}${t ? ` but found "${t.v}"` : ''}`); return t.v; };
	const number = (what) => { const t = L.next(); const v = t && t.k === 'w' ? num(t.v) : NaN; if (Number.isNaN(v)) throw new Bad(`expected ${what}${t ? ` but found "${t.v}"` : ''}`); return v; };
	const str = (what) => { const t = L.next(); if (!t || t.k !== 's') throw new Bad(`expected ${what} in quotes${t ? ` but found "${t.v}"` : ''}`); return t.v; };
	const ends = () => { const t = L.peek(); return !t || (t.first && t.k === 'w' && KW.has(t.v)); }; // the next statement starts here
	const toSemi = () => { for (let t = L.peek(); t && !ends(); t = L.peek()) { L.next(); if (t.v === ';' && t.k === 'p') return; } };
	const semi = () => { const t = L.peek(); if (t && t.k === 'p' && t.v === ';') L.next(); };
	const msgOf = (raw, line) => { // a 29-bit ID written without the extended flag still finds its message, with a note
		let m = byRaw.get(raw >>> 0);
		if (!m && raw >= 0 && raw <= 0x1FFFFFFF && (m = byRaw.get((raw | 0x80000000) >>> 0)) && line) ref(line, `message ${raw} is written without the extended-ID flag (the file's ID is ${(raw | 0x80000000) >>> 0})`, 'info');
		return m;
	};
	const ref = (line, msg, level = 'warn') => db.errors.push({ line, msg, level }); // a reference to something not in the file
	const value = () => { const t = L.next(); if (!t) throw new Bad('expected a value'); if (t.k === 's') return t.v; const v = num(t.v); return Number.isNaN(v) ? t.v : v; };
	const H = {
		VERSION() { db.version = str('the version'); },
		NS_() { for (let t = L.peek(); t && !(t.k === 'w' && /^(BS_|BU_|BO_)$/.test(t.v)) && !(t.first && t.k === 'w' && !KW.has(t.v) && t.v !== ':'); t = L.peek()) L.next(); }, // a list of keywords (indented or not), up to BS_, BU_ or BO_
		BS_() { const t = L.peek(); if (t?.v === ':') L.next(); if (!ends()) { const v = num(L.peek().v); if (!Number.isNaN(v)) db.bs = v; } toSemi(); },
		BU_() { if (L.peek()?.v === ':') L.next(); while (!ends()) { const t = L.next(); if (t.k === 'w') { if (!nodeBy.has(t.v)) { const n = { name: t.v, comment: '', attrs: {} }; nodeBy.set(t.v, n); db.nodes.push(n); } } } },
		VAL_TABLE_() { const name = word('a value table name'), values = []; while (!ends() && L.peek().v !== ';') values.push([number('a value'), str('the value\'s text')]); semi(); db.valueTables.push({ name, values }); },
		BO_(line) {
			const raw = number('the message ID') >>> 0, name = word('the message name'); want(':'); const dlc = number('the message length');
			const sender = ends() ? '' : word('the sender');
			cur = { name, id: raw & 0x1FFFFFFF, ext: raw >= 0x80000000, fd: false, dlc, senders: sender && !NO_NODE.test(sender) ? [sender] : [], cycle: null, comment: '', attrs: {}, line, pseudo: raw === PSEUDO_ID, signals: [], raw };
			if (cur.pseudo) cur.id = 0;
			if (!byRaw.has(raw)) byRaw.set(raw, cur);
			db.messages.push(cur);
		},
		SG_(line) {
			if (!cur) throw new Bad('a signal outside a message');
			const name = word('the signal name'); let mux = null;
			if (L.peek()?.v !== ':') mux = word('a multiplex mark');
			want(':'); const start = number('the start bit'); want('|'); const len = number('the length'); want('@');
			let o = word('the byte order'); if (o === '0' || o === '1') { const t = L.peek(); if (t && (t.v === '+' || t.v === '-')) o += L.next().v; }
			if (!/^[01][+-]$/.test(o)) throw new Bad(`expected byte order and sign like 1+ or 0- but found "${o}"`);
			want('('); const factor = number('the factor'); want(','); const offset = number('the offset'); want(')');
			want('['); const min = number('the minimum'); want('|'); const max = number('the maximum'); want(']');
			const unit = str('the unit'), receivers = [];
			for (let t = L.peek(); t && !t.first; t = L.peek()) { L.next(); if (t.k === 'w' && !NO_NODE.test(t.v)) receivers.push(t.v); } // to the end of the line
			const m = /^m(\d+)(M?)$/.exec(mux || '');
			if (mux && mux !== 'M' && !m) throw new Bad(`"${mux}" is not a multiplex mark (M, m0, m1M…)`);
			const none = min === 0 && max === 0; // [0|0]: no range given (as Vector's tools and cantools read it)
			cur.signals.push({ name, start, len, order: o[0] === '1' ? 'le' : 'be', signed: o[1] === '-', float: 0, factor, offset, min: none ? null : min, max: none ? null : max, unit, receivers,
				multiplexor: mux === 'M' || Boolean(m?.[2]), muxIds: m ? [Number(m[1])] : null, muxSignal: null, values: [], comment: '', attrs: {}, line });
		},
		BO_TX_BU_() { const m = msgOf(number('the message ID')); want(':'); while (!ends()) { const t = L.next(); if (t.v === ';') break; if (t.k === 'w' && m && !NO_NODE.test(t.v) && !m.senders.includes(t.v)) m.senders.push(t.v); } },
		CM_(line) {
			const t = L.peek(); let target = db;
			if (t?.k === 'w') {
				L.next();
				if (t.v === 'BU_') { const n = word('a node'); target = nodeBy.get(n); if (!target) ref(line, `comment for an unknown node ${n}`); }
				else if (t.v === 'BO_') { const id = number('the message ID'); target = msgOf(id, line); if (!target) ref(line, `comment for an unknown message ${id}`); }
				else if (t.v === 'SG_') { const id = number('the message ID'), s = word('the signal'); const m = msgOf(id, line); target = m?.signals.find((x) => x.name === s); if (!target) ref(line, `comment for an unknown signal ${s} in ${id}`); }
				else if (t.v === 'EV_') { word('the variable'); target = null; }
				else throw new Bad(`unknown comment target ${t.v}`);
			}
			const c = str('the comment'); semi();
			if (target === db) db.comment = c; else if (target) target.comment = c;
		},
		BA_DEF_() {
			let scope = ''; const t = L.peek(); if (t?.k === 'w' && /^(BU_|BO_|SG_|EV_)$/.test(t.v)) { scope = t.v; L.next(); }
			const name = str('the attribute name'), type = word('the attribute type').toUpperCase(), d = { name, scope, type, min: null, max: null, enums: null, def: null };
			if (type === 'INT' || type === 'HEX' || type === 'FLOAT') { if (!ends() && L.peek().v !== ';') { d.min = number('the minimum'); d.max = number('the maximum'); } }
			else if (type === 'ENUM') { d.enums = []; while (!ends() && L.peek().v !== ';') { const e = L.next(); if (e.k !== 'p') d.enums.push(e.v); } }
			toSemi(); defs.set(scope + '\0' + name, d); db.attrDefs.push(d);
		},
		BA_DEF_DEF_() { const name = str('the attribute name'); const v = ends() || L.peek().v === ';' ? '' : value(); toSemi(); defaults.set(name, v); },
		BA_(line) {
			const name = str('the attribute name'); const t = L.peek(); let v;
			if (t?.k === 'w' && t.v === 'BU_') { L.next(); const n = word('a node'); v = value(); nodeAttrs.push([n, name, v, line]); }
			else if (t?.k === 'w' && t.v === 'BO_') { L.next(); const id = number('the message ID'); v = value(); msgAttrs.push([id >>> 0, name, v, line]); }
			else if (t?.k === 'w' && t.v === 'SG_') { L.next(); const id = number('the message ID'), s = word('the signal'); v = value(); sigAttrs.push([id >>> 0, s, name, v, line]); }
			else if (t?.k === 'w' && t.v === 'EV_') { L.next(); word('the variable'); value(); }
			else { v = value(); db.attrs[name] = v; }
			toSemi();
		},
		VAL_(line) {
			const first = L.next(); if (!first) throw new Bad('expected a message ID');
			const id = num(first.v);
			if (Number.isNaN(id)) { toSemi(); return; } // an environment variable's values
			const s = word('the signal'), values = [];
			while (!ends() && L.peek().v !== ';') { const k = number('a value'), t = str('the value\'s text'); if (Number.isFinite(k)) values.push([k, t]); }
			semi();
			const m = msgOf(id, line), sig = m?.signals.find((x) => x.name === s);
			if (sig) sig.values = values; else ref(line, m ? `values for ${s}, which ${m.name} does not have` : `values for a signal of unknown message ${id}`);
		},
		SIG_VALTYPE_(line) {
			const id = number('the message ID'), s = word('the signal'); if (L.peek()?.v === ':') L.next(); const v = number('the value type'); semi();
			const sig = msgOf(id, line)?.signals.find((x) => x.name === s); if (sig) sig.float = v === 1 ? 32 : v === 2 ? 64 : 0; else ref(line, `value type for an unknown signal ${s}`);
		},
		SG_MUL_VAL_(line) {
			const id = number('the message ID'), s = word('the signal'), by = word('the multiplexor'), ids = [];
			while (!ends()) { const t = L.next(); if (t.v === ';') break; if (t.k !== 'w') continue; const r = /^(\d+)-(\d+)$/.exec(t.v); if (r) for (let i = +r[1]; i <= +r[2] && ids.length < 4096; i++) ids.push(i); }
			const sig = msgOf(id)?.signals.find((x) => x.name === s);
			if (!sig) { ref(line, `multiplexing for an unknown signal ${s}`); return; }
			sig.muxSignal = by; sig.muxIds = ids; sig.extMux = true;
		},
		EV_() { db.envVars++; toSemi(); },
	};
	for (let t = L.peek(); t; t = L.peek()) {
		const line = t.line;
		if (t.k !== 'w' || !KW.has(t.v)) { db.errors.push({ line, msg: `unexpected "${t.v.slice(0, 40)}"` }); L.next(); while (!ends()) L.next(); continue; }
		L.next();
		const fn = H[t.v];
		try { if (fn) fn(line); else toSemi(); }
		catch (e) { if (!(e instanceof Bad)) throw e; db.errors.push({ line, msg: `${t.v}: ${e.message}` }); while (!ends()) L.next(); }
		if (t.v !== 'BO_' && t.v !== 'SG_') cur = null; // signals belong to the BO_ just above them
	}
	// attributes: their definitions, defaults, enum names; then the ones that mean something (long names, cycle time, frame format)
	const resolve = (scope, name, v) => { const d = defs.get(scope + '\0' + name); if (d?.type === 'ENUM' && typeof v === 'number' && d.enums?.[v] != null) return d.enums[v]; return v; };
	for (const d of db.attrDefs) if (defaults.has(d.name)) d.def = resolve(d.scope, d.name, defaults.get(d.name));
	for (const [k, v] of Object.entries(db.attrs)) db.attrs[k] = resolve('', k, v);
	for (const [n, name, v, line] of nodeAttrs) { const node = nodeBy.get(n); if (node) node.attrs[name] = resolve('BU_', name, v); else ref(line, `attribute for an unknown node ${n}`); }
	for (const [id, name, v, line] of msgAttrs) { const m = msgOf(id, line); if (m) m.attrs[name] = resolve('BO_', name, v); else ref(line, `attribute for an unknown message ${id}`); }
	for (const [id, s, name, v, line] of sigAttrs) { const m = msgOf(id, line), sig = m?.signals.find((x) => x.name === s); if (sig) sig.attrs[name] = resolve('SG_', name, v); else ref(line, m ? `attribute ${name} for ${s}, which ${m.name} does not have` : `attribute ${name} for a signal of unknown message ${id}`); }
	const defOf = (name) => db.attrDefs.find((d) => d.name === name && d.scope === 'BO_')?.def;
	const cycDef = defOf('GenMsgCycleTime'), fmtDef = defOf('VFrameFormat');
	for (const n of db.nodes) if (typeof n.attrs.SystemNodeLongSymbol === 'string' && n.attrs.SystemNodeLongSymbol) { const long = n.attrs.SystemNodeLongSymbol; for (const m of db.messages) { m.senders = m.senders.map((x) => (x === n.name ? long : x)); for (const s of m.signals) s.receivers = s.receivers.map((x) => (x === n.name ? long : x)); } n.short = n.name; n.name = long; }
	for (const m of db.messages) {
		delete m.raw;
		if (typeof m.attrs.SystemMessageLongSymbol === 'string' && m.attrs.SystemMessageLongSymbol) { m.short = m.name; m.name = m.attrs.SystemMessageLongSymbol; }
		const cyc = m.attrs.GenMsgCycleTime ?? m.attrs.CycleTime ?? (cycDef || null); m.cycle = typeof cyc === 'number' && cyc > 0 ? cyc : null;
		const ff = String(m.attrs.VFrameFormat ?? fmtDef ?? ''); m.fd = /FD/i.test(ff); m.frameFormat = ff || null;
		const muxer = m.signals.find((s) => s.multiplexor && !s.muxIds) || m.signals.find((s) => s.multiplexor);
		for (const s of m.signals) {
			if (typeof s.attrs.SystemSignalLongSymbol === 'string' && s.attrs.SystemSignalLongSymbol) { s.short = s.name; s.name = s.attrs.SystemSignalLongSymbol; }
			if (s.muxIds && !s.muxSignal && muxer && muxer !== s) s.muxSignal = muxer.short ? muxer.short : muxer.name;
		}
		const long = new Map(m.signals.filter((s) => s.short).map((s) => [s.short, s.name]));
		for (const s of m.signals) if (s.muxSignal && long.has(s.muxSignal)) s.muxSignal = long.get(s.muxSignal);
	}
	return db;
}

/* ---------- bits ---------- */
// the frame bits a signal covers, as byte*8 + bit (bit 0 = the least significant bit of its byte), most significant first for Motorola
// and least significant first for Intel; a length past 64 is cut at 64 (and flagged by checks)
export function bitsOf(s) {
	const out = [], n = Math.min(Math.max(0, s.len | 0), 64);
	if (s.order === 'le') for (let i = 0; i < n; i++) out.push(s.start + i);
	else { let b = s.start; for (let i = 0; i < n; i++) { out.push(b); b = b % 8 === 0 ? b + 15 : b - 1; } }
	return out;
}

/* ---------- J1939 ---------- */
export function j1939(id) {
	const pri = (id >>> 26) & 7, edp = (id >>> 25) & 1, dp = (id >>> 24) & 1, pf = (id >>> 16) & 0xFF, ps = (id >>> 8) & 0xFF, sa = id & 0xFF;
	const pdu1 = pf < 240, pgn = (edp << 17) | (dp << 16) | (pf << 8) | (pdu1 ? 0 : ps);
	return { pri, pgn, sa, da: pdu1 ? ps : null, pf, ps, edp, dp };
}
// J1939 when the file says so (ProtocolType J1939, or a J1939PG frame format); any other 29-bit ID only gets the fields as a hint
export const isJ1939Db = (db) => /j1939/i.test(String(db.attrs?.ProtocolType ?? '')) || db.messages.some((m) => /J1939/i.test(String(m.frameFormat || '')));
export const isJ1939Msg = (db, m, dbJ = isJ1939Db(db)) => m.ext && (dbJ || /J1939/i.test(String(m.frameFormat || '')));

/* ---------- checks ---------- */
// muxes: two signals can share bits only when they never show together (different values of the same multiplexor)
function together(a, b) {
	if (!a.muxSignal || !b.muxSignal || a.muxSignal !== b.muxSignal) return true;
	return !a.muxIds || !b.muxIds || a.muxIds.some((x) => b.muxIds.includes(x));
}
export function checkDb(db) {
	const W = db.warnings = [], nodes = new Set(db.nodes.map((n) => n.name));
	const add = (level, msg, line, mi, sig) => { if (W.length < 5000) W.push({ level, msg, line: line || null, mi: mi ?? null, sig: sig ?? null }); };
	for (const e of db.errors) add(e.level || 'error', e.msg, e.line);
	const ids = new Map(), names = new Map();
	db.messages.forEach((m, mi) => {
		if (m.pseudo) return;
		const key = (m.ext ? 'x' : 's') + m.id;
		if (ids.has(key)) add('error', `ID ${hexId(m)} is used by ${db.messages[ids.get(key)].name} and ${m.name}`, m.line, mi); else ids.set(key, mi);
		if (names.has(m.name)) add('error', `two messages are named ${m.name}`, m.line, mi); else names.set(m.name, mi);
		if (!m.ext && m.id > 0x7FF) add('error', `${m.name}: standard ID ${hexId(m)} is over 0x7FF`, m.line, mi);
		if (!m.senders.length) add('warn', `${m.name} has no sender`, m.line, mi);
		else if (db.format === 'dbc') for (const s of m.senders) if (!nodes.has(s)) add('warn', `${m.name}: sender ${s} is not in the node list`, m.line, mi);
		if (m.dlc > 64 || m.dlc < 0) add('error', `${m.name}: length ${m.dlc} bytes is not possible`, m.line, mi);
		else if (m.dlc > 8 && !m.fd && db.format === 'dbc') add('warn', `${m.name}: ${m.dlc} bytes, but its frame format is not CAN FD`, m.line, mi);
		if (m.dlc > 8 && m.dlc <= 64 && ![12, 16, 20, 24, 32, 48, 64].includes(m.dlc)) add('warn', `${m.name}: CAN FD has no ${m.dlc}-byte length (12, 16, 20, 24, 32, 48 or 64)`, m.line, mi);
		const seen = new Set(), bits = [];
		for (const s of m.signals) {
			if (seen.has(s.name)) add('error', `${m.name}: two signals are named ${s.name}`, s.line, mi, s.name); seen.add(s.name);
			if (!(s.len >= 1 && s.len <= 64)) add('error', `${m.name}.${s.name}: length ${s.len} bits (1 to 64)`, s.line, mi, s.name);
			if (s.float && s.len !== s.float) add('error', `${m.name}.${s.name}: a ${s.float === 64 ? 'double' : 'float'} must be ${s.float} bits, not ${s.len}`, s.line, mi, s.name);
			const b = bitsOf(s), lim = m.dlc * 8;
			if (b.some((x) => x < 0 || x >= lim)) add('error', `${m.name}.${s.name} runs past the ${m.dlc}-byte frame`, s.line, mi, s.name);
			if (s.min != null && s.max != null && s.min > s.max) add('warn', `${m.name}.${s.name}: minimum ${s.min} is above maximum ${s.max}`, s.line, mi, s.name);
			if (s.factor === 0) add('warn', `${m.name}.${s.name}: factor 0`, s.line, mi, s.name);
			if (db.format === 'dbc') for (const r of s.receivers) if (!nodes.has(r)) { add('info', `${m.name}.${s.name}: receiver ${r} is not in the node list`, s.line, mi, s.name); break; }
			if (s.muxSignal && !m.signals.some((x) => x.name === s.muxSignal)) add('error', `${m.name}.${s.name}: multiplexor ${s.muxSignal} is not in the message`, s.line, mi, s.name);
			bits.push([s, new Set(b)]);
		}
		for (let i = 0; i < bits.length; i++) for (let j = i + 1; j < bits.length; j++) {
			const [a, A] = bits[i], [c, C] = bits[j];
			if (!together(a, c)) continue;
			let hit = 0; for (const x of A) if (C.has(x)) hit++;
			if (hit) add('error', `${m.name}: ${a.name} and ${c.name} share ${hit} bit${hit === 1 ? '' : 's'}`, c.line, mi, c.name);
		}
	});
	return db;
}
export const hexId = (m) => '0x' + m.id.toString(16).toUpperCase().padStart(m.ext ? 8 : 3, '0');

/* ---------- decode ---------- */
// bytes: a Uint8Array (may be shorter than the message: the signals past it read as missing). Answers one row per signal:
// { name, raw (string, exact), phys (number), text (value table), unit, active (false: another multiplex value is selected), missing }
export function decode(m, bytes) {
	const by = new Map(), memo = new Map(); for (const s of m.signals) if (!by.has(s.name)) by.set(s.name, s); // memo by the signal itself: two of one name still decode apart
	const rawOf = (s) => {
		if (memo.has(s)) return memo.get(s);
		const b = bitsOf(s); let r = 0n, miss = false; // b: Motorola most significant first, Intel least significant first
		const msbFirst = s.order === 'be' ? b : b.slice().reverse();
		for (const x of msbFirst) { const byte = x >> 3; if (x < 0 || byte >= bytes.length) { miss = true; break; } r = (r << 1n) | BigInt((bytes[byte] >> (x & 7)) & 1); }
		const out = { miss, raw: r }; memo.set(s, out); return out;
	};
	const active = (s, depth = 0) => {
		if (!s.muxSignal || depth > 8) return true;
		const p = by.get(s.muxSignal); if (!p) return false;
		const pr = rawOf(p); if (pr.miss || !active(p, depth + 1)) return false;
		return Boolean(s.muxIds?.includes(Number(pr.raw)));
	};
	return m.signals.map((s) => {
		const { miss, raw } = rawOf(s), on = active(s), n = Math.min(s.len, 64);
		let val = raw, phys = NaN, rawText = '';
		if (!miss && n > 0) {
			if (s.float === 32 && n === 32) { const dv = new DataView(new ArrayBuffer(4)); dv.setUint32(0, Number(raw)); val = dv.getFloat32(0); rawText = String(val); phys = val * s.factor + s.offset; }
			else if (s.float === 64 && n === 64) { const dv = new DataView(new ArrayBuffer(8)); dv.setBigUint64(0, raw); val = dv.getFloat64(0); rawText = String(val); phys = val * s.factor + s.offset; }
			else { if (s.signed) val = BigInt.asIntN(n, raw); rawText = val.toString(); phys = Number(val) * s.factor + s.offset; }
		}
		const label = !miss && !s.float ? s.values.find(([k]) => Number.isFinite(k) && BigInt(Math.trunc(k)) === val)?.[1] ?? null : null;
		return { name: s.name, raw: rawText, phys: miss ? null : round(phys), text: label, unit: s.unit, active: on, missing: miss };
	});
}
// a scaled value without float noise (0.1 * 3 = 0.30000000000000004 shows as 0.3)
const round = (v) => (Number.isFinite(v) && !Number.isInteger(v) ? Number(v.toPrecision(12)) : v);

// "12 34 ab", "1234AB", "0x12,0x34", "12:34" → bytes (null when it is not hex)
export function parseHex(s) {
	const t = String(s).trim().replace(/0x/gi, ' ').replace(/[\s,:;.\-_]+/g, ' ').trim();
	if (!t) return new Uint8Array(0);
	const parts = t.includes(' ') ? t.split(' ') : t.match(/.{1,2}/g);
	if (parts.some((p) => !/^[0-9a-f]{1,2}$/i.test(p))) return null;
	if (!t.includes(' ') && t.length % 2) return null;
	return Uint8Array.from(parts.map((p) => parseInt(p, 16)));
}
// "0x18FEF100", "18FEF100h", "18FEF100", "418" (decimal; the Decode tab also tries it as hex) → { id, ext } (over 0x7FF, or 8 hex digits, is extended)
export function parseId(s) {
	const t = String(s).trim().replace(/\s+/g, '');
	let v = NaN, digits = 0;
	if (/^0x[0-9a-f]+$/i.test(t)) { v = parseInt(t.slice(2), 16); digits = t.length - 2; }
	else if (/^[0-9a-f]+h$/i.test(t)) { v = parseInt(t.slice(0, -1), 16); digits = t.length - 1; }
	else if (/^\d+$/.test(t) && t.length < 8 && !(t.length > 1 && t[0] === '0')) v = Number(t); // decimal, unless written like hex (00000123, 0123)
	else if (/^[0-9a-f]+$/i.test(t)) { v = parseInt(t, 16); digits = t.length; }
	if (!Number.isFinite(v) || v < 0 || v > 0x1FFFFFFF) return null;
	return { id: v, ext: v > 0x7FF || digits >= 8 };
}
