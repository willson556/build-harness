// Bold and italic in sidebar rows (moved out of sidebar.js on 2026-12-02 to keep that file from growing).
import { h } from '/js/core.js';
/* Bold and italic in the chat list (Ben, 2026-11-30: "the chat list in the sidebar should also render bold and italic markdown in chat
   titles"): **x** / __x__ bold, *x* / _x_ italic, ***x*** both, in a row's title and its preview line. Built as DOM nodes from text, never
   HTML. A marker counts only at a word edge with no space inside it, so snake_case, *.js globs, paths and "2 * 3" stay as they are. */
const INLINE_MD = /(^|[^\w*/.\\])(\*{1,3}|_{1,3})(?=\S)([\s\S]*?\S)\2(?![\w*/\\]|\.\w)/; // not next to / . \ either: paths like my_dir/__init__.py stay as written
export function inlineMd(text) {
	const out = []; let rest = String(text ?? '');
	for (let m; (m = INLINE_MD.exec(rest));) {
		const at = m.index + m[1].length, n = m[2].length, inner = inlineMd(m[3]);
		if (at) out.push(rest.slice(0, at));
		out.push(n === 3 ? h('strong', null, h('em', null, inner)) : h(n === 2 ? 'strong' : 'em', null, inner));
		rest = rest.slice(m.index + m[0].length);
	}
	if (rest) out.push(rest);
	return out;
}
