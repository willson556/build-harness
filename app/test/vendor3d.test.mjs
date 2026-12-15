// lib/vendor3d.mjs: the 3D preview's libraries under /vendor/3d/ (a fixed list, 'three' pointed at our copy, the worker's own policy)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { serve3d, rewriteThree, FILES, CSP_WASM } from '../lib/vendor3d.mjs';
import { MEDIA, rawType } from '../lib/files.mjs';

const MODS = path.join(import.meta.dirname, '..', 'node_modules');
const have = existsSync(path.join(MODS, 'three/build/three.module.js')) && existsSync(path.join(MODS, 'occt-import-js/dist/occt-import-js.wasm'));
function fakeRes() {
	const r = { status: 0, headers: {}, body: null };
	r.writeHead = (s, h) => { r.status = s; r.headers = h; }; r.end = (b) => { r.body = b ?? null; };
	return r;
}
const get = async (name, headers = {}) => { const res = fakeRes(); await serve3d({ method: 'GET', headers }, res, name.split('/')); return res; };

test('rewriteThree points the bare specifier at our copy and leaves relative imports', () => {
	const src = "import {\n\tMesh\n} from 'three';\nimport { unzipSync } from '../libs/fflate.module.js';\nimport x from \"three\";";
	const out = rewriteThree(src);
	assert.match(out, /} from '\/vendor\/3d\/three\.module\.js';/);
	assert.match(out, /from '\.\.\/libs\/fflate\.module\.js'/);
	assert.ok(!/from\s*["']three["']/.test(out));
});

test('only listed names are served; traversal and unknown names are 404', async () => {
	for (const bad of ['../package.json', 'addons/../../server.mjs', 'three.cjs', 'addons/loaders/FBXLoader.js', '', 'occt/../three.core.js']) {
		await assert.rejects(get(bad), (e) => e.status === 404, bad);
	}
	assert.ok(Object.values(FILES).every((f) => f === null || !f.includes('..')));
});

test('model extensions are media of kind model', () => {
	for (const e of ['stl', 'step', 'stp', 'obj', 'glb', '3mf', 'iges', 'igs']) assert.equal(MEDIA[e]?.[1], 'model', e);
	assert.equal(rawType('part.STEP').type, 'model/step');
	assert.match(CSP_WASM, /script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'/);
});

test('files are served gzipped with an etag; the worker and WASM get the WASM policy, the addons do not', { skip: !have && 'three/occt-import-js not installed' }, async () => {
	const w = await get('occt/worker.js', { 'accept-encoding': 'gzip' });
	assert.equal(w.status, 200); assert.equal(w.headers['content-encoding'], 'gzip');
	assert.equal(w.headers['content-security-policy'], CSP_WASM);
	assert.match(zlib.gunzipSync(w.body).toString(), /importScripts\('occt-import-js\.js'\)/);
	const a = await get('addons/loaders/STLLoader.js');
	assert.equal(a.status, 200); assert.ok(!a.headers['content-encoding']);
	assert.notEqual(a.headers['content-security-policy'], CSP_WASM);
	assert.match(a.body.toString(), /from '\/vendor\/3d\/three\.module\.js'/);
	const again = await get('addons/loaders/STLLoader.js', { 'if-none-match': a.headers.etag });
	assert.equal(again.status, 304);
	const wasm = await get('occt/occt-import-js.wasm');
	assert.equal(wasm.headers['content-type'], 'application/wasm'); assert.equal(wasm.headers['content-security-policy'], CSP_WASM);
});
