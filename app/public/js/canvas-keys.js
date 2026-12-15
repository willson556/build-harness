// The Markdown canvas's editing behaviour (public/js/canvas.js holds the model, saving and live updates). Workshopped with Ben on
// 2026-12-03/04 in the prototype a design prototype page (proposal docs/research/2026-12-03-md-editor-proposal.md):
// - Markdown typed as you go turns into formatting and the markers disappear (Markdown rules: *x* and _x_ italic, **x** and __x__ bold,
//   ~~x~~ or ~x~ strike, `x` code, [text](url)); at a line start "# " … "###### ", "- ", "1. ", "[] ", "> ", ``` (or ''' / ‘’’, which
//   is what an iPhone types) and --- (or —-) make blocks; Backspace at a line start turns a heading, quote or list item back into text.
// - Confluence Cloud's editor keys (⌘ on a Mac, Ctrl elsewhere): ⌘B ⌘I, ⌘⇧S strike, ⌘⇧M code (inline with a selection, else a block),
//   ⌘K link, ⌘⌥0–6 text and headings, ⌘⇧7/8/9 numbered list, bullets, quote, ⌘⇧I table, ⌘⇧Z / ⌘Y redo, Tab / ⇧Tab in lists and tables,
//   ⌘/ the sheet of keys. No / menu (Ben: "don't do the / menu now").
// - A quote holds paragraphs (Enter adds one, Enter on an empty one leaves); Enter in a code block is a newline, twice at the end leaves.
// - Phone: a bar of buttons above the keyboard. Desktop: a small bubble over a selection.
// canvasKeys(root, {onChange, isMac}) wires all of it to the editor element; destroy() takes it all down again. Nothing runs at load.
import { h } from '/js/core.js';

