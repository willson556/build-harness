// The Markdown canvas: the file viewer's edit mode (Ben, 2026-12-03/04: "canvas capability"; "the canvas should be treated like a pane
// like the fileviewer view today. it can already be split with chat"). Loaded on demand by the viewer's Edit button (viewer-split.js,
// initCanvasHook), never at page load. The server side is lib/canvas.mjs; editing keys and typed Markdown are js/canvas-keys.js.
// - The file is read as blocks with marked's lexer (lossless: the blocks' text joined is the file, checked here; a file where it is not,
//   say Windows line endings, opens in the Markdown view only). Blocks the editor can represent (headings, paragraphs, lists, task
//   lists, quotes, fenced code, tables, rules) are edited as formatted text; anything else (HTML, images, maths, footnotes, front
//   matter…) is shown rendered and kept byte for byte ("atoms"; edit those in the Markdown view).
// - Saving writes only the blocks that changed: an untouched block keeps its exact text, so a one-word edit changes one paragraph on
//   disk. Autosave (Ben: "a more aggressive autosave"): 300 ms after typing stops, at least once a second while it goes on, at once on
//   leaving, hiding the page or switching views. Each save names the hash it started from; the server never overwrites a file that
//   changed meanwhile, it answers the disk text and this merges it.
// - Claude's (or anyone's) edits land live with no marks (Ben's pick): the viewer's live poll hands the new text to live(); blocks that
//   differ are swapped in place (the caret stays when it is elsewhere) and fade in for a moment. A block Ben changed and has not saved
//   yet is kept. The text from before the outside change is sent to the server as a backup first.
import { h, toast } from '/js/core.js';
import { canvasKeys } from '/js/canvas-keys.js';
import { merge3, lcsMap } from '/js/merge3.js';

