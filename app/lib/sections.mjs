/* Custom sidebar sections (Ben, 2026-12-10, task board: "allow for making new arbitrary sections in the sidebar that i can categorize
   chats into and collapse them"). Sections are his own categories, independent of projects and accounts: a name, an optional colour
   (one of the 12 project-palette hues) and an optional icon, in an order he sets.
   Storage, in build's store (DATA_DIR/meta.json, backed up with the rest of the state):
     store.data.sections = { v: 1, list: [{ id, name, hue, icon, at }] }   the definitions, in sidebar order
     store.data.sessions[<chat id>].section = <section id>                 membership: a chat is in at most ONE section
   Migration-safe: a missing or malformed block reads as no sections (a malformed one is kept aside as sectionsBad, never thrown away),
   unknown fields on a section are kept, and a newer `v` than this code knows is left untouched (read-only: every write refuses with 409)
   so an older build after a rollback cannot damage it. A chat's `section` naming a section that no longer exists counts as none.
   Order inside a section (Ben, 2026-12-11: "Chats inside a section"): each filed chat's meta has `sectOrder` (smallest first); a newly filed chat goes
   to the bottom (max + 1); a chat from before this has none and is drawn after the ordered ones, newest first, until he reorders.
   One order for the groups under Pinned (Ben, 2026-12-11: "custom sections should also be able to be reordered amongst projects"):
   `layout` = ['p:<pinned project name>' | 's:<section id>', ...]. It only says how the two kinds interleave; each kind's own relative
   order stays its list's (pinnedProjects in prefs, `list` here), and the page fills the slots from those (js/sections.js layout()).
   Deleting a section only clears its chats' `section` (they go back to their project grouping); remove() returns what restore() needs
   for Undo. Nothing here pings the feed: the route does, once per request (the page reloads the chat list, which carries the list). */
import { randomUUID } from 'node:crypto';

export const SECTIONS_V = 1, SECTIONS_MAX = 40, SECTION_NAME_MAX = 60, SECTION_HUES = 12;
// the icons a section may show beside its name (names in public/js/icons.js; a small set so the header stays calm)
export const SECTION_ICONS = ['pin', 'clock', 'code', 'chart', 'bubble', 'globe', 'file', 'files', 'desktop', 'terminal', 'meeting', 'bell', 'link', 'edit'];
const ID = /^[a-z0-9]{6,40}$/;

const err = (status, message) => Object.assign(new Error(message), { status });
export function cleanName(v) {
	if (typeof v !== 'string') throw err(400, 'name: a text of 1 to 60 characters');
	const n = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
	if (!n || n.length > SECTION_NAME_MAX) throw err(400, `name: 1 to ${SECTION_NAME_MAX} characters`);
	return n;
}
export function cleanHue(v) {
	if (v === null || v === undefined || v === '') return null;
	if (!Number.isInteger(v) || v < 0 || v >= SECTION_HUES) throw err(400, `hue: 0 to ${SECTION_HUES - 1}, or null for the name's own colour`);
	return v;
}
export function cleanIcon(v) {
	if (v === null || v === undefined || v === '') return null;
	if (!SECTION_ICONS.includes(v)) throw err(400, `icon: one of ${SECTION_ICONS.join(', ')}, or null`);
	return v;
}
// one stored entry as the API shows it (unknown fields stay in the store, the page gets these)
const view = (s) => ({ id: s.id, name: s.name, hue: s.hue ?? null, icon: s.icon ?? null });
export const LAYOUT_MAX = 200, LAYOUT_KEY_MAX = 210;
// a group key: 'p:' + a pinned project's name, or 's:' + a section id
export function cleanLayout(v) {
	if (!Array.isArray(v) || v.length > LAYOUT_MAX) throw err(400, `layout: a list of up to ${LAYOUT_MAX} group keys`);
	const out = [];
	for (const k of v) { if (typeof k !== 'string' || k.length > LAYOUT_KEY_MAX || !/^(p:.+|s:[a-z0-9]{6,40})$/s.test(k)) throw err(400, 'layout: each key is p:<project> or s:<section id>'); if (!out.includes(k)) out.push(k); }
	return out;
}