const ZW = '​';
const LISTS = { ul: ['UL', ''], ol: ['OL', ''], tasks: ['UL', 'cv-tasks'] };
const PRE = '(^|[\\s(\\u00a0\\u200b])';
const INL = [
	[new RegExp(PRE + '\\*\\*([^*\\s](?:[^*]*?[^*\\s])?)\\*\\*$'), 'strong'],
	[new RegExp(PRE + '\\*([^*\\s](?:[^*]*?[^*\\s])?)\\*$'), 'em'],
	[new RegExp(PRE + '__([^_\\s](?:[^_]*?[^_\\s])?)__$'), 'strong'],
	[new RegExp(PRE + '_([^_\\s](?:[^_]*?[^_\\s])?)_$'), 'em'],
	[new RegExp(PRE + '~~([^~\\s](?:[^~]*?[^~\\s])?)~~$'), 's'],
	[new RegExp(PRE + '~([^~\\s](?:[^~]*?[^~\\s])?)~$'), 's'],
	[/(^|[^`])`([^`\s][^`]*)`$/, 'code'],
];
const LINE = [[/^#[\s ]$/, 'h1'], [/^##[\s ]$/, 'h2'], [/^###[\s ]$/, 'h3'], [/^####[\s ]$/, 'h4'], [/^#####[\s ]$/, 'h5'], [/^######[\s ]$/, 'h6'],
	[/^[-*+][\s ]$/, 'ul'], [/^1[.)][\s ]$/, 'ol'], [/^\[[ xX]?\][\s ]$/, 'tasks'], [/^>[\s ]$/, 'quote']];
const RULE = /^(---|—-|-—)[\s ]?$/; // iOS turns -- into an em dash
export const KEYS_HELP = [
	['⌘B / ⌘I', 'bold / italic'], ['⌘⇧S', 'strikethrough'], ['⌘⇧M', 'code: inline with a selection, a code block without'], ['⌘K', 'link'],
	['⌘⌥1–6 / ⌘⌥0', 'heading 1–6 / normal text'], ['⌘⇧7 / 8 / 9', 'numbered list / bullets / quote'], ['⌘⇧I', 'table'],
	['⌘Z / ⌘⇧Z', 'undo / redo'], ['Tab / ⇧Tab', 'indent a list item; next table cell'], ['⌘/', 'this sheet'],
	['**bold**  *italic*', 'formats as you type; the markers disappear'], ['~~strike~~  `code`  [text](url)', 'the same'],
	['# … ###### + space', 'heading'], ['- or * + space · 1. + space · [] + space', 'bullets · numbers · task'], ['> + space', 'quote (Enter on an empty line leaves it)'],
	["``` or '''", 'code block (Enter twice at the end leaves it)'], ['---', 'divider'], ['Backspace at a line start', 'back to plain text'],
];

export function canvasKeys(root, { onChange, isMac = /Mac|iPhone|iPad/.test(navigator.platform) }) {
const coarse = matchMedia('(pointer: coarse)').matches;
const changed = () => onChange?.();
try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch {}
const sel = () => getSelection();
const inEd = (n) => n && (n === root || root.contains(n));
const closest = (n, tags) => { while (n && n !== root) { if (n.nodeType === 1 && tags.includes(n.tagName)) return n; n = n.parentNode; } return null; };
const topBlock = (n) => { while (n && n.parentNode !== root) n = n.parentNode; return n && n.parentNode === root ? n : null; };
function textBefore(block) {
	const s = sel(); if (!s.rangeCount || !block) return '';
	const r = document.createRange(); r.selectNodeContents(block); const c = s.getRangeAt(0); r.setEnd(c.startContainer, c.startOffset);
	return r.toString();
}
function place(node, off) { const r = document.createRange(); r.setStart(node, off); r.collapse(true); sel().removeAllRanges(); sel().addRange(r); }
function setCaret(el, n) {
	const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let t, left = n;
	while ((t = w.nextNode())) { if (left <= t.data.length) { place(t, left); return; } left -= t.data.length; }
	let e = el; while (e.firstElementChild && e.firstElementChild.tagName !== 'BR') e = e.firstElementChild;
	place(e, 0); // an empty line (just a <br>): inside its innermost block, before the <br>, where the browser types
}
function deleteBefore(block, count) {
	const c = sel().getRangeAt(0), r = document.createRange(); r.selectNodeContents(block); r.setEnd(c.startContainer, c.startOffset);
	const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); let t, total = r.toString().length - count;
	while ((t = w.nextNode())) { if (total <= t.data.length) { r.setStart(t, total); break; } total -= t.data.length; }
	r.deleteContents();
}
const listKind = (el) => el && (el.tagName === 'OL' ? 'ol' : el.tagName === 'UL' ? (el.classList.contains('cv-tasks') ? 'tasks' : 'ul') : null);
const empty = (el) => !el.textContent.replace(/​/g, '').trim();

// ---- quotes hold paragraphs
function normQuote(q) {
	const s = sel(), pos = s.rangeCount && q.contains(s.anchorNode) ? textBefore(q).length : null;
	let moved = false;
	if ([...q.childNodes].some((c) => c.nodeType === 3 ? c.data.replace(/​/g, '').trim() : !/^(P|DIV)$/.test(c.tagName))) {
		moved = true; const p = document.createElement('p');
		[...q.childNodes].forEach((c) => { if (c.nodeType === 1 && /^(P|DIV)$/.test(c.tagName)) { while (c.firstChild) p.appendChild(c.firstChild); c.remove(); } else p.appendChild(c); });
		q.appendChild(p);
	}
	if (!q.children.length) { const p = document.createElement('p'); p.innerHTML = '<br>'; q.appendChild(p); moved = true; }
	if (moved && pos !== null) setCaret(q, pos); // moving nodes drops the selection in Firefox
}
function quoteLine(q) { let n = sel().anchorNode; while (n && n.parentNode !== q) n = n.parentNode; return n && n.nodeType === 1 ? n : q.lastElementChild; }
function quoteEnter(q) {
	const s = sel(); if (!s.isCollapsed) s.getRangeAt(0).deleteContents();
	normQuote(q); const line = quoteLine(q);
	if (empty(line)) { line.remove(); const p = h('p', null, h('br')); q.after(p); if (empty(q)) q.remove(); setCaret(p, 0); changed(); return; }
	const r = document.createRange(), c = sel().getRangeAt(0); r.setStart(c.startContainer, c.startOffset); r.setEnd(line, line.childNodes.length);
	const np = document.createElement('p'); np.appendChild(r.extractContents());
	if (empty(np)) np.innerHTML = '<br>'; if (empty(line) && !line.querySelector('br')) line.innerHTML = '<br>';
	line.after(np); setCaret(np, 0); changed();
}
function liftFromQuote(line) {
	const q = line.parentNode, after = [...q.children].slice([...q.children].indexOf(line) + 1);
	q.after(line); if (after.length) { const q2 = q.cloneNode(false); after.forEach((x) => q2.appendChild(x)); line.after(q2); }
	if (!q.children.length) q.remove();
}
// ---- Enter in a code block: a real newline (Firefox would add <br>); Enter on an empty last line leaves the block
function preEnter(pre) {
	const s = sel(); if (!s.isCollapsed) s.getRangeAt(0).deleteContents();
	const txt = pre.textContent, off = textBefore(pre).length, head = txt.slice(0, off), rest = txt.slice(off);
	if ((rest === '' || rest === '\n') && (head === '' || head.endsWith('\n'))) {
		pre.textContent = head.replace(/\n+$/, '') || '\n';
		const p = h('p', null, h('br')); pre.after(p); setCaret(p, 0); changed(); return;
	}
	let nt = head + '\n' + rest; if (rest === '') nt += '\n'; // at the end an extra newline lets the new empty last line show (Firefox drops a lone one)
	pre.textContent = nt; setCaret(pre, off + 1); changed();
}

// ---- turning the line at the caret into another kind of block
function placeBlock(ne, kind, prev, next) {
	while (prev && prev.nodeType === 3 && !prev.data.trim()) { const p = prev.previousSibling; prev.remove(); prev = p; }
	while (next && next.nodeType === 3 && !next.data.trim()) { const n = next.nextSibling; next.remove(); next = n; }
	const at = (node) => { if (next && next.parentNode === root) root.insertBefore(node, next); else if (prev && prev.parentNode === root) prev.after(node); else root.appendChild(node); };
	if (!LISTS[kind]) return at(ne);
	if (prev?.nodeType === 1 && listKind(prev) === kind) { prev.appendChild(ne); if (next?.nodeType === 1 && listKind(next) === kind) { [...next.children].forEach((x) => prev.appendChild(x)); next.remove(); } return; }
	const list = document.createElement(LISTS[kind][0]); if (LISTS[kind][1]) list.className = LISTS[kind][1]; list.appendChild(ne);
	if (next?.nodeType === 1 && listKind(next) === kind) { [...next.children].forEach((x) => list.appendChild(x)); next.replaceWith(list); return; }
	at(list);
}
function convert(kind, keepCaret = true) {
	const s = sel(); if (!s.rangeCount || !inEd(s.anchorNode)) return;
	const li = closest(s.anchorNode, ['LI']), el = li || topBlock(s.anchorNode);
	if (!el || el.nodeType !== 1 || ['TABLE', 'HR'].includes(el.tagName) || el.classList.contains('cv-atom')) return;
	if (el.tagName === 'BLOCKQUOTE') {
		normQuote(el); if (kind === 'quote') return;
		const line = quoteLine(el), c0 = keepCaret ? textBefore(line).length : 0; liftFromQuote(line); setCaret(line, c0); return convert(kind, keepCaret);
	}
	if (!li && listKind(el)) return;
	if (li && listKind(li.parentNode) === kind) return;
	const caret = keepCaret ? textBefore(el).length : 0;
	const frag = document.createDocumentFragment();
	[...el.childNodes].forEach((c) => { if (!(li && c.nodeType === 1 && /^(UL|OL)$/.test(c.tagName))) frag.appendChild(c); }); // nested lists stay behind
	let ne, box;
	if (LISTS[kind]) { ne = box = document.createElement('li'); if (kind === 'tasks') ne.dataset.checked = 'false'; }
	else if (kind === 'quote') { box = document.createElement('p'); ne = h('blockquote', null, box); }
	else ne = box = document.createElement(kind);
	if (kind === 'pre') { const tmp = document.createElement('div'); tmp.appendChild(frag); ne.textContent = tmp.textContent.replace(/​/g, '') || '\n'; }
	else { box.appendChild(frag); if (empty(box) && !box.querySelector('br')) box.appendChild(document.createElement('br')); }
	if (li) {
		const list = li.parentNode, items = [...list.children], after = items.slice(items.indexOf(li) + 1);
		li.remove();
		let tail = null; if (after.length) { tail = list.cloneNode(false); after.forEach((x) => tail.appendChild(x)); list.after(tail); }
		let prev = list; if (!list.querySelector('li')) { prev = list.previousSibling; list.remove(); }
		placeBlock(ne, kind, prev, tail || prev?.nextSibling || null);
	} else { const prev = el.previousSibling, next = el.nextSibling; el.remove(); placeBlock(ne, kind, prev, next); }
	setCaret(ne, kind === 'pre' ? Math.min(caret, ne.textContent.length) : caret);
	changed();
}
function insertBlock(node) {
	const el = topBlock(sel().anchorNode);
	if (el && el.tagName === 'P' && empty(el)) el.replaceWith(node); else if (el) el.after(node); else root.appendChild(node);
	if (!node.nextElementSibling) node.after(h('p', null, h('br')));
	return node;
}
function insertDivider() { const hr = insertBlock(document.createElement('hr')); setCaret(hr.nextElementSibling, 0); changed(); }
function insertTable() {
	const t = document.createElement('table');
	t.innerHTML = '<thead><tr><th><br></th><th><br></th><th><br></th></tr></thead><tbody><tr><td><br></td><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td><td><br></td></tr></tbody>';
	insertBlock(t); setCaret(t.querySelector('th'), 0); changed();
}
const insertText = (txt) => document.execCommand('insertText', false, txt);
function wrapInline(tag) {
	const s = sel(); if (!s.rangeCount || !inEd(s.anchorNode)) return;
	const r = s.getRangeAt(0), el = document.createElement(tag);
	if (r.collapsed) { el.textContent = ZW; r.insertNode(el); place(el.firstChild, 1); }
	else { try { r.surroundContents(el); } catch { el.textContent = r.toString(); r.deleteContents(); r.insertNode(el); } const z = document.createTextNode(ZW); el.after(z); place(z, 1); }
	changed();
}
function makeLink() {
	const s = sel(); if (!s.rangeCount || !inEd(s.anchorNode)) return;
	const txt = s.toString(), range = s.getRangeAt(0).cloneRange();
	const url = prompt('Link to (a URL or a file path):', /^(https?:|\/|~\/)/.test(txt) ? txt : 'https://'); if (!url) return;
	root.focus(); s.removeAllRanges(); s.addRange(range);
	if (s.isCollapsed) { const a = h('a', { href: url }, url); range.insertNode(a); const z = document.createTextNode(ZW); a.after(z); place(z, 1); }
	else document.execCommand('createLink', false, url);
	changed();
}
const CMD = {
	bold: () => document.execCommand('bold'), italic: () => document.execCommand('italic'), strike: () => document.execCommand('strikeThrough'),
	code: () => wrapInline('code'), link: makeLink, p: () => convert('p'),
	h1: () => convert('h1'), h2: () => convert('h2'), h3: () => convert('h3'), h4: () => convert('h4'), h5: () => convert('h5'), h6: () => convert('h6'),
	ul: () => convert('ul'), ol: () => convert('ol'), tasks: () => convert('tasks'), quote: () => convert('quote'), pre: () => convert('pre'),
	hr: insertDivider, table: insertTable, undo: () => document.execCommand('undo'), redo: () => document.execCommand('redo'),
	help: () => help(true), done: () => root.blur(),
};

// ---- Markdown typed as you go
function swap(t, start, end, el) {
	const after = t.splitText(end), mid = t.splitText(start); mid.remove();
	after.parentNode.insertBefore(el, after);
	const z = document.createTextNode(ZW); after.parentNode.insertBefore(z, after); place(z, 1); return true;
}
function inlineParse(ch) {
	const s = sel(), t = s.anchorNode; if (!t || t.nodeType !== 3 || closest(t, ['CODE', 'PRE'])) return false;
	const o = s.anchorOffset, txt = t.data.slice(0, o);
	if (ch === ')') { const m = txt.match(/\[([^\]]+)\]\(([^)\s]+)\)$/); return m ? swap(t, o - m[0].length, o, h('a', { href: m[2] }, m[1])) : false; }
	for (const [re, tag] of INL) { const m = txt.match(re); if (m) { const el = document.createElement(tag); el.textContent = m[2]; return swap(t, o - m[0].length + m[1].length, o, el); } }
	return false;
}
function lineShortcut() {
	const n = sel().anchorNode; if (!inEd(n) || closest(n, ['PRE', 'CODE', 'TD', 'TH'])) return false;
	const li = closest(n, ['LI']), blk = li || topBlock(n); if (!blk || blk.nodeType !== 1) return false;
	const tb = textBefore(blk).replace(/​/g, '');
	if (!li && /^(P|DIV|H[1-6])$/.test(blk.tagName)) {
		if (/^(```|['‘’]{3})$/.test(tb)) { deleteBefore(blk, 3); convert('pre', false); return true; } // ``` or ''' (an iPhone types ‘’’)
		if (RULE.test(tb) && RULE.test(blk.textContent.replace(/​/g, ''))) { blk.innerHTML = '<br>'; blk.before(document.createElement('hr')); setCaret(blk, 0); changed(); return true; }
	}
	for (const [re, kind] of LINE) {
		if (!re.test(tb) || (li && !['ul', 'ol', 'tasks'].includes(kind))) continue;
		const checked = kind === 'tasks' && /x/i.test(tb);
		deleteBefore(blk, tb.length); convert(kind, false);
		if (checked) { const l = closest(sel().anchorNode, ['LI']); if (l) l.dataset.checked = 'true'; }
		return true;
	}
	return false;
}

// ---- the sheet of keys (⌘/)
let helpEl = null;
function help(on) {
	if (!on) { helpEl?.remove(); helpEl = null; return; }
	if (helpEl) return;
	const keys = (k) => (isMac ? k : k.replace(/⌘/g, 'Ctrl+').replace(/⌥/g, 'Alt+').replace(/⇧/g, 'Shift+'));
	helpEl = h('div', { class: 'cv-help', role: 'dialog', 'aria-label': 'Editing keys' },
		h('div', { class: 'cv-helpbox' }, h('b', null, 'Editing keys'), h('table', null, KEYS_HELP.map(([k, v]) => h('tr', null, h('td', null, keys(k)), h('td', null, v)))),
			h('button', { class: 'btn', type: 'button', onclick: () => { help(false); root.focus(); } }, 'Close')));
	helpEl.addEventListener('click', (e) => { if (e.target === helpEl) { help(false); root.focus(); } });
	document.body.append(helpEl);
}

// ---- events
const on = (t, ev, fn, o) => { t.addEventListener(ev, fn, o); offs.push(() => t.removeEventListener(ev, fn, o)); };
const offs = [];
on(root, 'beforeinput', (e) => {
	if (e.inputType !== 'insertParagraph' && e.inputType !== 'insertLineBreak') return;
	const n = sel().anchorNode, pre = closest(n, ['PRE']);
	if (pre) { e.preventDefault(); preEnter(pre); return; }
	if (closest(n, ['TD', 'TH'])) e.preventDefault();
});
on(root, 'input', (e) => {
	if (/^insert(Text|CompositionText|ReplacementText)$/.test(e.inputType)) {
		const d = e.data || '';
		if (/[\s `'‘’—-]$/.test(d)) lineShortcut();
		if (/[*_~`)]$/.test(d)) inlineParse(d.slice(-1));
	}
	changed();
});
on(root, 'keydown', (e) => {
	if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (helpEl) help(false); else root.blur(); return; }
	if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
		const n = sel().anchorNode, pre = closest(n, ['PRE']); if (pre) { e.preventDefault(); preEnter(pre); return; }
		const q = closest(n, ['BLOCKQUOTE']); if (q) { e.preventDefault(); quoteEnter(q); return; }
	}
	const mod = isMac ? e.metaKey : e.ctrlKey, k = e.key.toLowerCase();
	const run = (c) => { e.preventDefault(); e.stopPropagation(); CMD[c](); changed(); };
	if (mod && !e.altKey) {
		if (k === 'b' && !e.shiftKey) return run('bold');
		if (k === 'i' && !e.shiftKey) return run('italic');
		if (k === 'u' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); return; } // Markdown has no underline
		if (k === 's' && e.shiftKey) return run('strike');
		if (k === 'm' && e.shiftKey) return run(sel().isCollapsed ? 'pre' : 'code');
		if (k === 'i' && e.shiftKey) return run('table');
		if (k === 'k' && !e.shiftKey) return run('link');
		if (k === '/' || k === '?') return run('help');
		if (e.shiftKey && e.code === 'Digit7') return run('ol');
		if (e.shiftKey && e.code === 'Digit8') return run('ul');
		if (e.shiftKey && e.code === 'Digit9') return run('quote');
		if ((k === 'y' && !e.shiftKey) || (k === 'z' && e.shiftKey)) return run('redo');
		if (k === 'z' || k === 'a' || k === 'c' || k === 'v' || k === 'x') { e.stopPropagation(); return; } // the browser's own, nothing else's
	}
	if (mod && e.altKey && /^Digit[0-6]$/.test(e.code)) return run(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'][+e.code.slice(5)]);
	if (e.key === 'Tab') {
		const n = sel().anchorNode, cell = closest(n, ['TD', 'TH']);
		if (cell) { e.preventDefault(); const cells = [...cell.closest('table').querySelectorAll('th, td')], nx = cells[cells.indexOf(cell) + (e.shiftKey ? -1 : 1)]; if (nx) setCaret(nx, nx.textContent.length); return; }
		if (closest(n, ['LI'])) { e.preventDefault(); document.execCommand(e.shiftKey ? 'outdent' : 'indent'); changed(); return; }
	}
	if (e.key === 'Backspace' && sel().isCollapsed) {
		const n = sel().anchorNode, li = closest(n, ['LI']), blk = li || topBlock(n);
		if (blk?.nodeType === 1 && textBefore(blk).replace(/​/g, '') === '' && (li || /^(H[1-6]|BLOCKQUOTE|PRE)$/.test(blk.tagName))) { e.preventDefault(); convert('p', false); }
	}
	if (mod || e.altKey) e.stopPropagation(); // build's own chords (⌃B the board, ⌃E…) wait while the editor has the keys
});
on(root, 'click', (e) => { // the box of a task toggles it
	const li = e.target.closest?.('ul.cv-tasks > li'); if (!li || !root.isContentEditable) return;
	if (e.clientX - li.getBoundingClientRect().left < 22) { li.dataset.checked = li.dataset.checked === 'true' ? 'false' : 'true'; changed(); }
});

