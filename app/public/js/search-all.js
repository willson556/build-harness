/* Files and meetings in the sidebar's search (Ben's task board 2026-12-01: "make ctrl-g into a general search that searches transcripts and
   recently viewed files, meetings, etc"; merged into the sidebar's one search box on 2026-12-02, Ben's design review: the separate ⌃G palette
   is gone, ⌃G now focuses that box). The chats are the sidebar list itself (POST /api/search, js/sidebar.js); this module is the section
   below them, "Files and meetings". Each source is asked on its own and painted when it answers, newest query wins:
     Files you opened GET /api/recent-files (each file the viewer showed, any device; lib/recent-files.mjs)
     Files Claude touched GET /api/touched-files (Read/Edit/Write calls in any chat, from the same index)
     Meetings         GET /api/meetings?q= (title, minutes and transcript)
     Related          GET /api/similar?q= (2026-12-03: chats, meetings and files close in meaning, from a small local model,
                      lib/semantic.mjs), FIRST, right under the first 5 word-matched chats; leaves out what the word search lists
   A few rows per source with "Show more". Loaded on the first keystroke by sidebar.js (import()), so nothing here costs the page's boot. */
import { h, api, ago } from '/js/core.js';
import { folderColor, identicon } from '/js/marks.js';

const DEBOUNCE_MS = 140;
const SRC = [
	{ key: 'similar', title: 'Related', n: 5 }, // chats, meetings and files close in meaning (GET /api/similar, lib/semantic.mjs), right under the first word matches (Ben, 2026-12-03)
	{ key: 'opened', title: 'Files you opened', n: 4 },
	{ key: 'touched', title: 'Files Claude touched', n: 4 },
	{ key: 'meetings', title: 'Meetings', n: 4 },
];
const STEP = 8; // "Show more" asks this many more of one source
const svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = { // fixed markup, never data
	file: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
	edit: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 16l1-3 4-4 2 2-4 4z"/>'),
	dir: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
	meeting: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
};

const dirOf = (p) => { const i = p.replace(/[/\\]+$/, '').search(/[/\\][^/\\]*$/); return i > 0 ? p.slice(0, i) : ''; };
const tildify = (p) => p.replace(/^\/home\/[^/]+(?=\/|$)/, '~');

/* createExtras(ctx) -> { el, query(q), clear(), rows, sel, select(i), open(i), pop(i), pend, fresh() }
   ctx: { openViewer, go, popTarget, onChange, done }. `el` goes into the sidebar list (hidden while empty); `rows` are the rows drawn, in order, each
   { el, kind, ... }; onChange() runs after every paint (rows added or gone); done() after a row was opened. */
