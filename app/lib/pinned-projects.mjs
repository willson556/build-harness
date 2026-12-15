// The shared `pinnedProjects` pref (Ben, 2026-12-02: pinned projects as collapsible groups in the sidebar): an ordered list of project
// names (a chat's folder name as the list shows it: "Home", "Scratch" too). Validation for PUT /api/prefs.
export const PIN_PROJECTS_MAX = 50, PIN_PROJECT_NAME_MAX = 200;
// Returns the cleaned list (trimmed to nothing, duplicates dropped, first one wins), or null when the value is not a valid list:
// not an array, more than 50 entries, or an entry that is not a non-empty string of at most 200 characters.
export function cleanPinnedProjects(v) {
	if (!Array.isArray(v) || v.length > PIN_PROJECTS_MAX) return null;
	const out = [];
	for (const x of v) {
		if (typeof x !== 'string' || !x.trim() || x.length > PIN_PROJECT_NAME_MAX) return null;
		if (!out.includes(x)) out.push(x);
	}
	return out;
}