// ---- the bubble over a selection (desktop) and the bar above the keyboard (phone)
const bar = (cls, items) => {
	const el = h('div', { class: cls, role: 'toolbar', 'aria-label': 'Formatting', hidden: true }, items.map(([c, label, title]) => c === '|' ? h('span', { class: 'cv-sep' }) : h('button', { type: 'button', 'data-c': c, title, 'aria-label': title, html: label })));
	el.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the selection
	el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.c !== 'done') root.focus(); CMD[b.dataset.c](); if (b.dataset.c !== 'help' && b.dataset.c !== 'done') changed(); });
	document.body.append(el); offs.push(() => el.remove()); return el;
};
const bubble = coarse ? null : bar('cv-bubble', [['bold', '<b>B</b>', 'Bold (⌘B)'], ['italic', '<i>I</i>', 'Italic (⌘I)'], ['strike', '<s>S</s>', 'Strikethrough (⌘⇧S)'], ['code', '&lt;/&gt;', 'Code (⌘⇧M)'], ['link', '🔗', 'Link (⌘K)'], ['|'], ['h1', 'H1', 'Heading 1 (⌘⌥1)'], ['h2', 'H2', 'Heading 2 (⌘⌥2)'], ['ul', '•', 'Bullets (⌘⇧8)'], ['tasks', '☐', 'Task list']]);
const kbar = bar('cv-kbar', [['undo', '↶', 'Undo'], ['redo', '↷', 'Redo'], ['|'], ['h2', 'H', 'Heading'], ['bold', '<b>B</b>', 'Bold'], ['italic', '<i>I</i>', 'Italic'], ['strike', '<s>S</s>', 'Strikethrough'], ['code', '&lt;/&gt;', 'Code'], ['pre', '{ }', 'Code block'], ['|'], ['ul', '•', 'Bullets'], ['ol', '1.', 'Numbered list'], ['tasks', '☐', 'Task list'], ['quote', '❝', 'Quote'], ['link', '🔗', 'Link'], ['|'], ['help', '?', 'Editing keys'], ['done', '⌄', 'Hide the keyboard']]);
const phone = () => coarse || innerWidth < 900;
// placed from the top of what is on screen (visualViewport): on iOS innerHeight can already be the visible height, so a bottom offset
// worked out from it came to 0 and the bar sat behind the keyboard (Ben's iPhone screenshot, 2026-12-04)
function posKbar() {
	if (!phone() || document.activeElement !== root) { kbar.hidden = true; return; }
	kbar.hidden = false; const vv = window.visualViewport;
	if (vv) { kbar.style.bottom = 'auto'; kbar.style.top = Math.max(0, Math.round(vv.offsetTop + vv.height - kbar.offsetHeight)) + 'px'; }
	else { kbar.style.top = 'auto'; kbar.style.bottom = '0px'; }
}
on(root, 'focus', () => { posKbar(); setTimeout(posKbar, 350); setTimeout(posKbar, 800); }); // again once the keyboard has slid in (WKWebView may not say so)
on(root, 'blur', () => setTimeout(() => { if (document.activeElement !== root) { kbar.hidden = true; if (bubble) bubble.hidden = true; } }, 150));
if (window.visualViewport) { on(visualViewport, 'resize', posKbar); on(visualViewport, 'scroll', posKbar); }
on(document, 'selectionchange', () => {
	if (!bubble) return;
	const s = sel();
	if (!s.rangeCount || s.isCollapsed || !inEd(s.anchorNode) || !root.isContentEditable) { bubble.hidden = true; return; }
	const b = s.getRangeAt(0).getBoundingClientRect(); bubble.hidden = false;
	bubble.style.top = Math.max(6, b.top - bubble.offsetHeight - 8) + 'px';
	bubble.style.left = Math.max(6, Math.min(b.left + b.width / 2 - bubble.offsetWidth / 2, innerWidth - bubble.offsetWidth - 6)) + 'px';
});
return { CMD, setCaret, destroy: () => { help(false); for (const off of offs.splice(0)) off(); } };
}
