/* Folder lists shared by New chat, Move and App Settings.
   - looksLikePath / folderComplete: path completion for the folder lists (Ben, 2026-11-30): what looks like a path (~/…, /…, or
     project/sub) lists the folders on disk that complete it (GET /api/folders, lib/folders.mjs), folders without chats included. Each row
     picks that folder; › or Tab goes into it. `newRow(r, text)` may add a row for a typed folder that does not exist yet. (Moved here from
     chat-sheets.js so Settings can use it too.)
   - newFolderPref / pickNewFolder: the default folder per profile for new chats (Ben, 2026-12-03, task board: "let Ben set a default
     working folder per Claude profile (personal and work) in app settings ... an obvious way to change it and a sensible fallback when
     the folder is missing"). App Settings → Chats → "Folder for new chats": one row per profile with Change; the New chat list preselects
     it and ends with a "Change default folder" row. Stored server side (prefs.json newFolders, lib/default-folder.mjs); a folder that is
     gone means Home, and the row says so in the warning colour.
   Nothing runs at load. */
import { h, api, toast, fail } from '/js/core.js';

export const looksLikePath = (t) => /^(~(\/|$)|\/)/.test(t) || (t.includes('/') && !/\s/.test(t)); // keep in step with pathLike in lib/folders.mjs
// `self` (Move, 2026-12-16): a typed folder ending in / gets a first row for that folder itself, so Tab into a project then Enter moves there
export const folderComplete = (newRow = null, { self = false } = {}) => ({ test: looksLikePath, fetch: async (text) => {
	const r = await api('GET', `/api/folders?q=${encodeURIComponent(text)}`);
	const rows = r.items.map((it) => ({ name: it.show, desc: 'folder', path: it.path, fill: it.show + '/' }));
	if (self && r.exists && /\/$|^~$/.test(text) && r.base) rows.unshift({ name: text.length > 1 ? text.replace(/\/$/, '') : text, desc: 'this folder', path: r.base });
	const extra = !r.exists && !r.slow && newRow ? newRow(r, text) : null;
	if (r.more) rows.push({ name: `${r.more} more`, desc: 'type more of the name', path: null, inert: true });
	if (r.slow) rows.unshift({ name: 'The folder list is busy or slow', desc: 'type the whole path, or wait and type on', path: null, inert: true });
	return extra ? [...rows, extra] : rows;
} });

const why = (d) => (d.why === 'slow' ? 'is not answering' : d.why === 'not a folder' ? 'is not a folder' : 'is missing');
// one line about a profile's default: what New chat does with it
export const defaultDesc = (d) => (!d ? 'Home (no default set)' : d.missing ? `${d.hint} ${why(d)}, so new chats start in Home` : d.hint);

/* The picker: Home (= no default), the workspace projects, path completion, or a typed path. `projects`/`root` come from GET /api/projects;
   `done()` runs after a save, `onBack` (optional) goes back to where it was opened from. */
export function pickNewFolder({ account, many, projects, root, current, keyList, TAB, done, onBack = null }) {
	const save = async (p, typed) => {
		if (p.inert) return;
		const val = p.anyFolder ? String(typed || '').trim() : p.path;
		if (p.anyFolder && !val) return toast('Type a folder name or a full path.');
		try {
			await api('PUT', '/api/prefs', { newFolder: val, account, tab: TAB });
			const who = many ? `New ${account} chats` : 'New chats';
			toast(val ? `${who} start in ${p.anyFolder ? val : p.name}.` : `${who} start in Home.`);
			done?.();
		} catch (e) { fail(e); }
	};
	const where = (t) => (/^[~/]/.test(t) ? t : `${root ? root.replace(/\/$/, '') + '/' : 'workspace/'}${t}`);
	const ANY = { name: 'Another folder', desc: 'type a workspace folder’s name, or any folder’s full path', pin: true, raw: true, anyFolder: true, typed: (t) => (t ? `use ${where(t)}` : 'type a workspace folder’s name, or any folder’s full path') };
	const rows = projects.filter((p) => p.name !== 'Scratch').map((p) => (p.name === 'Home'
		? { name: 'Home', desc: 'no default: new chats start in your home folder', path: '' }
		: { ...p, desc: p.path === current ? `the default now · ${p.hint}` : p.hint }));
	if (current && !rows.some((p) => p.path === current)) rows.unshift({ name: current.split('/').pop() || current, path: current, desc: `the default now · ${current}` }); // a folder outside the workspace list
	const items = [ANY, ...rows];
	const at = items.findIndex((p) => (current ? p.path === current : p.path === ''));
	keyList({ title: many ? `New ${account} chats start in…` : 'New chats start in…', items, sel: at > 0 ? at : 1, onPick: save, filter: true, placeholder: 'A folder, or a path', onBack, fuzzy: true, complete: folderComplete() });
}

/* App Settings section. Painted with "Checking…", then one row per profile from GET /api/projects (which checks each folder still exists). */
export function newFolderPref({ S, keyList, TAB, again }) {
	const accts = S.accounts.length ? S.accounts : [S.defaultAccount || 'personal'], many = accts.length > 1;
	const box = h('div', { id: 'new-folder' }, h('div', { class: 'sub' }, 'Checking…'));
	api('GET', '/api/projects').then(({ projects, root, defaults = {} }) => box.replaceChildren(...accts.map((a) => {
		const d = defaults[a];
		return h('div', { class: 'acct', 'data-acct': a },
			h('span', { class: 'ol' }, h('b', null, many ? a : 'New chats'), h('span', { class: 'nf-where' + (d?.missing ? ' nf-missing' : '') }, defaultDesc(d))),
			h('button', { class: 'pill-btn', type: 'button', id: `nf-change-${a}`, 'aria-label': `Change the folder for new ${many ? a + ' ' : ''}chats`,
				onclick: () => pickNewFolder({ account: a, many, projects, root, current: d?.path || '', keyList, TAB, done: again, onBack: again }) }, 'Change'));
	})), (e) => { if (e.message !== 'Locked') box.replaceChildren(h('div', { class: 'sub' }, `Could not read the folders (${e.message}).`)); });
	return [h('h3', null, 'Folder for new chats'), box,
		h('div', { class: 'sub' }, `Where a new chat starts when you do not pick a folder: the one New chat picks when you press Enter or tap it first, and where the board and other chats start work that names no project.${many ? ' Each profile has its own.' : ''} If the folder is gone, chats start in Home. On all your browsers.`)];
}
