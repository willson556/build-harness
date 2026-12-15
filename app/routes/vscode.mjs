// "Open in VS Code" (lib/vscode.mjs): opens a viewer-visible file in a VS Code window already connected to this box.
// Moved out of server.mjs's route chain unchanged (architecture review, stage 3).
import { promises as fs, statSync } from 'node:fs';
import path from 'node:path';
import { json, body, HttpError } from '../lib/http.mjs';
import * as FV from '../lib/files.mjs';

export function vscodeRoutes({ vscode, FILE_ROOTS, FILE_RULES, HIDDEN }) {
	return [
		['POST', '/api/vscode', async ({ req, res }) => {
			const b = await body(req); const asked = String(b.path || '');
			if (!path.isAbsolute(asked)) throw new HttpError(400, 'absolute path required');
			let real; try { real = await fs.realpath(asked); } catch { throw new HttpError(404, 'not found'); }
			if (!FV.rootOf(real, FILE_ROOTS)) throw new HttpError(403, 'outside the folders this viewer may open');
			if (HIDDEN(asked, FILE_RULES) || HIDDEN(real, FILE_RULES)) throw new HttpError(403, 'hidden: may hold secrets');
			if (statSync(real).isDirectory()) throw new HttpError(400, 'a folder opens by its deep link');
			const win = /^[\w-]{8,64}$/.test(String(b.win || '')) ? String(b.win) : '';
			return json(res, 200, await vscode.open({ real, line: Math.max(0, Number(b.line) | 0), win, since: Number(b.since) || 0, wait: Boolean(b.wait), watch: Boolean(b.watch), gone: () => res.destroyed || req.socket.destroyed }));
		}],
	];
}
