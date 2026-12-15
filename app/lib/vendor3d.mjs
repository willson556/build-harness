/* The file viewer's 3D preview libraries (Ben, 2026-12-09: "can you add stl and step preview"; js/model-view.js): three.js and
   OpenCascade compiled to WASM (occt-import-js), served from node_modules under /vendor/3d/ and nothing else. The page asks for them
   only when a model opens, so a normal chat page never loads a byte of them.
   - A fixed list of files; any other name is a 404 (no path from the URL reaches the disk).
   - three's addons import the bare name 'three'; the page has no import map for it, so that one specifier is pointed at our copy.
   - Each file is read and gzipped once, asynchronously (three.core.js is 1.5 MB and the WASM 7.6 MB: file()'s sync brotli would
     hold the event loop for seconds), and kept in memory until the next restart (node_modules only changes with a deploy).
   - The STEP worker is ours (WORKER below, not the package's: that one swallows errors, so a failure left the page waiting forever).
     It and its WASM get a policy of their own that allows compiling WebAssembly and, because Emscripten's embind glue builds its
     bindings with new Function, eval. Only inside that worker: it runs nothing but this vendored code on the file's bytes and has
     no DOM; the page's own policy is unchanged. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { CSP, MIME, SECURE, HttpError } from './http.mjs';

const T = 'three/build/', J = 'three/examples/jsm/', O = 'occt-import-js/dist/';
export const FILES = {
	'three.module.js': T + 'three.module.js', 'three.core.js': T + 'three.core.js',
	'addons/controls/OrbitControls.js': J + 'controls/OrbitControls.js',
	'addons/loaders/STLLoader.js': J + 'loaders/STLLoader.js', 'addons/loaders/OBJLoader.js': J + 'loaders/OBJLoader.js',
	'addons/loaders/GLTFLoader.js': J + 'loaders/GLTFLoader.js', 'addons/loaders/3MFLoader.js': J + 'loaders/3MFLoader.js',
	'addons/utils/BufferGeometryUtils.js': J + 'utils/BufferGeometryUtils.js', 'addons/utils/SkeletonUtils.js': J + 'utils/SkeletonUtils.js',
	'addons/libs/fflate.module.js': J + 'libs/fflate.module.js', 'addons/environments/RoomEnvironment.js': J + 'environments/RoomEnvironment.js',
	'occt/worker.js': null, 'occt/occt-import-js.js': O + 'occt-import-js.js', 'occt/occt-import-js.wasm': O + 'occt-import-js.wasm',
};
export const CSP_WASM = CSP.replace("default-src 'self';", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval';");
// the worker: reads one file, answers { ok, result } with the arrays as typed arrays (transferred, not copied), or { ok: false, error }
const WORKER = `importScripts('occt-import-js.js');
let occt = null;
onmessage = async (ev) => {
	try {
		occt ??= await occtimportjs({ locateFile: (p) => p });
		const r = occt.ReadFile(ev.data.format, ev.data.buffer, ev.data.params), moved = [];
		for (const m of r.meshes || []) {
			for (const a of [m.attributes.position, m.attributes.normal, m.index]) if (a && Array.isArray(a.array)) { a.array = a === m.index ? Uint32Array.from(a.array) : Float32Array.from(a.array); moved.push(a.array.buffer); }
		}
		postMessage({ ok: true, result: r }, moved);
	} catch (e) { postMessage({ ok: false, error: String((e && e.message) || e) }); }
};
self.addEventListener('unhandledrejection', (e) => postMessage({ ok: false, error: String((e.reason && e.reason.message) || e.reason) }));
`;
export const rewriteThree = (src) => src.replace(/(\bfrom\s*)(['"])three\2/g, "$1'/vendor/3d/three.module.js'");
const gz = promisify(gzip);

const MODULES = path.join(import.meta.dirname, '..', 'node_modules'); // the app's own node_modules, beside lib/
const memo = new Map(); // name -> Promise<{ body, zipped, tag }>
export function load3d(name) { return load(name); } // the public file page's copy (lib/share.mjs, /s/_/3d/: its paths rewritten there)
function load(name) {
	let p = memo.get(name);
	if (!p) {
		p = (async () => {
			let body = FILES[name] ? await fs.readFile(path.join(MODULES, FILES[name])) : Buffer.from(WORKER);
			if (name.startsWith('addons/')) body = Buffer.from(rewriteThree(body.toString('utf8')));
			const zipped = await gz(body, { level: 6 });
			return { body, zipped, tag: `W/"3d-${body.length.toString(36)}-${zipped.length.toString(36)}"` };
		})();
		memo.set(name, p); p.catch(() => memo.delete(name));
	}
	return p;
}
// GET /vendor/3d/<name> (server.mjs)
export async function serve3d(req, res, rest) {
	const name = rest.join('/');
	if (!Object.hasOwn(FILES, name)) throw new HttpError(404, 'not found');
	let f; try { f = await load(name); } catch { throw new HttpError(404, 'not found'); }
	const ext = name.split('.').pop();
	const head = { ...SECURE, 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'public, max-age=86400', etag: f.tag, vary: 'Accept-Encoding', ...(name.startsWith('occt/') ? { 'content-security-policy': CSP_WASM } : {}) };
	if (req.headers['if-none-match'] === f.tag) { res.writeHead(304, head); return res.end(); }
	const zip = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
	const body = zip ? f.zipped : f.body;
	res.writeHead(200, { ...head, ...(zip ? { 'content-encoding': 'gzip' } : {}), 'content-length': body.length });
	res.end(req.method === 'HEAD' ? undefined : body);
}
