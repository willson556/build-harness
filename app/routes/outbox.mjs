// The Quick thought search's "send to this chat" with Undo (lib/outbox.mjs). Ben's page only (ctl: 'never'): a chat hands work to another
// chat with buildctl send, never through this.
import path from 'node:path';
import { HttpError, json, body } from '../lib/http.mjs';
import { Outbox } from '../lib/outbox.mjs';
import { outboxHoldMs } from '../lib/config.mjs';

// each send goes out as Ben's own typed message (via 'typed'), into a running turn unless he picked "after it finishes"
export function outboxFor({ DATA, chat }) {
	const outbox = new Outbox({ file: path.join(DATA, 'outbox.json'), holdMs: outboxHoldMs(), deliver: async (it) => {
		const v = await chat.view(it.to); if (!v) throw new Error('that chat is not there any more');
		await chat.message(v, { text: it.text, when: it.when, via: 'typed' });
	} });
	outbox.load().catch((e) => console.error('[outbox]', e.message));
	return outbox;
}

export function outboxRoutes({ DATA, chat, UUID, outbox = outboxFor({ DATA, chat }) }) {
	const never = { ctl: 'never' };
	return [
		['POST', '/api/outbox', async ({ req, res }) => {
			const b = await body(req);
			const to = String(b.to || ''), text = typeof b.text === 'string' ? b.text : '';
			if (!UUID.test(to)) throw new HttpError(400, 'to: a chat id');
			if (!text.trim()) throw new HttpError(400, 'empty message');
			if (text.length > 200_000) throw new HttpError(413, 'That message is too long (200,000 characters at most).');
			if (!(await chat.view(to))) throw new HttpError(404, 'no such chat');
			try { return json(res, 202, await outbox.add({ to, text, when: b.when === 'after' ? 'after' : 'now' })); }
			catch (e) { throw e.status ? new HttpError(e.status, e.message) : e; }
		}, never],
		['DELETE', '/api/outbox/:id', async ({ res, params }) => {
			const it = await outbox.cancel(params.id);
			if (!it) throw new HttpError(410, 'It already went out.');
			return json(res, 200, { cancelled: true, to: it.to, text: it.text });
		}, never],
		['GET', '/api/outbox/:id', async ({ res, params }) => {
			const s = outbox.state(params.id); if (!s) throw new HttpError(404, 'unknown');
			return json(res, 200, s);
		}, never],
	];
}