const ZW = /\u200b/g, NBSP = /\u00a0/g;
const INLINE_OK = new Set(['text', 'strong', 'em', 'del', 'codespan', 'link', 'br', 'escape']);
const inlineOk = (ts) => (ts || []).every((t) => INLINE_OK.has(t.type) && !(t.type === 'link' && t.title) && (!t.tokens || inlineOk(t.tokens)));
const ALERT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*\n?/i;
// can the editor represent this block (and write it back) without losing anything that matters?
function editable(t) {
	switch (t.type) {
		case 'heading': case 'paragraph': return inlineOk(t.tokens);
		case 'hr': return true;
		case 'code': return /^\s{0,3}(`{3,}|~{3,})/.test(t.raw);
		case 'blockquote': return t.tokens.every((x) => x.type === 'space' || (x.type === 'paragraph' && inlineOk(x.tokens)));
		case 'table': return [...t.header, ...t.rows.flat()].every((c) => inlineOk(c.tokens));
		case 'list': return t.items.every((it) => it.tokens.filter((x) => x.type === 'paragraph').length <= 1 && it.tokens.every((x) => x.type === 'space' || x.type === 'checkbox' || (x.type === 'list' ? editable(x) : (x.type === 'text' || x.type === 'paragraph') && inlineOk(x.tokens || []))));
		default: return false;
	}
}
// the file as blocks: [{src, tok|null}] whose src joined is the file; front matter is one block of its own
function blocks(text) {
	const out = []; let rest = text;
	const fm = /^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/.exec(text);
	if (fm && fm[0].length < 8192) { out.push({ src: fm[0], tok: null, front: true }); rest = text.slice(fm[0].length); }
	for (const t of marked.lexer(rest)) {
		if (t.type === 'space' && out.length) { out[out.length - 1].src += t.raw; continue; }
		out.push({ src: t.raw, tok: t.type === 'space' ? null : t });
	}
	return out.map((b) => b.src).join('') === text ? out : null;
}

const longest = (s, ch) => Math.max(0, ...(s.match(new RegExp(`\\${ch}+`, 'g')) || []).map((r) => r.length));
const escText = (s) => s.replace(/\\(?=[\\`*_[\]#>~-])/g, '\\\\').replace(/[`*]/g, '\\$&').replace(/(^|[^\w])_|_(?![\w])/g, (m) => m.replace('_', '\\_')).replace(/\[(?=[^\]]*\]\()/g, '\\[').replace(/<(?=[A-Za-z/!])/g, '\\<');
// a line that Markdown would read as a block of its own gets a backslash
const escLine = (l) => l.replace(/^(\s*)(#{1,6}(?=\s)|>|[-+*](?=\s)|\d+[.)](?=\s)|=+\s*$|-{3,}\s*$)/, '$1\\$2');
function inl(node) {
	let s = '';
	for (const c of node.childNodes) {
		if (c.nodeType === 3) { s += escText(c.data.replace(ZW, '').replace(NBSP, ' ')); continue; }
		if (c.nodeType !== 1) continue;
		const t = c.tagName;
		if (t === 'BR') { if (c.nextSibling) s += '\n'; continue; }
		if (t === 'UL' || t === 'OL' || t === 'INPUT') continue;
		if (t === 'CODE') { const x = c.textContent.replace(ZW, ''); if (!x) continue; const f = '`'.repeat(longest(x, '`') + 1), pad = /^`|`$/.test(x) ? ' ' : ''; s += f + pad + x + pad + f; continue; }
		const x = inl(c);
		if (!x.trim()) { s += x; continue; }
		const [, a, core, b] = /^(\s*)([\s\S]*?)(\s*)$/.exec(x);
		if (t === 'STRONG' || t === 'B') s += `${a}**${core}**${b}`;
		else if (t === 'EM' || t === 'I') s += `${a}*${core}*${b}`;
		else if (t === 'S' || t === 'DEL' || t === 'STRIKE') s += `${a}~~${core}~~${b}`;
		else if (t === 'A') { const href = c.getAttribute('href') || ''; s += `[${x}](${/[\s()<>]/.test(href) ? `<${href}>` : href})`; }
		else if (t === 'P' || t === 'DIV') s += (s && !s.endsWith('\n') ? '\n' : '') + x;
		else s += x;
	}
	return s;
}
const para = (el) => inl(el).trim().split('\n').map(escLine).join('\n');
function listMd(el, indent, m) {
	const ol = el.tagName === 'OL', tasks = el.classList.contains('cv-tasks'), out = [];
	let n = Number(el.getAttribute('start')) || 1;
	for (const c of el.children) {
		if (/^(UL|OL)$/.test(c.tagName)) { out.push(listMd(c, indent + '  ', null)); continue; }
		if (c.tagName !== 'LI') continue;
		const mark = ol ? `${n++}. ` : tasks ? `${m?.bullet || '-'} [${c.dataset.checked === 'true' ? 'x' : ' '}] ` : `${m?.bullet || '-'} `;
		const pad = ' '.repeat(ol ? mark.length : 2), lines = inl(c).trim().split('\n'); // nested content lines up after "- " (a task's [ ] is part of its text)
		out.push(indent + mark + (lines[0] || ''), ...lines.slice(1).map((l) => indent + pad + l));
		for (const sub of c.children) if (/^(UL|OL)$/.test(sub.tagName)) out.push(listMd(sub, indent + pad, null));
	}
	return out.filter((l) => l !== '').join('\n');
}
const ALIGN = { left: ':---', center: ':---:', right: '---:' };
function blockMd(n, m) {
	if (n.nodeType === 3) return escLine(escText(n.data.replace(ZW, '')).trim());
	const t = n.tagName;
	if (/^H[1-6]$/.test(t)) { const x = inl(n).trim().replace(/\n/g, ' '); return x ? '#'.repeat(+t[1]) + ' ' + x : ''; }
	if (t === 'UL' || t === 'OL') return listMd(n, '', m);
	if (t === 'BLOCKQUOTE') {
		const kids = [...n.children].filter((x) => /^(P|DIV)$/.test(x.tagName)), paras = (kids.length ? kids.map(para) : [para(n)]).filter(Boolean);
		const lines = paras.join('\n\n').split('\n'); if (n.dataset.alert) lines.unshift(`[!${n.dataset.alert}]`);
		return lines.length && (paras.length || n.dataset.alert) ? lines.map((l) => (l ? '> ' + l : '>')).join('\n') : '';
	}
	if (t === 'PRE') { const x = n.textContent.replace(ZW, '').replace(/\n+$/, ''), f0 = m?.fence || '```', ch = f0[0], f = ch.repeat(Math.max(f0.length, longest(x, ch) + 1)); return `${f}${n.dataset.lang || m?.lang || ''}\n${x}\n${f}`; }
	if (t === 'HR') return '---';
	if (t === 'TABLE') {
		const rows = [...n.rows].map((r) => '| ' + [...r.cells].map((c) => inl(c).trim().replace(/\n/g, ' ').replace(/\|/g, '\\|')).join(' | ') + ' |');
		if (!rows.length) return '';
		const cols = n.rows[0].cells.length, al = m?.align?.length === cols ? m.align : [];
		rows.splice(1, 0, '| ' + [...Array(cols)].map((_, i) => ALIGN[al[i]] || '---').join(' | ') + ' |');
		return rows.join('\n');
	}
	return para(n);
}


export function mountCanvas(box, d, { V, md, dir, setStatus, view: view0 }) {
	const M = new WeakMap(); // block element -> {src, dirty, gen, atom?, lang?, fence?, align?, bullet?}
	const root = h('div', { class: 'cv-ed prose', contenteditable: 'true', spellcheck: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Edit ' + (d.name || d.path) });
	const ta = h('textarea', { class: 'cv-md', spellcheck: 'false', 'aria-label': 'Markdown of ' + (d.name || d.path) });
	const S = { base: d.hash, disk: d.text, seen: new Set([d.hash]), timer: 0, first: 0, inflight: null, pending: false, stop: false, view: view0 === 'markdown' ? 'm' : 'f', gone: false };
	const status = (txt, state = '') => setStatus?.(txt, state);
	const allCrlf = (t) => /\r\n/.test(t) && !/(^|[^\r])\n/.test(t); let crlf = allCrlf(d.text); const eol = (t) => (crlf ? t.replace(/\r?\n/g, '\r\n') : t); // a textarea turns \r\n into \n: a Windows file keeps its line endings
	function build(el, b) { // one block element (or an atom) from a lexer token
		const t = b.tok;
		if (!t || !editable(t)) {
			const front = Boolean(b.front); // front matter: as text
			const a = h('div', { class: 'cv-atom' + (front ? ' cv-front' : ''), contenteditable: 'false', title: 'Kept as it is: edit this part in the Markdown view' }, !b.src.trim() ? null : front ? h('pre', null, b.src.trimEnd()) : md(b.src, { dir }));
			M.set(a, { src: b.src, atom: true }); return a;
		}
		const tpl = document.createElement('template'); tpl.innerHTML = DOMPurify.sanitize(marked.parser([t]));
		let e = tpl.content.firstElementChild || h('p', null, h('br'));
		if (e.tagName === 'DIV' && e.firstElementChild?.tagName === 'TABLE') e = e.firstElementChild;
		const m = { src: b.src, dirty: false, gen: 0 };
		if (t.type === 'code') { m.fence = /^\s{0,3}(`{3,}|~{3,})/.exec(t.raw)[1]; m.lang = t.lang || ''; const pre = h('pre', null); pre.textContent = t.text + '\n'; if (m.lang) pre.dataset.lang = m.lang; e = pre; }
		if (t.type === 'table') m.align = t.align;
		if (t.type === 'list') { // task state from the tokens (not the sanitized HTML); items and <li>s in the same depth-first order
			m.bullet = /^\s*([-*+])/.exec(t.raw)?.[1];
			const items = [], walk = (l) => { for (const it of l.items) { items.push(it); for (const x of it.tokens) if (x.type === 'list') walk(x); } }; walk(t);
			const lis = [...e.querySelectorAll('li')];
			if (lis.length === items.length) lis.forEach((li, i) => { if (items[i].task) li.dataset.checked = String(Boolean(items[i].checked)); });
			for (const cb of e.querySelectorAll('li input[type=checkbox]')) { if (cb.nextSibling?.nodeType === 3) cb.nextSibling.data = cb.nextSibling.data.replace(/^\s/, ''); cb.remove(); }
			for (const l of [e, ...e.querySelectorAll('ul')]) if (l.tagName === 'UL' && l.children.length && [...l.children].every((li) => li.dataset.checked != null)) l.classList.add('cv-tasks');
		}
		if (t.type === 'blockquote') { const p = e.querySelector('p'); const a = p && ALERT.exec(p.textContent); if (a) { e.dataset.alert = a[1].toUpperCase(); e.classList.add('cv-alert'); const tw = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); const f = tw.nextNode(); if (f) f.data = f.data.replace(/^\[![A-Za-z]+\]\s*/, ''); while (p.firstChild && (p.firstChild.nodeName === 'BR' || (p.firstChild.nodeType === 3 && !p.firstChild.data.trim()))) p.firstChild.remove(); if (!p.textContent.trim()) p.remove(); } }
		M.set(e, m); return e;
	}
	const makeAll = (text) => { const bs = blocks(text); return bs ? bs.map((b) => build(null, b)) : null; };
	const trailer = () => { const p = h('p', { class: 'cv-end' }, h('br')); return p; };
	function fill(text) { const els = makeAll(text); if (!els) return false; root.replaceChildren(...els, trailer()); obs.takeRecords(); return true; }
	// which top-level blocks changed: marked dirty as the DOM changes
	const obs = new MutationObserver((recs) => {
		for (const r of recs) {
			let n = r.target; while (n && n.parentNode !== root) n = n.parentNode;
			const m = n && M.get(n); if (m && !m.atom) { m.dirty = true; m.gen++; }
		}
	});
	obs.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-checked'] });
	// the file from the blocks: untouched ones as they were, changed and new ones written out; parts = [el, piece, gen] for markClean
	function serialize() {
		const parts = []; let changedLast = false;
		for (const n of root.childNodes) {
			let m = n.nodeType === 1 ? M.get(n) : null;
			if (!m && n.nodeType === 1 && !(n.classList.contains('cv-end') && !n.textContent.replace(ZW, '').trim())) { m = { src: '', dirty: true, gen: 0 }; M.set(n, m); } // a new block: tracked from now, so typing during its first save is not lost
			let piece;
			if (m && (m.atom || !m.dirty)) piece = m.src;
			else {
				if (n.nodeType === 1 && n.classList.contains('cv-end') && !n.textContent.replace(ZW, '').trim()) continue;
				const md0 = blockMd(n, m).replace(/\s+$/, ''); if (!md0) continue;
				piece = md0 + (m ? (/\n*$/.exec(m.src)[0] || '\n') : '\n');
			}
			const prev = parts.at(-1);
			if (prev) { if (!prev[1].endsWith('\n')) prev[1] += '\n'; if ((!m || m.dirty || prev[3]) && !prev[1].endsWith('\n\n')) prev[1] += '\n'; } // a changed block always has a blank line around it
			parts.push([n, piece, m?.gen, !m || (m.dirty && !m.atom)]);
			changedLast = !m || (m.dirty && !m.atom);
		}
		if (changedLast && parts.length) parts.at(-1)[1] = parts.at(-1)[1].replace(/\n+$/, '\n');
		return { text: parts.map((p) => p[1]).join(''), parts };
	}
	function markClean(parts) {
		for (const [n, piece, gen] of parts || []) {
			const m = n.nodeType === 1 ? M.get(n) : null;
			if (m) { if (!m.atom && m.gen === gen) { m.src = piece; m.dirty = false; } else if (m.atom) m.src = piece; }
			else if (n.nodeType === 1 && n.parentNode === root) M.set(n, { src: piece, dirty: false, gen: 0 });
		}
	}
	const current = () => (S.view === 'm' ? eol(ta.value) : serialize().text);
	const noteData = (r, text) => { if (V.data && V.data.path === d.path) Object.assign(V.data, { mtime: r.mtime, size: r.size, hash: r.hash, text }); }; // the viewer's live poll then sees no change of its own making
	function schedule() {
		if (S.stop || S.gone) return;
		S.pending = true; status('Saving…', 'saving');
		const now = Date.now(); if (!S.first) S.first = now;
		clearTimeout(S.timer); S.timer = setTimeout(() => save(), Math.max(0, Math.min(300, 1000 - (now - S.first))));
	}
	function save(keepalive = false) {
		clearTimeout(S.timer); S.timer = 0; S.first = 0;
		if (S.inflight) { S.again = true; return S.inflight; }
		if (!S.pending || S.stop) return Promise.resolve();
		const snap = S.view === 'm' ? { text: eol(ta.value), parts: null } : serialize();
		S.pending = false;
		if (snap.text === S.disk) { markClean(snap.parts); status('Saved'); return Promise.resolve(); }
		const body = JSON.stringify({ path: d.path, text: snap.text, base: S.base });
		S.inflight = (async () => {
			let r;
			try {
				const res = await fetch('/api/canvas/save', { method: 'PUT', headers: { 'content-type': 'application/json' }, body, keepalive: keepalive && body.length < 60_000 });
				r = await res.json().catch(() => ({}));
				if (!res.ok) throw Object.assign(new Error(r.error || `HTTP ${res.status}`), { status: res.status });
			} catch (e) {
				if ([400, 403, 404, 413, 415].includes(e.status)) { S.stop = true; status('Not saved: ' + e.message, 'bad'); toast('Not saved: ' + e.message); }
				else if (S.gone) { S.stop = true; S.pending = false; toast('Your last edit to ' + (d.name || d.path) + ' could not be saved (the server did not answer)'); } // left: no retry loop
				else { S.pending = true; status('Not saved yet: retrying', 'bad'); setTimeout(() => { if (S.pending && !S.inflight) save(); }, 2000); }
				return;
			}
			if (r.conflict && r.text !== snap.text) { await merge(r.text, r.hash); return; } // (the same text: an earlier save landed and its answer was lost)
			S.base = r.hash; S.disk = snap.text; S.seen.add(r.hash); markClean(snap.parts); noteData(r, snap.text);
			status(S.pending ? 'Saving…' : 'Saved', S.pending ? 'saving' : '');
		})().finally(() => { S.inflight = null; S.again = false; if (S.pending) { if (S.gone) save(true); else schedule(); } }); // left meanwhile: what was typed during that save still goes out
		return S.inflight;
	}
	// an outside change (or a refused save's disk text): a three-way merge by blocks of the last text saved (base), Ben's (mine) and the
	// disk's (theirs). Blocks only Claude changed take his version, blocks only Ben changed keep his, both changed the same block: both
	// are kept, his first. The page then changes only the blocks that differ, so the caret stays where it was.
	async function merge(text, hash, mine0 = null) {
		const base = S.disk, mine = mine0 ?? current();
		const backup = (t) => fetch('/api/canvas/backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: d.path, text: t }) }).catch(() => {});
		backup(base); // what was on disk before the outside change
		const lf = (t) => t.replace(/\r\n/g, '\n'); // a Windows file merges as \n and is written back with \r\n (eol)
		const A = blocks(lf(base)), B = blocks(lf(mine)), C = blocks(lf(text));
		let merged = text, conflict = false;
		if (mine !== base) {
			const r = A && B && C ? merge3(A.map((b) => b.src), B.map((b) => b.src), C.map((b) => b.src)) : null;
			crlf = allCrlf(text); // the disk's line ends now (a file that turned mixed is refused by the server, 415)
			if (r) { merged = eol(r.text); conflict = r.conflict; }
			else { merged = mine; backup(text); toast('Kept your edits; the version changed on disk is in the backups (too different to merge)'); } // nothing silently dropped
			if (conflict) { backup(text); toast('You and the outside change edited the same part: both versions are kept, yours first'); }
		}
		S.base = hash; S.disk = text; S.seen.add(hash);
		if (S.view === 'm') {
			if (eol(ta.value) !== merged) { const a = ta.selectionStart, b = ta.selectionEnd; ta.value = merged; ta.setSelectionRange(Math.min(a, ta.value.length), Math.min(b, ta.value.length)); }
		} else if (!apply(merged)) { ta.value = merged; setView('m', true); }
		if (merged !== text) schedule(); else { S.pending = false; noteData({ mtime: V.data?.mtime, size: V.data?.size, hash }, text); status('Saved'); }
	}
	// the formatted view shows `text`: blocks whose text is the same stay (with the caret), the others are swapped in and fade in
	function apply(text) {
		const nb = makeAll(text); if (!nb) return false;
		const parts = serialize().parts.filter((x) => x[0].nodeType === 1), old = parts.map((x) => x[0]);
		const map = lcsMap(parts.map((x) => x[1]), nb.map((n) => M.get(n).src)); // old block -> the new block with the same text
		const sl = getSelection(), anchor = sl.rangeCount ? sl.anchorNode : null; let lost = false, first = null;
		const end = root.querySelector(':scope > .cv-end');
		let j = 0;
		for (let k = 0; k <= old.length; k++) {
			const to = k < old.length ? map[k] : nb.length;
			if (k < old.length && to < 0) { if (anchor && old[k].contains(anchor)) lost = true; old[k].remove(); continue; } // gone or changed
			for (; j < to; j++) { const e = nb[j]; root.insertBefore(e, k < old.length ? old[k] : end); e.classList.add('cv-flash'); setTimeout(() => e.classList.remove('cv-flash'), 1300); first ||= e; } // new or changed
			if (k < old.length) { const m = M.get(old[k]); if (m) { m.src = parts[k][1]; m.dirty = false; } j = to + 1; } // kept, with the caret if it is there
		}
		for (const e of [...root.childNodes]) if (e.nodeType === 3) e.remove();
		obs.takeRecords();
		if (lost && first) keys.setCaret(first, 0);
		return true;
	}
	function setView(v, forced = false) {
		if (v === S.view && !forced) return;
		if (v === 'm') { ta.value = S.view === 'm' ? ta.value : serialize().text; S.view = 'm'; root.replaceWith(ta); if (forced) toast('This file opens in the Markdown view: the formatted view could not keep it exactly'); }
		else { if (!fill(ta.value)) { toast('The formatted view could not keep this file exactly; staying in Markdown'); return; } S.view = 'f'; ta.replaceWith(root); }
		save();
	}
	const keepEnd = () => { const end = root.lastElementChild; if (end?.classList.contains('cv-end') && !end.textContent.replace(ZW, '').trim()) return; end?.classList.remove('cv-end'); root.append(trailer()); obs.takeRecords(); }; // always an empty line to click below the last block
	const keys = canvasKeys(root, { onChange: () => { keepEnd(); schedule(); } });
	ta.addEventListener('input', () => schedule());
	ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ta.blur(); } if (e.metaKey || e.ctrlKey || e.altKey) e.stopPropagation(); });
	const flush = () => { if (S.pending || S.timer) { S.pending = true; save(true); } };
	const onHide = () => { if (document.hidden) flush(); };
	addEventListener('pagehide', flush); document.addEventListener('visibilitychange', onHide);
	const ok = fill(d.text);
	box.replaceChildren(ok && S.view === 'f' ? root : ta);
	if (!ok || S.view === 'm') { ta.value = d.text; S.view = 'm'; if (!ok) status('Markdown view only', ''); }
	status('Saved');
	return {
		path: d.path, view: () => S.view, setView,
		live(data) { // the viewer's poll saw the file change: true = handled here
			if (data.path !== d.path || S.gone) return false;
			if (!data.writable || !data.hash) return false;
			if (data.hash === S.base || S.inflight) return true; // ours, or a save in flight (its answer brings any change)
			if (S.seen.has(data.hash)) return true; // a version we already had (a poll answer older than our last save)
			merge(data.text, data.hash); return true;
		},
		leave() { if (S.gone) return; flush(); S.gone = true; keys.destroy(); obs.disconnect(); removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', onHide); },
		focus() { (S.view === 'm' ? ta : root).focus(); },
		text: current,
	};
}
