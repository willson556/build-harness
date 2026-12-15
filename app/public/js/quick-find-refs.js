/* Files, links and media in the Quick thought search (Ben, 2026-12-15: "can we have the quick thought suggestions also pull up relevant
   files and links and media?"; workshop docs/research/2026-12-15-quick-find-files-links-media.md, mockups
   a design prototype page). His picks: layout C (filter chips under the box, a media strip in All), sources
   pins + what is written in chats (plus the files he opened and the files Claude touched, already indexed), no "Send with this file";
   "make sure the quick search is still fully and intuitively keyboard navigable. make sure it isn't noisy and excludes missing files".
   The server does the choosing and the checking (GET /api/find/refs, lib/find-refs.mjs: one row per path or link, hidden and missing
   files left out); this module only shapes rows, tiles, the chip bar and the grid's arrow keys for js/quick-find.js. Nothing at load. */
import { h, ago, trunc, boxQ, tileSrc } from '/js/core.js';
import { identicon } from '/js/marks.js';
import { icon } from '/js/icons.js';

export const CHIPS = [['all', 'All'], ['chats', 'Chats'], ['file', 'Files'], ['link', 'Links'], ['media', 'Media']];
const HOW = { pinned: 'pinned', opened: 'you opened', edited: 'Claude edited', wrote: 'Claude wrote', linked: 'linked in chat', read: 'Claude read' };
const PER_ALL = 3, PER_CHIP = 20;

// the /api/find/refs answer -> rows for one kind (file | link | media)
export const refRows = (items, kind) => (items || []).filter((x) => x.kind === kind).map((x) => ({ key: 'r:' + x.key, kind: kind === 'media' ? 'tile' : 'ref', ref: x, acts: actsOf(x), act: 0 }));
const actsOf = (x) => ['Open', ...(x.chat ? ['Open its chat'] : []), x.kind === 'link' ? 'Copy link' : 'Copy path'];

/* the groups a chip shows of files, links and media. all: one strip of `cols` tiles, then 3 files and 3 links, each headed with its
   count and a button to its chip; a kind's chip: up to 20 of it (media as a grid). -> [{title, note, rows, grid?, chip?}] */
export function refGroups(refs, chip, cols) {
	const items = refs?.items || [], counts = refs?.counts || {}, out = [];
	const add = (kind, title, n) => {
		const rows = refRows(items, kind).slice(0, n); if (!rows.length) return;
		const total = Math.max(counts[kind] || 0, rows.length);
		out.push({ title, note: chip === 'all' && total > rows.length ? `${total} found` : null, rows, grid: kind === 'media', chip: chip === 'all' && total > rows.length ? kind : null });
	};
	if (chip === 'all') { add('media', 'Media', cols); add('file', 'Files', PER_ALL); add('link', 'Links', PER_ALL); }
	else add(chip, chip === 'file' ? 'Files' : chip === 'link' ? 'Links' : 'Media', PER_CHIP);
	return out;
}
// how many of each chip the view holds, for the chip bar
export function chipCounts(view) {
	const a = view?.api || {}, c = view?.extra?.refs?.counts || {}, chats = (a.chats || []).length + (a.projects || []).length + (view?.extra?.meetings || []).length;
	const n = { chats, file: c.file || 0, link: c.link || 0, media: c.media || 0 }, r = view?.extra?.refs;
	return { ...n, all: n.chats + n.file + n.link + n.media, more: r?.more || null, busy: r?.partial ? 'checking files…' : (r?.pending || 0) > 20 ? 'still indexing…' : '' }; // a streaming chat keeps a few in the index queue: only a real re-read says so
}

