// The shared prompt every profile imports (lib/shared-prompt.mjs): read it, and (where this instance manages it) write it.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json, body, HttpError } from '../lib/http.mjs';

export function sharedPromptRoutes({ SP, SP_LINK, SP_EDIT, ACCOUNTS }) {
	return [
		['GET', '/api/shared-prompt', async ({ res }) => json(res, 200, { ...(await SP.readShared()), max: SP.MAX, linked: SP_LINK, editable: SP_EDIT, profiles: SP.importState(ACCOUNTS) })],
		['PUT', '/api/shared-prompt', async ({ req, res }) => {
			if (!SP_EDIT) throw new HttpError(409, 'This instance does not manage the shared prompt (SHARED_PROMPT_LINK names another DATA_DIR).');
			const b = await body(req);
			// opened before a Promote (memory explorer) or another edit: refuse instead of wiping it (the page sends the `at` it loaded)
			if (typeof b.at === 'number') { const cur = await SP.readShared(); if (Math.abs((cur.at || 0) - b.at) > 1) throw new HttpError(409, 'The shared prompt changed since you opened it (a Promote from the Projects page, or another edit). Copy your changes, close and reopen Settings, and apply them again.'); }
			const r = await SP.writeShared(b.text).catch((e) => { throw new HttpError(e.status || 500, e.message); });
			const links = SP_LINK ? SP.ensureImports(ACCOUNTS) : {};
			console.log(`[shared-prompt] saved, ${r.text.length} characters`, Object.entries(links).filter(([, v]) => v !== 'present').map(([n, v]) => `${n}: ${v}`).join(', '));
			return json(res, 200, { ...r, max: SP.MAX, linked: SP_LINK, editable: SP_EDIT, profiles: SP.importState(ACCOUNTS) });
		}],
	];
}
