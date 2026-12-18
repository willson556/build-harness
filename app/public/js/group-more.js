/* One "show more / show less" for every group of chats in the sidebar (Ben, 2026-12-18, task board: "Make it so I can view more or
   less in a pinned section or project. Try to unify the behavior of the sections with projects."). The Pinned chats ('pin'), a pinned
   project's group ('p:<name>') and one of his sections ('s:<id>') all go through here, so they behave alike:
   - open, a group shows its first GROUP_MAX chats; the rest wait behind "Show N more of M" (GROUP_STEP more each press);
   - once shown past GROUP_MAX, "Show less" folds it back to GROUP_MAX (one line with "Show more" while there is still more);
   - the open chat is never hidden by the limit: if it sits further down, the group shows down to it (in place, so the order stays the
     group's own and a drag still saves a true order);
   - how many each group shows is kept per device (localStorage groupShow), like the folds (projFold, sectFold, pinFold); a group back at
     GROUP_MAX is not stored. Unpinning a project or deleting a section forgets its count (forget). A chat just pinned (menu or drag) that
     lands past the limit raises the Pinned count to show it (showAtLeast).
   The footer is a div carrying the group's own classes and data attributes (projmore + data-project, sectmore + data-section) so the
   drag code (js/sidebar-drag.js measure) still counts it as part of its group. Nothing runs at load: initGroupMore(ctx) makes the
   closures once per page (S.GM) and every caller gets the same ones. */
import { h } from '/js/core.js';
export const GROUP_MAX = 8, GROUP_STEP = 25;
export function initGroupMore({ S, cachedEl, armFold, paintSessions }) {
	if (S.GM) return S.GM;
	try { S.groupShow = JSON.parse(localStorage.getItem('groupShow') || '{}') || {}; } catch { S.groupShow = {}; }
	const save = () => { try { localStorage.setItem('groupShow', JSON.stringify(S.groupShow)); } catch {} };
	if (!S.groupShow || typeof S.groupShow !== 'object' || Array.isArray(S.groupShow)) S.groupShow = {};
	const asked = (key) => { const v = Number(S.groupShow[key]); return Number.isFinite(v) ? Math.max(GROUP_MAX, Math.floor(v)) : GROUP_MAX; }; // a bad stored value counts as none
	function set(key, n) { if (n > GROUP_MAX) S.groupShow[key] = n; else delete S.groupShow[key]; save(); armFold?.(); paintSessions(); }
	// the chats to draw: the first asked(key), or down to the open chat when it is further
	function cut(key, list) { let n = asked(key); if (list.length <= n) return list; const i = list.findIndex((s) => s.id === S.current); if (i >= n) n = i + 1; return list.slice(0, n); }
	// the footer under the drawn chats, or null: "Show N more of M" while some are left, "Show less" once he asked for more than GROUP_MAX
	function foot(key, list, shown, attrs = {}) {
		const left = list.length - shown, less = asked(key) > GROUP_MAX && shown > GROUP_MAX;
		if (left <= 0 && !less) return null;
		return cachedEl('gm:' + key, `${left}|${less}|${shown}|${attrs.class || ''}`, () => h('div', { ...attrs, class: 'grpmore' + (attrs.class ? ' ' + attrs.class : '') },
			left > 0 ? h('button', { class: 'jobmore gm-more', type: 'button', onclick: () => set(key, shown + GROUP_STEP) }, `Show ${Math.min(GROUP_STEP, left)} more of ${left}`) : null,
			less ? h('button', { class: 'jobmore gm-less', type: 'button', onclick: () => set(key, GROUP_MAX) }, 'Show less') : null));
	}
	// draw a group's chats with its footer: kids gets the elements, rows the chats in drawn order (the keyboard's list)
	function draw(key, list, row, kids, rows, attrs) { const show = cut(key, list); for (const s of show) { rows?.push(s); kids.push(row(s)); } const f = foot(key, list, show.length, attrs); if (f) kids.push(f); return show; }
	// show at least n (a chat just pinned below the limit must not land behind Show more); the caller repaints
	function showAtLeast(key, n) { if (n > asked(key)) { S.groupShow[key] = n; save(); } }
	function forget(key) { if (key in S.groupShow) { delete S.groupShow[key]; save(); } }
	S.GM = { cut, foot, draw, forget, set, showAtLeast };
	return S.GM;
}
