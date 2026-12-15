// The editable spelling glossary of a meeting project (lib/meeting-glossary.mjs; notes in docs/features/meeting.md "Spelling glossary").
import { json, body, HttpError } from '../lib/http.mjs';
import { checkProject } from '../lib/meeting-records.mjs';

export function glossaryRoutes({ glossary }) {
	const name = (p) => { const c = checkProject(p); if (c.error) throw new HttpError(400, c.error); return c.value; };
	return [
		// -> {project, text (the editable file), sig (its mtime:size, for PUT), auto: [terms read from the project's notes], people: [names], path}
		['GET', '/api/meetings/glossary/:project', async ({ res, params }) => json(res, 200, await glossary.detail(name(params.project)))],
		// {text, sig?} replaces the file (at most 20 KB; atomic); sig = the GET's, and a file changed since answers 409
		['PUT', '/api/meetings/glossary/:project', async ({ req, res, params }) => {
			const project = name(params.project), b = await body(req);
			try { return json(res, 200, await glossary.save(project, b.text, typeof b.sig === 'string' ? b.sig : undefined)); } catch (e) { throw e.status ? new HttpError(e.status, e.message) : e; }
		}],
	];
}
