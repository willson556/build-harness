// Share from the iPhone (lib/share-upload.mjs; docs/features/file-viewer.md "Share from iPhone (/api/share)"). The Share extension's
// background URLSession posts a manifest and one raw PUT per file, in any order; build posts the share once everything is in.
//   POST /api/share/<cid>        manifest { target: thought|new|chat, chat?, cwd?, note?, url?, files: [{name, mediaType, bytes}] }
//   PUT  /api/share/<cid>/<n>    the raw bytes of file n (0-based), streamed to disk
//   GET  /api/share/<cid>        { manifest, have: [n…], sent, to?, id?, error? }
// POST and PUT answer with that same object; the request that completes the set sends the share and answers sent: true.
import { json, body, HttpError } from '../lib/http.mjs';
import path from 'node:path';
import { CID, ShareUploads, buildMessage } from '../lib/share-upload.mjs';
import { postThought } from '../lib/concierge.mjs';
import { moveFolder } from '../lib/folders.mjs';
import { THOUGHT_CONCIERGE, SHARE_MAX } from '../lib/config.mjs';
import { safeName } from './desktop.mjs';

const THOUGHT_MAX = 4000;

/** What the share does once it is complete, as the functions ShareUploads takes. */
export function shareTargets({ chat, board, defaults, moveRoots, ACCOUNTS, DEFAULT_ACCOUNT, SCRATCH, UUID }) {
	const account = ACCOUNTS.some((a) => a.name === DEFAULT_ACCOUNT) ? DEFAULT_ACCOUNT : ACCOUNTS[0].name;
	// the folder a "new" share starts in, as POST /api/sessions picks it (empty = the profile's default folder)
	const folder = async (m) => {
		const dest = await moveFolder(m.cwd.trim() || (defaults ? (await defaults.resolve(account)).cwd : ''), { ...moveRoots, create: false });
		if (chat.mayRun && !chat.mayRun(dest.cwd)) throw new HttpError(403, 'This instance may only run sessions inside its scratch folder.');
		return dest;
	};
	return {
		async check(m) {
			if (m.target === 'chat') { if (!UUID.test(m.chat)) throw new HttpError(400, 'chat must be a chat id for target "chat"'); if (!await chat.view(m.chat)) throw new HttpError(400, 'no such chat'); }
			if (m.target === 'new') await folder(m);
		},
		async send(m, paths, { memo, persist }) {
			const { text, images, files } = await buildMessage(m, paths, { limit: m.target === 'thought' ? THOUGHT_MAX : 0 });
			if (m.target === 'thought') {
				const r = await postThought({ chat, board, cwd: SCRATCH, useConcierge: THOUGHT_CONCIERGE }, { text, images, files });
				return r.to === 'board' ? { to: 'board' } : { to: 'thought', id: r.session };
			}
			if (m.target === 'new') {
				// a retry after a failed send goes on in the chat the first attempt made, never a second one
				let v = memo.chat ? await chat.view(memo.chat) : null;
				if (!v) { const dest = await folder(m); await dest.make?.(); v = await chat.create({ cwd: dest.cwd, account }); memo.chat = v.id; await persist(); }
				await chat.message(v, { text, images, files, when: 'now', via: 'typed' });
				return { to: 'chat', id: v.id };
			}
			const v = await chat.view(m.chat);
			if (!v) throw new HttpError(404, 'that chat is gone');
			await chat.message(v, { text, images, files, when: 'now', via: 'typed' });
			return { to: 'chat', id: v.id };
		},
	};
}

// `moveRoots` has no `refresh`: a share never makes a folder (create stays false), so the project list is not touched.
export function shareUploadRoutes({ chat, board, defaults, DATA, HOME, PROJECTS, SCRATCH, ACCOUNTS, DEFAULT_ACCOUNT, UUID }) {
	const targets = shareTargets({ chat, board, defaults, moveRoots: { home: HOME, projects: PROJECTS, scratch: SCRATCH }, ACCOUNTS, DEFAULT_ACCOUNT, SCRATCH, UUID });
	const shares = new ShareUploads({ dir: path.join(DATA, 'uploads', 'share'), max: SHARE_MAX, cleanName: safeName, ...targets });
	// shares that never complete are deleted after 7 days: once a minute after boot, then every 6 hours (one folder listing, async)
	setTimeout(() => shares.sweep().catch(() => {}), 60_000).unref(); setInterval(() => shares.sweep().catch(() => {}), 6 * 3600_000).unref();
	const where = { cid: CID, n: /^\d{1,2}$/ };
	return [
		['GET', '/api/share/:cid', async ({ res, params }) => json(res, 200, await shares.poll(params.cid)), { where }],
		['POST', '/api/share/:cid', async ({ req, res, params }) => json(res, 200, await shares.putManifest(params.cid, await body(req))), { where }],
		['PUT', '/api/share/:cid/:n', async ({ req, res, params }) => json(res, 200, await shares.putFile(params.cid, Number(params.n), req)), { where }],
	];
}
