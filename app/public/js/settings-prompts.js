// The shared prompt in App Settings (Ben, 2026-11-19; lib/shared-prompt.mjs): each profile's CLAUDE.md imports one file, so terminal sessions and
// build chats on any account read it when they start. Settings shows a summary row; Edit opens the editor in a sub-sheet ("design review"
// P2-1, 2026-12-02: the editor was a big box in the middle of the scroll). Nothing runs at load.
export function sharedPromptBox({ h, api, ago, toast, fail, openSheet, backBtn }) {
	const sharedEdit = (r0) => {
		const holder = h('div', { id: 'shared-edit' });
		const paint = (r) => {
			const hadFocus = document.activeElement?.id === 'shared-text';
			const box = h('textarea', { class: 'field mono-edit', id: 'shared-text', rows: 12, readonly: r.editable === false, maxlength: String(r.max), spellcheck: 'false', 'aria-label': 'Shared prompt', placeholder: 'Notes every Claude on this box should know, whichever profile it runs on.' }, r.text);
			const save = h('button', { class: 'btn go', type: 'button', disabled: true }, 'Save');
			box.addEventListener('input', () => { save.disabled = box.value === r.text; });
			const go = async () => { save.disabled = true; try { const n = await api('PUT', '/api/shared-prompt', { text: box.value, at: r.at }); toast('Shared prompt saved. Chats that start from now on read it.'); paint(n); } catch (e) { fail(e); save.disabled = false; } };
			save.onclick = go;
			box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!save.disabled) go(); } });
			const missing = (r.profiles || []).filter((p) => !p.imports);
			holder.replaceChildren(
				h('div', { class: 'sub mb-2' }, `Notes every profile (${(r.profiles || []).map((p) => p.name).join(', ')}) reads when a chat or terminal session starts: each profile's CLAUDE.md imports this file. A profile's own notes stay in its CLAUDE.md.`),
				box,
				h('div', { class: 'row mt-1' }, save, h('span', { class: 'sub' }, `${r.path}${r.at ? ` · saved ${ago(r.at)}` : ''}`)),
				r.editable === false ? h('div', { class: 'sub' }, 'Read only here: this instance does not manage the shared prompt.') : '',
				missing.length ? h('div', { class: 'sub c-warn' }, `Not imported by: ${missing.map((p) => p.name).join(', ')}${r.linked ? '' : ' (this instance does not link profiles)'}.`) : '');
			if (hadFocus) box.focus();
		};
		openSheet(h('div', { id: 'shared-sheet' }, backBtn(), h('h2', null, 'Shared prompt (every profile)'), holder)); paint(r0);
	};
	const shared = h('div', { id: 'shared-prompt' }, h('div', { class: 'sub' }, 'Checking…'));
	api('GET', '/api/shared-prompt').then((r) => {
		const missing = (r.profiles || []).filter((p) => !p.imports);
		shared.replaceChildren(
			h('div', { class: 'acct' }, h('span', { class: 'ol' }, h('b', null, 'Shared by every profile'), h('span', null, `${r.path} · ${r.text.length.toLocaleString()} characters${r.at ? ` · saved ${ago(r.at)}` : ''}`)),
				h('button', { class: 'pill-btn', id: 'shared-edit-btn', type: 'button', onclick: () => sharedEdit(r) }, r.editable === false ? 'View' : 'Edit')),
			missing.length ? h('div', { class: 'sub c-warn' }, `Not imported by: ${missing.map((p) => p.name).join(', ')}${r.linked ? '' : ' (this instance does not link profiles)'}.`) : '');
	}, (e) => { if (e.message !== 'Locked') shared.replaceChildren(h('div', { class: 'sub' }, `Could not read it (${e.message}).`)); });

	return shared;
}
