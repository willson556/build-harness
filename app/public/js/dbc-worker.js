/* The CAN database viewer's worker (js/dbc-view.js readDb starts one per file shown and ends it with the answer): fetches the file's
   raw bytes (progress messages {progress: {loaded, total}} as they come), decodes UTF-8 or Windows-1252 (js/dbc-parse.js decodeText),
   reads it as DBC, KCD, SYM or ARXML (by its content first, then its extension), checks it, and answers {db} or {error}. */
import { decodeText, parseDbc, checkDb } from '/js/dbc-parse.js';

// which reader: XML by its root (Kayak's NetworkDefinition or AUTOSAR), PEAK's "FormatVersion=" first line, else DBC
export function sniff(text, path) {
	const head = text.slice(0, 4096), ext = (/\.([a-z0-9]+)$/i.exec(path || '')?.[1] || '').toLowerCase();
	if (/^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<NetworkDefinition\b/.test(head) || (ext === 'kcd' && head.trimStart().startsWith('<'))) return 'kcd';
	if (/<AUTOSAR\b/.test(head) || (ext === 'arxml' && head.trimStart().startsWith('<'))) return 'arxml';
	if (/^\s*FormatVersion\s*=/.test(head) || ext === 'sym') return 'sym';
	return 'dbc';
}

const lines = (t) => { let n = t.length ? 1 : 0; for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) n++; return n; };

self.onmessage = async (e) => {
	const { url } = e.data || {};
	try {
		const t0 = performance.now();
		const res = await fetch(url, { credentials: 'same-origin' });
		if (!res.ok) throw new Error(res.status === 404 ? 'the file is gone' : `the server answered ${res.status}`);
		const total = Number(res.headers.get('content-length')) || 0, parts = [];
		let loaded = 0, last = 0;
		const reader = res.body.getReader();
		for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); loaded += value.length; if (performance.now() - last > 150) { last = performance.now(); self.postMessage({ progress: { loaded, total } }); } }
		const buf = new Uint8Array(loaded); let at = 0; for (const p of parts) { buf.set(p, at); at += p.length; }
		const { text, encoding } = decodeText(buf);
		const kind = sniff(text, new URL(url, self.location.href).searchParams.get('path'));
		let db;
		if (kind === 'dbc') db = parseDbc(text);
		else { const F = await import('/js/can-formats.js'); db = F[{ kcd: 'parseKcd', sym: 'parseSym', arxml: 'parseArxml' }[kind]](text); }
		db.encoding = encoding; db.bytes = loaded; db.lines = lines(text);
		checkDb(db);
		db.ms = Math.round(performance.now() - t0);
		self.postMessage({ db });
	} catch (err) { self.postMessage({ error: err?.message || String(err) }); }
};
