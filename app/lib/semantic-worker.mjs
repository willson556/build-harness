// The meaning search's thread (see semantic.mjs): loads the local model on first need, embeds transcripts and answers queries,
// away from the server's event loop. Without @huggingface/transformers installed it answers every query with an error (the
// page then shows no "Similar chats" section) and embeds nothing.
import { parentPort, workerData } from 'node:worker_threads';
import { SemanticIndex, MODEL, modelUse } from './semantic.mjs';

const W = workerData || {};
const USE = modelUse(W.model || MODEL);
let loading = null;
function extractor() {
	return (loading ||= (async () => {
		const { pipeline, env } = await import('@huggingface/transformers');
		if (W.models) env.cacheDir = W.models;
		env.allowRemoteModels = W.download !== false; // the one network use: fetching the model files once (huggingface.co); no chat text is sent
		return pipeline('feature-extraction', W.model || MODEL, { dtype: 'q8', session_options: { intraOpNumThreads: Math.max(1, Number(W.threads) || 2), interOpNumThreads: 1, enableCpuMemArena: false } /* the arena grew past 700 MB over varied batch shapes; off it stays ~430 MB at the same speed */ });
	})().catch((e) => { loading = null; throw e; }));
}
// one model call at a time (a query waits behind at most one batch of the background embedding)
let chain = Promise.resolve(), idleT = null;
const IDLE_MS = Math.max(10_000, Number(W.idleMs) || 25 * 60_000);
function embed(texts) { clearTimeout(idleT); const run = chain.then(() => embedNow(texts)); chain = run.catch(() => {}); run.finally(() => { clearTimeout(idleT); idleT = setTimeout(unload, IDLE_MS); }).catch(() => {}); return run; }
// nobody searched or embedded for IDLE_MS: give the model's ~430 MB back; the next query loads it again from the local files (~0.1 s)
function unload() {
	const p = loading; if (!p) return;
	chain = chain.then(async () => { if (loading !== p) return; loading = null; try { await (await p).dispose(); } catch {} });
}
async function embedNow(texts) {
	const ex = await extractor();
	const out = await ex(texts, { pooling: USE.pooling, normalize: true });
	const [n, dim] = out.dims, data = out.data;
	return Array.from({ length: n }, (_, i) => data.subarray(i * dim, (i + 1) * dim));
}

const ix = new SemanticIndex({ dir: W.dir || null, embed, model: W.model || MODEL });
parentPort.on('message', async (m) => {
	try {
		if (m.t === 'sync') { ix.sync(m.rows || []); return; }
		if (m.t === 'docs') { ix.setDocs(m.rows || []); return; }
		if (m.t === 'query') {
			const t0 = Date.now();
			// changed transcripts are noticed at most every 3 s; the answer does not wait for them (pending says how many are left)
			if (t0 - ix.statAt > 3000) { ix.statAt = t0; ix.sync(m.rows || []); }
			const [qv] = await embed([USE.query + String(m.q || '').slice(0, 500)]);
			const r = ix.match((m.rows || []).concat(ix.docRows || []), qv, { limit: m.limit || 20 }); // chats, then the meetings and files last sent
			parentPort.postMessage({ n: m.n, ...r, ms: Date.now() - t0 });
		}
	} catch (e) { if (m.n) parentPort.postMessage({ n: m.n, error: `semantic search unavailable: ${e?.message || e}` }); }
});
