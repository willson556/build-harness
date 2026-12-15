// Shared pieces of the Minutes and Transcript views (2026-11-30, part C of the meeting-minutes feature): used by the Meetings page
// (js/meetings.js) and the meeting panel's tabs (meeting/tabs.js), so both draw minutes and transcripts the same way.
// Nothing runs at load. The minutes come from what meeting participants said, so they are never put in the page as raw HTML: the
// markdown goes through marked, then DOMPurify with a short allow-list (no images, forms, styles, classes, ids or scripts), and links
// keep only http(s)/mailto targets. `marked` and `DOMPurify` are the page's vendored globals (/vendor/marked.js, /vendor/purify.js).
import { h } from '/js/core.js';

const TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'del', 's', 'code', 'pre', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'br', 'a', 'input', 'span'];
const ATTRS = ['href', 'title', 'type', 'checked', 'disabled', 'align', 'colspan', 'rowspan', 'start'];

/* Markdown text -> a safe element (class "prose mmin"). Without the vendored libraries it falls back to plain text. */
export function mdSafe(text) {
	const box = h('div', { class: 'prose mmin' });
	const g = globalThis;
	if (!g.marked || !g.DOMPurify) { box.append(h('pre', { class: 'mmin-raw' }, String(text || ''))); return box; }
	box.innerHTML = g.DOMPurify.sanitize(g.marked.parse(String(text || ''), { gfm: true, breaks: false }), { ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ATTRS, ALLOW_DATA_ATTR: false });
	for (const a of box.querySelectorAll('a')) {
		const href = a.getAttribute('href') || '';
		if (/^(https?:|mailto:)/i.test(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } else a.removeAttribute('href');
	}
	for (const i of box.querySelectorAll('input')) { if (i.type !== 'checkbox') i.remove(); else i.disabled = true; }
	return box;
}

const HAS_TIME = /\[\d{1,2}:\d{2}(?::\d{2})?\]/;
const TIME = /\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g;
/* Every "[10:32]" or "[10:32:05]" in the text (outside code and links) becomes a button that calls onTime("10:32"). */
export function linkTimes(root, onTime) {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('code, pre, a, button') ? NodeFilter.FILTER_REJECT : HAS_TIME.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
	const nodes = []; for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
	for (const n of nodes) {
		const out = []; let last = 0; const s = n.nodeValue; TIME.lastIndex = 0;
		for (let m; (m = TIME.exec(s));) {
			if (m.index > last) out.push(s.slice(last, m.index));
			out.push(h('button', { type: 'button', class: 'mt', title: 'Show this moment in the transcript', onclick: () => onTime(m[1]) }, `[${m[1]}]`));
			last = m.index + m[0].length;
		}
		out.push(s.slice(last)); n.replaceWith(...out.map((x) => (typeof x === 'string' ? document.createTextNode(x) : x)));
	}
}

/* "10:32" or "10:32:05" -> the element among `els` (anything with data-at = the line's time in ms) nearest that minute of the day, the
   first one when two tie; null when there are none. */
export function lineAt(els, t) {
	const [hh, mm, ss = 0] = t.split(':').map(Number), want = hh * 3600 + mm * 60 + ss;
	let best = null, bd = Infinity;
	for (const el of els) {
		const d = new Date(Number(el.dataset.at)), have = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
		// a time with no seconds means that whole minute: a line inside it is an exact hit
		const diff = t.split(':').length === 2 ? (have >= want && have < want + 60 ? 0 : Math.min(Math.abs(have - want), Math.abs(have - want - 59))) : Math.abs(have - want);
		if (diff < bd) { bd = diff; best = el; }
	}
	return best;
}

const pad = (n) => String(n).padStart(2, '0');
export const clock = (at) => { const d = new Date(at); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
/* The whole transcript as text (what Copy puts on the clipboard): a title line, then "[hh:mm:ss] Name: text", from GET /api/meetings/:mid. */
export function transcriptText(d) {
	const head = `# ${d.title}\n${new Date(d.start).toLocaleString()}${d.project ? ` · ${d.project}` : ''}\n\n`;
	return head + (d.transcript || []).map((l) => `[${clock(l.at)}] ${l.img ? `[screenshot of ${l.who}]` : `${l.who}: ${l.text}`}`).join('\n') + '\n';
}

/* Copy text: the async clipboard where the page may use it, else a hidden textarea (an iframe without clipboard permission). */
export async function copyText(text) {
	try { await navigator.clipboard.writeText(text); return true; } catch {}
	const ta = h('textarea', { class: 'clip-ghost', 'aria-hidden': 'true' }); ta.value = text;
	document.body.append(ta); ta.select();
	let ok = false; try { ok = document.execCommand('copy'); } catch {}
	ta.remove(); return ok;
}

export const hue = (spk) => (spk * 137.5 + 230) % 360;
/* The transcript tab's lines: <p class="ln src" data-n data-at><time>hh:mm:ss</time><b>Name</b>text</p>. */
export function transcriptRows(lines, { shotUrl, onShot, playButton } = {}) { // playButton(line) -> a ▶ for a line with kept audio (js/meeting-audio.js)
	return lines.map((l) => {
		const b = h('b', { style: l.spk != null ? `color:hsl(${hue(l.spk)} 70% var(--spk-l, 72%))` : null, class: l.unsure ? 'unsure' : null }, l.who);
		const ovl = l.ovl ? h('span', { class: 'mtg-ovl', title: 'Spoken over someone else: some of their words may be missing' }, 'overlapping') : null;
		// a screenshot: with `shotUrl(line)` a small lazy thumbnail (a tap calls onShot(line)), else only the marker
		const url = l.img && shotUrl ? shotUrl(l) : null;
		const body = url ? h('button', { type: 'button', class: 'mtg-shot', title: 'Open the screenshot', onclick: () => onShot?.(l) }, h('img', { src: url, loading: 'lazy', decoding: 'async', alt: `Screenshot of ${l.who}` }))
			: l.img ? h('em', { class: 'sub' }, `[screenshot of ${l.who}]`) : l.text;
		return h('p', { class: `ln ${l.src || ''}`, 'data-n': l.n, 'data-at': l.at }, l.audio && playButton ? playButton(l) : null, h('time', null, clock(l.at)), b, ovl, body);
	});
}

/* A length in the list rows: "1h 05m", "42 min", "under a minute". */
export function fmtLen(ms) {
	const m = Math.round((ms || 0) / 60000);
	return m < 1 ? '<1 min' : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}
/* "40 s ago", "3 min ago", "2 h ago" for the minutes' updated line. */
export function agoLong(at, now = Date.now()) {
	const s = Math.max(0, Math.round((now - at) / 1000));
	return s < 5 ? 'just now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
}

/* The Minutes tab body: a status line ("updated 40 s ago", "updating…"), the rendered minutes, and the hint. One per place that shows it.
     const v = minutesView({ onTime }); parent.append(v.el); v.set({ md, at, busy }); v.tick();   // tick(): refresh the age text
   set() with no md shows "No minutes yet" (and `emptyText` when given). */
export function minutesView({ onTime = () => {}, emptyText = 'No minutes yet.' } = {}) {
	const status = h('div', { class: 'mmin-st sub', role: 'status' }), body = h('div', { class: 'mmin-body' }), hint = h('div', { class: 'mmin-hint sub' }, 'Read-only. Corrections: ask in the chat.');
	const el = h('div', { class: 'mmin-view' }, status, body, hint);
	let cur = { md: '', at: 0, busy: false, shown: null };
	const paintStatus = () => { status.textContent = cur.busy ? 'Updating…' + (cur.at ? ` (last ${agoLong(cur.at)})` : '') : cur.at ? `Updated ${agoLong(cur.at)}` : ''; status.hidden = !status.textContent; };
	function set(next) {
		const prev = cur; cur = { ...cur, ...next };
		if (cur.md !== prev.shown) {
			const keep = body.scrollTop;
			if (cur.md) { const box = mdSafe(cur.md); linkTimes(box, onTime); body.replaceChildren(box); } else body.replaceChildren(h('div', { class: 'mmin-empty sub' }, emptyText));
			cur.shown = cur.md; body.scrollTop = keep;
		}
		paintStatus();
	}
	return { el, body, set, tick: paintStatus, get md() { return cur.md; } };
}
