/* A reply's words as plain text, for "Copy message" in a reply's menu (task board, 2026-12-15: "the share menu on a reply should have a
   'Copy message' option that copies the reply's text (as Markdown or plain text, whichever the existing copy actions use)"). Plain
   text, as ⌥C (Copy the last reply) copies. Made from the reply's own Markdown with marked's lexer (the page's, with build's
   extensions), not read off the page: the buttons drawn into a reply (pin, read aloud, each code block's Copy, the table tools, file
   previews) and a folded Spoken part would otherwise be missing or in the way.
   Paragraphs and blocks are a blank line apart, lists keep a "•" or "1." mark (and [ ] / [x] for tasks), table cells are tab-separated,
   code is its text without the fences (a code span as written), quotes keep "> ", a link keeps its address in brackets when its text is
   something else, maths keeps its $ marks, and only real HTML tags are dropped (Vec<String> stays). Pure: no imports, nothing at load (test/reply-text.test.mjs). */

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '\u00a9', reg: '\u00ae', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013' };
const unent = (s) => String(s ?? '').replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,8});/g, (m, e) => {
	if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
	const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
	return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
// only real HTML tags go (the page drops them too), a script's or style's body with them; Vec<String> is kept as written. A comment or
// script left open runs to the end (one pass, no rescans on a long reply).
const TAGS = new Set(('a abbr acronym address article aside audio b bdi bdo big blockquote body br button caption center cite code col colgroup data datalist dd del details dfn dialog dir display div dl dt em fieldset figcaption figure font footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i img input ins kbd label legend li main map mark menu meter nav nobr noscript ol optgroup option output p picture pre progress q rp rt ruby s samp script search section select small source span strike strong style sub summary sup table tbody td template textarea tfoot th thead time tr track tt u ul var video wbr').split(' '));
const untag = (s) => String(s ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '').replace(/<br\s*\/?>/gi, '\n')
	.replace(/<\/?([A-Za-z][\w-]*)\b(?:"[^"]*"|'[^']*'|[^<>"'])*>/g, (m, n) => (TAGS.has(n.toLowerCase()) || n.includes('-') ? '' : m)); // a custom element (a-b) goes too, as the page drops it

function inline(ts) { return (ts || []).map(one).join(''); }
function one(t) {
	switch (t.type) {
		case 'text': return t.tokens ? inline(t.tokens) : unent(t.text);
		case 'escape': case 'codespan': return String(t.text ?? ''); // as written: marked gives both raw (a code span's &amp; stays &amp;)
		case 'br': return '\n';
		case 'html': return unent(untag(t.text ?? t.raw));
		case 'checkbox': return ''; // a task's box: the list item writes it (a loose item has it inside its first paragraph too)
		case 'tex': return String(t.raw ?? '').trim(); // build's maths (js/markdown.js): with its $ … $ as written
		case 'image': return unent(t.text || '');
		case 'link': {
			const words = inline(t.tokens) || unent(t.text), href = String(t.href || '');
			const bare = href.replace(/^mailto:/i, '');
			return !href || href.startsWith('#') || words.trim() === href || words.trim() === bare ? words : `${words} (${href})`;
		}
		default: return t.tokens ? inline(t.tokens) : unent(t.text ?? t.raw ?? ''); // strong, em, del, anything new
	}
}
const indent = (s, n) => s.replace(/\n/g, '\n' + ' '.repeat(n));
function block(t) {
	switch (t.type) {
		case 'space': case 'def': case 'hr': return null;
		case 'code': return String(t.text ?? '');
		case 'heading': case 'paragraph': return inline(t.tokens);
		case 'text': return t.tokens ? inline(t.tokens) : unent(t.text);
		case 'blockquote': return blocks(t.tokens).split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
		case 'list': return (t.items || []).map((it, i) => {
			const n0 = t.start === '' || t.start == null ? 1 : Number(t.start), mark = t.ordered ? `${(Number.isFinite(n0) ? n0 : 1) + i}. ` : '\u2022 ';
			const toks = (it.tokens || []).filter((x) => x.type !== 'checkbox'), box = it.task ? (it.checked ? '[x] ' : '[ ] ') : '';
			return mark + box + indent(blocks(toks, '\n'), mark.length);
		}).join('\n');
		case 'table': return [t.header || [], ...(t.rows || [])].map((r) => r.map((c) => inline(c.tokens).replace(/\s*\n\s*/g, ' ')).join('\t')).join('\n');
		case 'html': return unent(untag(t.text ?? t.raw)).trim() || null;
		case 'texBlock': return String(t.raw ?? '').trim(); // block maths with its $$ … $$
		default: return t.tokens ? inline(t.tokens) : String(t.text ?? t.raw ?? '').trim(); // anything new: what it says
	}
}
function blocks(ts, sep = '\n\n') { return (ts || []).map(block).filter((s) => s != null && s.trim() !== '').map((s) => s.replace(/\s+$/, '')).join(sep); }

/* lexer: marked's (the page's window.marked, which has build's extensions); without one the Markdown is given back as it is */
export function plainText(src, lexer = globalThis.marked?.lexer?.bind(globalThis.marked)) {
	const s = String(src ?? '');
	if (!s.trim()) return '';
	if (!lexer) return s.trim();
	try { return blocks(lexer(s)).trim(); } catch { return s.trim(); }
}
/* a reply element's text: its Markdown (js/viewer.js replyPin keeps it as el._src), else what the page shows */
export function replyText(el) {
	if (typeof el?._src === 'string') return plainText(el._src);
	return String(el?.innerText ?? el?.textContent ?? '').trim();
}