export function createExtras(ctx) {
	const secs = Object.fromEntries(SRC.map((s) => [s.key, { ...s, el: h('div', { class: 'sa-sec', hidden: true }), items: null, total: 0, err: null }]));
	const head = h('div', { class: 'slabel' }, 'Files and meetings');
	const el = h('div', { class: 'sa-ext', hidden: true }, head, ...SRC.map((s) => secs[s.key].el));
	const st = { el, rows: [], sel: -1, seq: 0, t: 0, q: '', pend: Promise.resolve() };
	const fresh = () => SRC.every((x) => secs[x.key].q === st.q);
	st.fresh = fresh;
	st.query = (q) => { // the sidebar's box changed (debounced here: the chat search above answers per key)
		q = q.trim(); clearTimeout(st.t);
		if (q === st.q && fresh()) return;
		st.q = q; el.classList.add('stale');
		let ok; st.pend = new Promise((r) => { ok = r; });
		st.t = setTimeout(() => run(q).then(ok), DEBOUNCE_MS);
	};
	st.clear = () => { clearTimeout(st.t); st.seq++; st.q = ''; for (const k in secs) Object.assign(secs[k], { items: null, total: 0, err: null, q: null, n: SRC.find((x) => x.key === k).n }); st.rows = []; st.sel = -1; el.hidden = true; el.classList.remove('stale'); for (const k in secs) secs[k].el.replaceChildren(); };
	st.select = (i) => { st.rows[st.sel]?.el.classList.remove('sel'); st.sel = i; const r = st.rows[i]; if (r) { r.el.classList.add('sel'); r.el.scrollIntoView({ block: 'nearest' }); } };
	st.open = (i) => { const r = st.rows[i]; if (r) open(r); };
	st.pop = (i) => { const r = st.rows[i]; if (r) pop(r); };
	// ⌘-click or ⌃/⌘Enter: in a window of its own, the search stays (Ben's task board, 2026-12-03; shell.js popTarget)
	const pop = (r) => ctx.popTarget?.(r.kind === 'file' ? { fp: r.path } : { route: r.kind === 'chat' ? `#/s/${r.id}` : `#/meetings/${r.mid}` });
	function open(r) {
		if (r.kind === 'file') ctx.openViewer(r.path); else if (r.kind === 'chat') ctx.go(`#/s/${r.id}`); else ctx.go(`#/meetings/${r.mid}`);
		ctx.done();
	}
	async function run(q) {
		const seq = ++st.seq, enc = encodeURIComponent(q);
		const ask = (key, p, pick) => p.then((r) => pick(r), (e) => ({ err: e.message || 'failed' })).then((res) => {
			if (seq !== st.seq) return; // a newer query, or cleared
			Object.assign(secs[key], { items: res.items || null, total: res.total || 0, err: res.err || null, pending: res.pending || 0, q });
			paint();
		});
		return Promise.all([
			ask('similar', api('GET', `/api/similar?q=${enc}&limit=${secs.similar.n}&all=${ctx.all?.() ? 1 : 0}`), (r) => ({ items: r.items || [], total: r.total || 0 })),
			ask('opened', api('GET', `/api/recent-files?q=${enc}&limit=${secs.opened.n}`), (r) => ({ items: r.items, total: r.total })),
			ask('touched', api('GET', `/api/touched-files?q=${enc}&limit=${secs.touched.n}`), (r) => ({ items: r.files, total: r.total, pending: r.pending })),
			ask('meetings', api('GET', `/api/meetings?q=${enc}&limit=${secs.meetings.n + 1}`), (r) => ({ items: (r.meetings || []).slice(0, secs.meetings.n), total: (r.meetings || []).length })), // one extra: knows whether there is more
		]);
	}
	// rebuilds every section from what has arrived; the selection stays on the same thing when it is still listed
	function paint() {
		const was = st.rows[st.sel]?.key;
		st.rows = []; let any = false;
		// a related file or meeting that a section below already lists by its words is shown there only
		const listed = new Set(); for (const k of ['opened', 'touched']) for (const it of secs[k].items || []) listed.add('f:' + it.path); for (const it of secs.meetings.items || []) listed.add('m:' + it.mid);
		for (const s of SRC) {
			const sec = secs[s.key]; sec.el.replaceChildren();
			if (sec.items == null && !sec.err) { sec.el.hidden = true; continue; }
			// meaning hits already listed above (the same file or meeting) are left out before deciding whether the section shows at all
			const items = s.key !== 'similar' ? sec.items || [] : (sec.items || []).filter((it) => !(it.kind === 'file' && listed.has('f:' + it.path)) && !(it.kind === 'meeting' && listed.has('m:' + it.mid)));
			const reading = sec.pending > 0 && s.key === 'touched' ? h('div', { class: 'sa-none' }, `Still reading ${sec.pending} chat${sec.pending === 1 ? '' : 's'}…`) : null; // the index is filling (after a restart or deploy)
			if (!items.length && !sec.err && !reading) { sec.el.hidden = true; continue; } // an empty source takes no room
			sec.el.hidden = false; any = true;
			sec.el.append(s.key === 'similar' ? h('div', { class: 'slabel sa-rel' }, s.title) : h('h3', null, s.title)); // Related: a quiet label like the list's own (Ben, 2026-12-03: "low profile")
			if (sec.err) { sec.el.append(h('div', { class: 'sa-none' }, `Could not search: ${sec.err}`)); continue; }
			if (reading) sec.el.append(reading);
			for (const it of items) { const r = row(s.key, it); if (!r) continue; r.idx = st.rows.length; st.rows.push(r); sec.el.append(r.el); }
			if (sec.total > (sec.items || []).length) sec.el.append(h('button', { class: 'jobmore sa-more', type: 'button', onclick: () => { sec.n += STEP; run(st.q); } }, `Show more ${s.title.toLowerCase()}`)); // asks again with a bigger limit
		}
		head.textContent = 'Files and meetings'; head.hidden = !secs.similar.el.hidden; // Related carries its own label; no group header above it
		el.hidden = !any; el.classList.toggle('stale', !fresh());
		const keep = was ? st.rows.findIndex((r) => r.key === was) : -1;
		if (keep >= 0) { st.sel = keep; st.rows[keep].el.classList.add('sel'); } else st.sel = -1;
		ctx.onChange();
	}
	function row(src, it) {
		let r, main, sub, side = null, lead = null;
		const said = it?.snip && it.who !== 'title' ? ` · ${it.who === 'you' ? 'you: ' : ''}${it.snip}` : ''; // the closest passage (meaning search)
		if (src === 'similar' && it?.kind === 'chat') {
			if (!it.id) return null;
			r = { kind: 'chat', id: it.id, key: 'c:' + it.id };
			lead = h('span', { class: 'sa-ic' }, identicon(it.id)); // the chat's own mark, as in the list
			main = it.title || 'Chat';
			sub = [it.project || 'home', said];
			side = it.last ? ago(it.last) : null;
		} else if (src === 'similar' && it?.kind === 'file') {
			if (!it.path) return null;
			r = { kind: 'file', path: it.path, key: 'f:' + it.path };
			lead = h('span', { class: 'sa-ic', html: ICON.file });
			main = it.name || it.path;
			sub = [tildify(dirOf(it.path) || it.path), said];
		} else if (src === 'similar') {
			if (it?.kind !== 'meeting' || !it.mid) return null;
			r = { kind: 'meeting', mid: it.mid, key: 'm:' + it.mid };
			lead = h('span', { class: 'sa-ic', html: ICON.meeting });
			main = it.title || 'Meeting';
			sub = [it.project || 'unfiled', said];
			side = it.start ? ago(it.start) : null;
		} else if (src === 'opened' || src === 'touched') {
			if (!it?.path) return null;
			r = { kind: 'file', path: it.path, key: `${src}:${it.path}` };
			lead = h('span', { class: 'sa-ic', html: it.kind === 'dir' ? ICON.dir : src === 'touched' && it.edit ? ICON.edit : ICON.file });
			main = it.name || it.path;
			const where = tildify(dirOf(it.path) || it.path);
			sub = src === 'touched' ? [it.edit ? 'changed' : 'read', it.title ? ` in “${it.title}”` : '', ' · ', where] : [where, it.n > 1 ? ` · opened ${it.n}×` : ''];
			side = it.at ? ago(it.at) : null;
		} else {
			r = { kind: 'meeting', mid: it.mid, key: 'm:' + it.mid };
			lead = h('span', { class: 'sa-ic' + (it.live ? ' live' : ''), html: ICON.meeting, title: it.live ? 'Going on now' : null });
			main = it.title || 'Meeting';
			const mins = it.durationMs ? Math.max(1, Math.round(it.durationMs / 60000)) : 0;
			sub = [it.project || 'unfiled', mins ? ` · ${mins} min` : '', it.hasMinutes ? ' · minutes' : ''];
			side = it.start ? ago(it.start) : null;
		}
		const fc = src === 'meetings' ? folderColor(it.project) : null;
		r.el = h('div', { class: 'sa-row', role: 'option', 'aria-selected': 'false', onclick: (e) => (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey ? pop(r) : open(r)) },
			lead, h('span', { class: 'sa-tx' }, h('span', { class: 'sa-main' }, main), h('span', { class: 'sa-sub', style: fc ? `--fc:${fc}` : null }, sub)), side ? h('span', { class: 'sa-when' }, side) : null);
		return r;
	}
	return st;
}
