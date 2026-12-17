// What's new (#/whats-new; docs/proposal docs/research/2026-12-15-release-notes-proposal.md §4 and §5, server: lib/release-notes.mjs and
// routes/release-notes.mjs): the page that lists the notes of every deploy and update, the toast that says "Updated · N new things",
// and the two Settings rows. Loaded on first use (shell.js: the first beat that carries a newer note id, the #/whats-new route, Settings),
// so the page boot pays nothing. Nothing happens at load: initWhatsNew(ctx) is called once by shell.js.
import { emptyState, h, $, api, toast, fail, lsGet, lsSet } from '/js/core.js';
import { icon } from '/js/icons.js';
const TOLD = 'wn-told'; // the newest note id this device has toasted or shown
const PAGE = 30;
const when = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function dayName(at) {
	const d = new Date(at), t = new Date(), y = new Date(); y.setDate(t.getDate() - 1);
	const same = (a, b) => a.toDateString() === b.toDateString();
	return same(d, t) ? 'Today' : same(d, y) ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', ...(d.getFullYear() === t.getFullYear() ? {} : { year: 'numeric' }) });
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function initWhatsNew(ctx) {
const { S, $app, go, syncViewSel, loadSessions, canToast } = ctx;
const WN = { on: false, built: false, entries: [], more: false, next: 0, latest: 0, areas: [], filter: 'all', last: null, open: new Set(), seq: 0, told: false, key: null };

function build() {
	if (WN.built) return; WN.built = true;
	$('wnview').append(
		h('header', { class: 'bd-top' },
			h('button', { id: 'wn-menu', class: 'icon', type: 'button', 'aria-label': 'Chats', onclick: () => { $app.classList.add('drawer-open'); loadSessions(); } }, icon('menu')),
			h('b', { class: 'bd-title' }, 'What’s new'),
			h('button', { id: 'wn-close', class: 'icon', type: 'button', 'aria-label': 'Back', title: 'Back (Esc)', onclick: back }, icon('close'))),
		h('div', { id: 'wn-chips', class: 'wn-chips', role: 'radiogroup', 'aria-label': 'Show' }),
		h('div', { id: 'wn-list', class: 'wn-list' }));
}
function back() { go(WN.last ? `#/s/${WN.last}` : '#/'); }
function onKey(e) { if (e.key === 'Escape' && WN.on && $('sheet').hidden && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && !e.defaultPrevented) { e.preventDefault(); back(); } }

function show(on) {
	if (on === WN.on) return; WN.on = on;
	if (on) build();
	$('wnview').hidden = !on; $app.classList.toggle('wning', on); syncViewSel();
	if (on) { WN.last = S.current || WN.last; $app.classList.remove('drawer-open'); WN.told = false; addEventListener('keydown', onKey); load(true); }
	else removeEventListener('keydown', onKey);
}

async function load(reset) {
	const seq = ++WN.seq, offset = reset ? 0 : WN.next;
	let d; try { d = await api('GET', `/api/release-notes?offset=${offset}&limit=${PAGE}`); } catch (e) { if (seq === WN.seq && WN.on) { if (reset) $('wn-list').replaceChildren(emptyState('Could not load the updates.', e.message)); else fail(e); } return; }
	if (seq !== WN.seq || !WN.on) return;
	// an entry that arrived between pages shifts the offset: no repeats
	WN.entries = reset ? d.entries : WN.entries.concat(d.entries.filter((e) => !WN.entries.some((x) => x.id === e.id))); WN.more = d.more; WN.next = d.next; WN.latest = d.latest; WN.areas = d.areas || [];
	paint();
	if (!WN.told && d.latest) { WN.told = true; lsSet(TOLD, String(d.latest)); api('POST', '/api/release-notes/seen', { upTo: d.latest }).catch(() => {}); } // the bars stay until you leave: this paint already used the old flags
}

// the notes of one entry that the filter lets through
const keep = (n) => WN.filter === 'all' || (WN.filter === 'new' ? !n.fixed : WN.filter === 'fixed' ? n.fixed : n.area === WN.filter);
function chips() {
	const seen = new Set(); for (const e of WN.entries) for (const n of e.notes) if (n.area) seen.add(n.area);
	const names = [...WN.areas.filter((a) => seen.has(a)), ...[...seen].filter((a) => !WN.areas.includes(a))];
	const all = [['all', 'All'], ['new', 'New'], ['fixed', 'Fixed'], ...names.map((a) => [a, a])];
	$('wn-chips').replaceChildren(...all.map(([k, name]) => h('button', { type: 'button', class: 'chip-f' + (k === WN.filter ? ' on' : ''), role: 'radio', 'aria-checked': String(k === WN.filter), onclick: () => { WN.filter = k; paint(); } }, name)));
}
function noteRow(e, n, i) {
	const key = `${e.id}:${i}`, open = WN.open.has(key);
	const row = h('button', { type: 'button', class: 'wn-note' + (n.generated ? ' gen' : '') + (open ? ' open' : ''), 'aria-expanded': String(open),
		onclick: () => { if (WN.open.has(key)) WN.open.delete(key); else WN.open.add(key); paint(); } },
		h('span', { class: 'bd-tag wn-area' + (n.fixed ? ' fixed' : '') }, n.fixed ? 'Fixed' : n.area || 'Other'),
		h('span', { class: 'wn-text' }, n.text, n.generated ? h('span', { class: 'wn-sum' }, ' (summarised)') : null));
	if (!open) return row;
	const more = [n.fixed && n.area ? h('span', { class: 'bd-tag' }, n.area) : null, n.subject ? h('code', { class: 'wn-subject' }, n.subject) : null, n.sha ? h('code', { class: 'wn-sha' }, n.sha.slice(0, 9)) : null,
		n.chat ? h('a', { class: 'wn-chat', href: `#/s/${n.chat}` }, 'Open the chat that made this') : null].filter(Boolean);
	return h('div', { class: 'wn-notewrap' }, row, h('div', { class: 'wn-more' }, more.length ? more : h('span', { class: 'sub' }, 'No more detail for this one.')));
}
function entryEl(e) {
	const notes = e.notes.map((n, i) => [n, i]).filter(([n]) => keep(n));
	if (WN.filter !== 'all' && !notes.length) return null;
	const n = e.commits || e.notes.length;
	const head = [h('span', { class: 'wn-time' }, when(e.at))];
	if (e.kind === 'rollback') head.push(h('b', null, 'Rolled back'), e.reason ? h('span', { class: 'wn-meta' }, e.reason) : null);
	else if (e.kind === 'history') head.push(h('b', null, 'Earlier work'), h('span', { class: 'wn-meta' }, plural(n, 'change')));
	else { head.push(h('span', { class: 'wn-meta' }, plural(n, 'change'))); if (e.kind === 'update' && e.version) head.push(h('span', { class: 'wn-meta' }, e.version)); else if (e.to) head.push(h('code', { class: 'wn-sha' }, e.to.slice(0, 9))); }
	const el = h('div', { class: 'wn-entry' + (e.unseen ? ' unseen' : ''), 'data-id': e.id }, h('div', { class: 'wn-eh' }, head));
	for (const [note, i] of notes) el.append(noteRow(e, note, i));
	if (!e.notes.length && e.quiet && e.kind !== 'rollback') el.append(h('details', { class: 'wn-quiet' }, h('summary', null, plural(e.quiet, 'behind-the-scenes change'))));
	else if (e.quiet && WN.filter === 'all') el.append(h('div', { class: 'wn-meta wn-pend' }, `${plural(e.quiet, 'behind-the-scenes change')} too`));
	if (e.pending) el.append(h('div', { class: 'wn-meta wn-pend' }, `writing notes for ${plural(e.pending, 'change')}…`));
	return el;
}
function paint() {
	chips();
	const box = $('wn-list'), els = []; let day = '';
	for (const e of WN.entries) {
		const el = entryEl(e); if (!el) continue;
		const d = dayName(e.at); if (d !== day) { day = d; els.push(h('h3', { class: 'wn-day' }, d)); }
		els.push(el);
	}
	if (!els.length) els.push(emptyState(WN.entries.length ? 'Nothing here for this filter.' : 'No updates recorded yet.', WN.entries.length ? null : 'Each update build gets is listed here, newest first.'));
	if (WN.more) els.push(h('div', { class: 'wn-older' }, h('button', { class: 'pill-btn', type: 'button', onclick: (ev) => { ev.currentTarget.disabled = true; load(false); } }, 'Show older')));
	box.replaceChildren(...els);
}

/* ---------- the toast ----------
   shell.js calls beat(n) when a feed beat (or a {t:'notes'} event) carries a note id newer than this device's wn-told; the comparison
   is there, so a beat that has nothing new costs a number check. Not over a sheet, a live conversation, a listening meeting or a
   half-answered card (ctx.canToast = checkVersion's guards): it waits for the next beat. */
let busy = false;
async function beat(n) {
	if (busy) return;
	const told = Number(lsGet(TOLD)) || 0; if (!(n > told) || !canToast()) return;
	busy = true;
	try {
		const u = await api('GET', '/api/release-notes/unseen' + (told ? `?after=${told}` : '?fresh=1'));
		if (u.tell === 'off' || !u.count || WN.on) { lsSet(TOLD, String(u.latest || n)); return; }
		if (!canToast()) return; // the next beat tries again
		const f = u.first?.[0], rest = u.count - (u.first?.length || 0);
		lsSet(TOLD, String(u.latest));
		toast(h('span', { class: 'wn-toast' }, h('b', null, `Updated · ${plural(u.count, 'new thing')}`),
			f ? h('span', null, f.area && !f.fixed ? `${f.area}: ${f.text}` : f.fixed ? `Fixed: ${f.text}` : f.text) : null, rest > 0 ? h('span', { class: 'wn-meta' }, `and ${rest} more`) : null),
		{ label: 'What’s new', ms: 8000, run: () => go('#/whats-new') });
	} catch {} finally { busy = false; }
}

/* ---------- App Settings ----------
   Settings builds its sheet at once and calls this after it is up: the "What's new" button under Address and version (with the unseen
   count) and "Tell me about updates" under Notifications. */
async function settings({ row, tell, radioList, closeSheet, again }) {
	let u; try { u = await api('GET', '/api/release-notes/unseen'); } catch { return; }
	row.replaceChildren(h('button', { class: 'pill-btn mt-3', type: 'button', onclick: () => { closeSheet(); go('#/whats-new'); } }, 'What’s new', u.count ? h('span', { class: 'bd-tag wn-count' }, String(u.count)) : null));
	const pick = async (it) => { try { await api('POST', '/api/release-notes/settings', { tell: it.value }); toast('Saved.'); again(); } catch (e) { fail(e); } };
	tell.replaceChildren(h('div', { class: 'sub mb-3' }, 'Tell me about updates'),
		radioList('Tell me about updates', [['push', 'In the app and as a push'], ['app', 'In the app only'], ['off', 'Off']].map(([value, name]) => ({ value, name, on: u.tell === value })), pick));
}

return { show, back, beat, settings };
}