export class Sections {
	constructor(store) {
		this.store = store;
		const d = store.data;
		const raw = d.sections;
		if (raw === undefined) d.sections = { v: SECTIONS_V, list: [] };
		else if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.list) || !Number.isInteger(raw.v)) {
			d.sectionsBad = raw; d.sections = { v: SECTIONS_V, list: [] }; store.saveSoon();
			console.error('[sections] the stored sections were not readable; kept as sectionsBad, starting with none');
		} else if (raw.v <= SECTIONS_V) { // this version or older: keep the entries that make sense
			const seen = new Set(), list = [];
			for (const s of raw.list) {
				if (!s || typeof s !== 'object' || !ID.test(String(s.id)) || seen.has(s.id) || typeof s.name !== 'string' || !s.name.trim()) continue;
				seen.add(s.id); list.push(s);
			}
			if (list.length !== raw.list.length || raw.v !== SECTIONS_V) { raw.list = list; raw.v = SECTIONS_V; store.saveSoon(); }
		}
	}
	get data() { return this.store.data.sections; }
	get readOnly() { return this.data.v > SECTIONS_V; }
	writable() { if (this.readOnly) throw err(409, 'the sections were saved by a newer build; this one only reads them'); }
	list() { return this.readOnly ? [] : this.data.list.map(view); }
	layout() { return this.readOnly || !Array.isArray(this.data.layout) ? [] : this.data.layout.slice(); }
	// the interleave of the groups under Pinned; the sections' own order follows the s: keys' order (the page keeps pinnedProjects in step)
	setLayout(keys) {
		this.writable();
		const L = cleanLayout(keys); this.data.layout = L;
		const ids = L.filter((k) => k.startsWith('s:')).map((k) => k.slice(2));
		if (ids.length) this.order(ids, { keepLayout: true }); else this.store.saveSoon();
		return this.layout();
	}
	// file order inside a section: `ids` first in that order, then its other chats as they were (ordered ones, then the rest newest first is the page's)
	orderChats(id, ids) {
		this.writable();
		if (!this.get(id)) throw err(404, 'no such section');
		if (!Array.isArray(ids) || ids.length > 2000) throw err(400, 'ids: a list of chat ids');
		const mine = Object.entries(this.store.data.sessions).filter(([, m]) => m?.section === id), by = new Map(mine);
		const out = [];
		for (const cid of ids) if (by.has(cid) && !out.includes(cid)) out.push(cid);
		const rest = mine.filter(([cid]) => !out.includes(cid)).sort(([, a], [, b]) => (a.sectOrder ?? Infinity) - (b.sectOrder ?? Infinity)).map(([cid]) => cid);
		out.push(...rest);
		out.forEach((cid, i) => { by.get(cid).sectOrder = i; });
		this.store.saveSoon();
		return out;
	}
	get(id) { return this.readOnly ? null : this.data.list.find((s) => s.id === id) || null; }
	// by id, or by name (exact, then case-insensitive, then a prefix only ONE section has): for buildctl and voice
	find(key) {
		const L = this.readOnly ? [] : this.data.list, k = String(key || '').trim(), lk = k.toLowerCase();
		if (!k) return null;
		const hit = L.find((s) => s.id === k) || L.find((s) => s.name === k) || L.find((s) => s.name.toLowerCase() === lk);
		if (hit) return hit;
		const pre = L.filter((s) => s.name.toLowerCase().startsWith(lk));
		if (pre.length > 1) throw err(400, `section "${k}" could be ${pre.map((s) => s.name).join(', ')}: give the full name`);
		return pre[0] || null;
	}
	// a chat's section id, or null (a stale id counts as none)
	of(chatId) { const id = this.store.session(chatId)?.section; return id && this.get(id) ? id : null; }
	create({ name, hue = null, icon = null, at = null, id = null } = {}) {
		this.writable();
		const L = this.data.list;
		if (L.length >= SECTIONS_MAX) throw err(400, `at most ${SECTIONS_MAX} sections`);
		const n = cleanName(name);
		if (L.some((s) => s.name.toLowerCase() === n.toLowerCase())) throw err(409, `there is already a section called ${n}`);
		const sid = id && ID.test(id) && !L.some((s) => s.id === id) ? id : randomUUID().replace(/-/g, '').slice(0, 12);
		const s = { id: sid, name: n, hue: cleanHue(hue), icon: cleanIcon(icon), at: Date.now() };
		L.splice(at == null ? L.length : Math.max(0, Math.min(L.length, Number(at) || 0)), 0, s);
		this.store.saveSoon();
		return view(s);
	}
	update(id, b = {}) {
		this.writable();
		const s = this.get(id); if (!s) throw err(404, 'no such section');
		if (b.name !== undefined) { const n = cleanName(b.name); if (this.data.list.some((x) => x !== s && x.name.toLowerCase() === n.toLowerCase())) throw err(409, `there is already a section called ${n}`); s.name = n; }
		if (b.hue !== undefined) s.hue = cleanHue(b.hue);
		if (b.icon !== undefined) s.icon = cleanIcon(b.icon);
		this.store.saveSoon();
		return view(s);
	}
	// the order: every id in `ids` first in that order, then any the caller did not know about, as they were
	order(ids, { keepLayout = false } = {}) {
		this.writable();
		if (!Array.isArray(ids)) throw err(400, 'ids: a list of section ids');
		const L = this.data.list, by = new Map(L.map((s) => [s.id, s])), out = [];
		for (const id of ids) { const s = by.get(id); if (s && !out.includes(s)) out.push(s); }
		for (const s of L) if (!out.includes(s)) out.push(s);
		this.data.list = out;
		if (!keepLayout && Array.isArray(this.data.layout)) { const inL = out.filter((s) => this.data.layout.includes('s:' + s.id)); let k = 0; this.data.layout = this.data.layout.map((x) => (x.startsWith('s:') && by.has(x.slice(2)) ? 's:' + inL[k++].id : x)); } // the layout's section slots take the new relative order
		this.store.saveSoon();
		return this.list();
	}
	move(id, index) { const ids = this.data.list.map((s) => s.id).filter((x) => x !== id); if (ids.length === this.data.list.length) throw err(404, 'no such section'); ids.splice(Math.max(0, Math.min(ids.length, index)), 0, id); return this.order(ids); }
	// delete: its chats keep everything but the membership. Returns what restore() takes for Undo.
	remove(id) {
		this.writable();
		const L = this.data.list, i = L.findIndex((s) => s.id === id); if (i < 0) throw err(404, 'no such section');
		const [s] = L.splice(i, 1), chats = [], orders = {};
		for (const [cid, m] of Object.entries(this.store.data.sessions)) if (m?.section === id) { delete m.section; chats.push(cid); if (m.sectOrder != null) orders[cid] = m.sectOrder; delete m.sectOrder; }
		const lay = Array.isArray(this.data.layout) ? this.data.layout.indexOf('s:' + id) : -1; if (lay >= 0) this.data.layout.splice(lay, 1);
		this.store.saveSoon();
		return { section: { ...view(s) }, at: i, chats, orders, layoutAt: lay };
	}
	// Undo a delete: the same id, place and chats (a chat filed elsewhere since keeps its new section)
	restore({ section, at, chats, orders = {}, layoutAt = -1 } = {}) {
		if (!section || typeof section !== 'object') throw err(400, 'restore: { section, at, chats }');
		const s = this.create({ name: section.name, hue: section.hue, icon: section.icon, at, id: section.id });
		for (const cid of Array.isArray(chats) ? chats : []) { const m = this.store.session(cid); if (m && !this.of(cid)) { m.section = s.id; if (Number.isFinite(orders?.[cid])) m.sectOrder = orders[cid]; } }
		if (Number.isInteger(layoutAt) && layoutAt >= 0 && Array.isArray(this.data.layout) && !this.data.layout.includes('s:' + s.id)) this.data.layout.splice(Math.min(layoutAt, this.data.layout.length), 0, 's:' + s.id);
		this.store.saveSoon();
		return s;
	}
	// file a chat (id must be a chat the store knows; the route makes sure) into a section, or out of its section with null
	assign(chatId, id, meta = {}) {
		this.writable();
		if (id !== null && !this.get(id)) throw err(404, 'no such section');
		const was = this.of(chatId);
		const m = this.store.upsertSession(chatId, { ...meta, ...(id ? { section: id } : {}) });
		if (!id) { delete m.section; delete m.sectOrder; }
		else if (was !== id) { // a newly filed chat goes to the bottom: chats there with no place yet (filed before 2026-12-11) get theirs first, newest first, as they are drawn
			const mates = Object.entries(this.store.data.sessions).filter(([cid, x]) => cid !== chatId && x?.section === id);
			let max = Math.max(-1, ...mates.map(([, x]) => (Number.isFinite(x.sectOrder) ? x.sectOrder : -1)));
			for (const [, x] of mates.filter(([, x]) => !Number.isFinite(x.sectOrder)).sort(([, a], [, b]) => (b.lastUserAt || b.createdAt || 0) - (a.lastUserAt || a.createdAt || 0))) x.sectOrder = ++max;
			m.sectOrder = max + 1;
		}
		this.store.saveSoon();
		return { was, now: id };
	}
}