// the chip bar: a tab list the box keeps the keys for (Tab / Shift+Tab on the top row, ← → on a result row; js/quick-find.js onKey)
export function chipBar(onPick) {
	const btns = CHIPS.map(([k, label]) => h('button', { class: 'qf-chip', type: 'button', role: 'tab', tabindex: '-1', 'data-chip': k, 'aria-selected': 'false', onclick: () => onPick(k) }, h('span', null, label), h('span', { class: 'qf-cn' }, '')));
	const note = h('span', { class: 'qf-cnote', 'aria-live': 'polite' });
	const el = h('div', { class: 'qf-chips off', role: 'tablist', 'aria-label': 'Show', 'aria-hidden': 'true' }, ...btns, note); // .off keeps its height: nothing below moves when it shows (calm)
	el.addEventListener('mousedown', (e) => { if (e.button === 0) e.preventDefault(); }); // the caret stays in the box
	return {
		el,
		paint(on, chip, counts) {
			el.classList.toggle('off', !on); el.setAttribute('aria-hidden', String(!on)); if (!on) return;
			const busy = counts.busy || ''; if (note.textContent !== busy) note.textContent = busy; // after an update every chat is read again once
			for (const b of btns) {
				const k = b.dataset.chip, n = counts[k] || 0, sel = k === chip;
				b.classList.toggle('on', sel); b.classList.toggle('none', !n && k !== 'all'); b.setAttribute('aria-selected', String(sel));
				const t = counts.more?.[k] ? `${n}+` : String(n); if (b.lastChild.textContent !== t) b.lastChild.textContent = t;
				if (sel && el.scrollWidth > el.clientWidth) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		},
	};
}
// the next chip, skipping the empty ones (All is never empty: it says "nothing found")
export function nextChip(chip, dir, counts) {
	const ks = CHIPS.map(([k]) => k); let i = ks.indexOf(chip);
	for (let n = 0; n < ks.length; n++) { i = (i + dir + ks.length) % ks.length; if (ks[i] === 'all' || counts[ks[i]]) return ks[i]; }
	return 'all';
}
export const chipName = (k) => CHIPS.find(([c]) => c === k)?.[1] || k;

/* ↓ ↑ ← → with a grid of tiles among the rows: rows[i].grid = {g, at, n} (which grid, place in it, its size), cols from the drawn
   grid. ↓ from a tile: the same column a line down, else the first row after the grid; ↑: a line up, else the row before it; ← →
   along the grid (null: not a tile, the caller decides). A row above the grid ↓ lands on its first tile, a row below ↑ on its last. */
export function gridMove(rows, sel, key, cols) {
	const r = rows[sel], gi = r?.grid;
	if (key === 'ArrowLeft' || key === 'ArrowRight') { if (!gi) return null; const to = gi.at + (key === 'ArrowLeft' ? -1 : 1); return to < 0 || to >= gi.n ? sel : sel - gi.at + to; }
	if (!gi) return key === 'ArrowDown' ? sel + 1 : sel - 1;
	if (key === 'ArrowDown') {
		const to = gi.at + cols; if (to < gi.n) return sel + cols;
		if (Math.floor(gi.at / cols) < Math.floor((gi.n - 1) / cols)) return sel - gi.at + gi.n - 1; // a short last line below: its last picture
		const after = sel - gi.at + gi.n; return after < rows.length ? after : sel; // the last line: out of the grid, or stay when nothing is below
	}
	const to = gi.at - cols; return to >= 0 ? sel - cols : sel - gi.at - 1;
}

// what a file, link or media row shows: { lead, name, sub, side, tags } (js/quick-find.js rowEl draws it like a chat row: three fixed lines)
export function refParts(x, { masked }) {
	const lead = h('span', { class: 'qf-ic' }, icon(x.kind === 'link' ? 'globe' : x.dir ? 'files' : 'file', 16));
	const sub = h('span', { class: 'qf-sub1' }, ...(x.kind === 'link' ? masked(x.show) : [x.show || x.path || '']));
	return { lead, name: linkName(x), sub, side: x.at ? ago(x.at) : null, tags: [howChip(x), fromChip(x)] };
}
// a link written bare (its text is the address): its site and path as the name, the address itself on the line below
const linkName = (x) => { if (x.kind !== 'link' || (x.name && x.name !== x.href && x.name !== x.show)) return x.name || x.show; try { const u = new URL(x.href); return (u.host + u.pathname).replace(/\/$/, ''); } catch { return x.show; } };
const howChip = (x) => h('span', { class: 'qf-tag' + (x.how?.[0] === 'pinned' ? ' ok' : ' why') }, HOW[x.how?.[0]] || x.how?.[0] || '');
const fromChip = (x) => (x.chat ? h('span', { class: 'qf-tag qf-from', title: `From “${x.chat.title}”` }, identicon(x.chat.id, x.chat.mark), trunc(x.chat.title || 'a chat', 40)) : null);

// a media tile: the picture itself (cut to a square at the tile's size), a video or sound mark, the name over a shade
export function tileEl(x, sid) {
	const px = 140, kind = x.media || 'image';
	const src = kind !== 'image' ? null : /^\/(uploads|cache)\//.test(x.path || '') ? tileSrc(x.path, px) : `/api/file?path=${encodeURIComponent(x.path)}&session=${sid || ''}&raw=1${boxQ(px, px, true)}`;
	const mark = () => h('span', { class: 'qf-tmark' }, icon(kind === 'audio' ? 'speaker' : kind === 'video' ? 'previews' : 'file', 22));
	const pic = src ? h('img', { alt: '', loading: 'lazy', decoding: 'async', draggable: 'false', src }) : mark();
	if (src) pic.addEventListener('error', () => pic.replaceWith(mark()), { once: true }); // a picture that cannot be shown keeps its square
	return [pic, h('span', { class: 'qf-tname' }, x.name || ''), x.how?.[0] === 'pinned' ? h('span', { class: 'qf-tpin' }, icon('pin', 12)) : null];
}

// the preview card's head and body for a file, link or picture (js/quick-find.js openPeek draws the card and its buttons)
export function refCard(x, { masked, sid }) {
	const meta = [HOW[x.how?.[0]] || '', x.at ? ago(x.at) : null, x.chat ? `in “${trunc(x.chat.title || 'a chat', 40)}”` : null].filter(Boolean).join(' · ');
	const head = h('div', { class: 'qp-head' }, h('span', { class: 'qf-ic' }, icon(x.kind === 'link' ? 'globe' : 'file', 16)), h('div', { class: 'qp-t' }, h('div', { class: 'qp-title' }, x.name || ''), h('div', { class: 'qp-meta' }, meta)));
	const body = [];
	if (x.kind === 'media' && (x.media || 'image') === 'image') body.push(h('img', { class: 'qp-pic', alt: x.name || '', src: /^\/(uploads|cache)\//.test(x.path) ? x.path : `/api/file?path=${encodeURIComponent(x.path)}&session=${sid || ''}&raw=1${boxQ(560, 320)}` }));
	body.push(h('div', { class: 'qp-path' }, ...(x.kind === 'link' ? masked(x.show) : [x.show || x.path || ''])));
	if (x.how?.length > 1) body.push(h('div', { class: 'qp-meta' }, 'Also ' + x.how.slice(1).map((k) => HOW[k] || k).join(', ')));
	return { head, body };
}
