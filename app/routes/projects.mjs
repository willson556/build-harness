// The folders a new chat can start in.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { json } from '../lib/http.mjs';
import { completeFolder } from '../lib/folders.mjs';

// root: the workspace folder, where Move's "new folder" row puts a bare name
// GET /api/folders?q=<typed path>: the sub-folders that complete it (lib/folders.mjs completeFolder), for New session and Move
// defaults: lib/default-folder.mjs; `defaults` in the answer = each profile's default folder for new chats ({ path, hint, missing })
// nested: lib/nested-projects.mjs, `nested` in the answer (only with ?nested=1: the Move sheet) = folders one level inside the workspace projects ({ name: 'parent/child', path, parent }), from a cache
export function projectsRoutes({ projects, root, home, defaults = null, nested = null }) {
	return [
		['GET', '/api/projects', async ({ res, url }) => json(res, 200, { projects: projects(), root, defaults: defaults ? await defaults.status() : {}, ...(url.searchParams.get('nested') === '1' ? { nested: nested ? nested.list() : [] } : {}) })],
		['GET', '/api/folders', async ({ res, url }) => json(res, 200, await completeFolder(url.searchParams.get('q') || '', { home, projects: root }))],
	];
}
