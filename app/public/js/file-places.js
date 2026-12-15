/* Each file keeps its place in the viewer (Ben, 2026-12-06, task board: "files should retain their scroll place through open/close
   or switching files ... (and for PDFs the same page and zoom). Remember each file's scroll place per file (keyed by path, with a
   size cap), restore it on reopen and switch-back, and clear it if the file changes on disk in a way that makes the old place invalid").
   viewer.js calls save() just before what it shows is replaced (another file, Back, Source/Rendered, the editor, closing) and when
   the page is hidden, and drawn() just after a file is drawn (not a live redraw: keepPlace keeps that place, js/viewer-split.js).
   - The place is capturePlace()'s plain data: for Markdown, folders and text the blocks or lines at the top edge (by their text, so
     another window width, font size or a phone puts the same text back at the top), at the end (stays the end), for a PDF or a
     converted Word/PowerPoint file its zoom, page and place in the page.
   - Kept per browser in localStorage `file-places`: {key: {sig, pl, at}}, key the path (`src:` + path for the Source view of a
     Markdown or HTML file, whose layout is another), sig the file's size:mtime when drawn; newest MAX by use, older ones dropped.
     A file at the very top keeps no record.
   - Same sig: put back by its text, else the same fraction of the scroll range. The file changed on disk since: put back only if
     its anchor text is still there (or it was at the end); a PDF only if the page still exists. Otherwise the record is dropped and
     the file opens at the top.
   - Opened at a line (`:12`), the line wins and nothing is put back.
   - A PDF or converted document not laid out yet (zoom-doc.js still loading, or its pages not measured) is not read: closed or left
     at once, its record stays as it was instead of becoming page 1 (or being dropped).
   Popping out (Ben, 2026-12-09, task board: "Pop out file view should keep scroll pos"): the viewer's New tab button (pointerdown and
   click, so a middle click, a context menu's "Open in new tab" and iOS's long press count too), ⌘-click on it, and the chat's own pop-out
   (js/shell.js beforePop) call handoff() first: the shown file's place, a picture's zoom and centre included, goes to localStorage
   `file-handoff` ({k, sig, pl, at}, one at a time). The tab or window that draws that same file (and view) within HAND_MS takes it once,
   ahead of its own record and of a :line (the line stays marked), and puts it back the same way (same text at the top, PDF page and
   offset); a Markdown or HTML file handed over in Source opens in Source (wantsSource). Never in the page that wrote it (PAGE), and only
   for the file shown (a pop-out of another chat or file just saves the shown file's record). Pictures' zoom is only handed over, not
   kept per file. */
import { capturePlace, applyPlace } from '/js/viewer-split.js';

const KEY = 'file-places', MAX = 200, HAND = 'file-handoff', HAND_MS = 60_000;
const PAGE = Math.random().toString(36).slice(2); // this page: it never takes a handoff it wrote itself (a quick close and reopen here)
const sigOf = (d) => (d && d.mtime != null ? `${d.size}:${Math.floor(d.mtime)}` : null);
const read = () => {
	try { const m = JSON.parse(localStorage.getItem(KEY) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; }
};
function write(m) {
	const ks = Object.keys(m);
	if (ks.length > MAX) for (const k of ks.sort((a, b) => (m[a]?.at || 0) - (m[b]?.at || 0)).slice(0, ks.length - MAX)) delete m[k];
	try { localStorage.setItem(KEY, JSON.stringify(m)); } catch {}
}

export function initFilePlaces({ V }) {
	let shown = null; // what the viewer draws now: {k, sig}; null for nothing worth keeping (loading, an error, the files pane, the editor, a picture link)
	let wired = false;
	function wire() {
		if (wired) return; wired = true;
		addEventListener('pagehide', () => save(false));
		document.addEventListener('visibilitychange', () => { if (document.hidden) save(false); });
	}
	// record the shown file's place; done: it is about to be replaced
	function save(done = true) {
		const s = shown; if (done) shown = null;
		if (!s || !V.body) return;
		const doc = V.body.querySelector('.zdocwrap'); if (doc && !(doc._state?.().fitW > 0)) return; // pages not laid out yet: no real place to read
		const pl = capturePlace(V.body), m = read();
		if (pl) m[s.k] = { sig: s.sig, pl, at: Date.now() };
		else if (m[s.k]) delete m[s.k];
		else return;
		write(m);
	}
	// a pop-out is about to open: the shown file's place for it (and the file's own record)
	function handoff() {
		save(false);
		const s = shown; if (!s || !V.body) return;
		const doc = V.body.querySelector('.zdocwrap'); if (doc && !(doc._state?.().fitW > 0)) return;
		const pl = capturePlace(V.body, { pic: true });
		try { if (pl) localStorage.setItem(HAND, JSON.stringify({ k: s.k, sig: s.sig, pl, at: Date.now(), from: PAGE })); else localStorage.removeItem(HAND); } catch {}
	}
	// the handed-over place for key k, taken once (null: none, another file's, or stale)
	const fresh = (k) => { let r = null; try { r = JSON.parse(localStorage.getItem(HAND) || 'null'); } catch {} return r && r.k === k && r.pl && r.from !== PAGE && Date.now() - (r.at || 0) < HAND_MS ? r : null; };
	function taken(k) {
		const r = fresh(k); if (!r) return null;
		try { localStorage.removeItem(HAND); } catch {}
		return r;
	}
	// a handoff of this file's Source view is waiting: the new tab opens in Source too (viewer.js picks the mode before drawing)
	const wantsSource = (p) => Boolean(p && fresh('src:' + p));
	// a file was drawn (mode: the viewer's Rendered/Source/edit); its place back
	function drawn(data, mode) {
		shown = null;
		if (!data?.path || data.url || data.error || mode === 'edit' || !V.body) return;
		wire();
		const src = mode === 'source' && (data.kind === 'markdown' || (data.kind === 'text' && (data.lang === 'html' || /\.(csv|tsv)$/i.test(data.path)))); // a CSV's Source and Table views keep their own places
		const k = (src ? 'src:' : '') + data.path;
		shown = { k, sig: sigOf(data) };
		const hd = taken(k); if (hd && applyPlace(V.body, hd.pl, { strict: !(hd.sig && hd.sig === shown.sig) })) return;
		if (data.line) return;
		const m = read(), r = m[k]; if (!r?.pl) return;
		const same = Boolean(r.sig && r.sig === shown.sig);
		const gone = !same && r.pl.pdf && data.pages && r.pl.pdf.page >= data.pages;
		if (gone || !applyPlace(V.body, r.pl, { strict: !same })) { delete m[k]; write(m); return; }
		r.at = Date.now(); write(m);
	}
	// a live redraw of the shown file: its new version
	function redrawn(data) { if (shown) shown.sig = sigOf(data); }
	return { save, drawn, redrawn, handoff, wantsSource };
}
