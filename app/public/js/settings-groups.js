// App Settings groups and filter (Ben, 2026-12-02 design review P2-1; before that "reorder settings to make more sense", 2026-11-18):
// eight collapsible groups (<details>), each section a .sset. Open/closed per group is kept in localStorage `settingsGroups` (sparse JSON
// {group: bool}; a group's default applies until it is toggled). The filter box shows only matching sections (a section's text, or its
// group's title) and opens their groups meanwhile; the saved state comes back when it is cleared. Nothing runs at load: settings.js calls
// settingsGroups() each time it paints the sheet and keeps the filter text (getQ/setQ) across its own repaints.
export function settingsGroups({ h, lsGet, lsSet, getQ, setQ }) {
	const GK = 'settingsGroups', gState = () => { try { const v = JSON.parse(lsGet(GK) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
	const root = h('div', { id: 'app-settings' });
	const sec = (id, ...kids) => h('div', { class: 'sset', 'data-s': id }, kids);
	const group = (id, title, dflt, ...kids) => {
		const gs = gState();
		const g = h('details', { class: 'sgroup' + (id === 'danger' ? ' danger' : ''), 'data-g': id, 'data-def': dflt ? '1' : '', open: Object.hasOwn(gs, id) ? gs[id] : dflt }, h('summary', null, title), h('div', { class: 'sgbody' }, kids));
		g.addEventListener('toggle', () => { if (root.classList.contains('filtering')) return; const s = gState(); if (g.open !== (Object.hasOwn(s, id) ? s[id] : dflt)) { s[id] = g.open; lsSet(GK, JSON.stringify(s)); } });
		return g;
	};
	const none = h('div', { class: 'sub sset-none', hidden: true }, 'No setting matches');
	const applyFilter = () => {
		const q = getQ().trim().toLowerCase(), saved = gState(); let any = false;
		root.classList.toggle('filtering', Boolean(q));
		for (const g of root.querySelectorAll('.sgroup')) {
			const gm = Boolean(q) && g.querySelector('summary').textContent.toLowerCase().includes(q); let n = 0;
			for (const s of g.querySelectorAll('.sset')) { const m = !q || gm || s.textContent.toLowerCase().includes(q); s.hidden = !m; if (m) n++; }
			g.hidden = Boolean(q) && !n; g.open = q ? n > 0 : (Object.hasOwn(saved, g.dataset.g) ? saved[g.dataset.g] : Boolean(g.dataset.def));
			if (n) any = true;
		}
		none.hidden = !q || any;
	};
	const fq = h('input', { class: 'field', id: 'settings-filter', type: 'text', role: 'searchbox', enterkeyhint: 'search', placeholder: 'Filter settings', 'aria-label': 'Filter settings', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', value: getQ(),
		oninput: (e) => { setQ(e.target.value); applyFilter(); },
		onkeydown: (e) => { if (e.key === 'Escape' && fq.value) { e.preventDefault(); e.stopPropagation(); fq.value = ''; setQ(''); applyFilter(); } } });
	return { root, sec, group, none, fq, applyFilter };
}
