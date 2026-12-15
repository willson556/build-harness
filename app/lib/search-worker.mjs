// The search index's thread (see search.mjs): reads transcripts and answers queries, away from the server's event loop.
import { parentPort, workerData } from 'node:worker_threads';
import { Index } from './search.mjs';

const ix = new Index(workerData?.dir || null);
parentPort.on('message', (m) => {
	try {
		if (m.t === 'sync') { ix.sync(m.rows || []); return; }
		if (m.t === 'query') {
			const t0 = Date.now();
			// changed transcripts are noticed at most every 3 s; the answer does not wait for them (pending says how many are left)
			if (t0 - ix.statAt > 3000) { ix.statAt = t0; ix.sync(m.rows); }
			const r = ix.search(m.rows, m.q, { limit: m.limit || 80, ...(m.opts || {}) });
			parentPort.postMessage({ n: m.n, ...r, ms: Date.now() - t0 });
		}
		if (m.t === 'files') { // files touched (⌃G): the same 3 s look for changed transcripts
			const t0 = Date.now();
			if (t0 - ix.statAt > 3000) { ix.statAt = t0; ix.sync(m.rows); }
			parentPort.postMessage({ n: m.n, ...ix.files(m.rows, m.q, { limit: m.limit || 30 }), ms: Date.now() - t0 });
		}
		if (m.t === 'refs') { // links, paths and pictures written in chats (Quick thought search)
			const t0 = Date.now();
			if (t0 - ix.statAt > 3000) { ix.statAt = t0; ix.sync(m.rows); }
			parentPort.postMessage({ n: m.n, ...ix.refs(m.rows, m.q, { limit: m.limit || 200 }), ms: Date.now() - t0 });
		}
	} catch (e) { if (m.n) parentPort.postMessage({ n: m.n, error: String(e?.message || e) }); }
});
