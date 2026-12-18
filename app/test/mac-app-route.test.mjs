// The Mac app's update feed: GET /app/mac/<name> serves DATA_DIR/mac-app (routes/app.mjs; docs/features/macos-app.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appRoutes } from '../routes/app.mjs';
import { Routes } from '../lib/http.mjs';

function fakeRes() {
	const r = { status: 0, headers: {}, body: null, req: { headers: {} } };
	r.writeHead = (s, h) => { r.status = s; r.headers = h || {}; return r; };
	r.end = (b) => { r.body = b ?? null; };
	return r;
}
async function get(routes, p) {
	const seg = p.split('/').filter(Boolean).map(decodeURIComponent);
	const hit = routes.find('GET', seg);
	if (!hit) return { status: 'none' };
	const res = fakeRes();
	try { await routes.run(hit, { req: res.req, res, who: {}, url: new URL(p, 'http://x'), p, M: 'GET', seg }); } catch (e) { return { status: e.status || 500 }; }
	return res;
}

test('/app/mac/: the appcast and the archives from the folder, plain names only, attachments for the archives', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-app-'));
	try {
		fs.writeFileSync(path.join(dir, 'appcast.xml'), '<rss/>');
		fs.writeFileSync(path.join(dir, 'Build-2026.12.17-1.zip'), 'PK');
		fs.writeFileSync(path.join(dir, 'secret.key'), 'no');
		const routes = new Routes(appRoutes({ macDir: dir }));
		const x = await get(routes, '/app/mac/appcast.xml');
		assert.equal(x.status, 200); assert.equal(String(x.body), '<rss/>'); assert.match(x.headers['content-type'], /^application\/xml/);
		const z = await get(routes, '/app/mac/Build-2026.12.17-1.zip');
		assert.equal(z.status, 200); assert.match(z.headers['content-disposition'], /^attachment/);
		assert.equal((await get(routes, '/app/mac/secret.key')).status, 404, 'only the feed’s own kinds of file');
		assert.equal((await get(routes, '/app/mac/missing.xml')).status, 404);
		assert.equal((await get(routes, '/app/mac/..%2Fappcast.xml')).status, 404, 'no way out of the folder');
		assert.equal((await get(routes, '/app/mac/.hidden.xml')).status, 404);
		fs.symlinkSync('/etc/hostname', path.join(dir, 'link.txt'));
		assert.equal((await get(routes, '/app/mac/link.txt')).status, 404, 'a symlink is not served');
		assert.equal((await get(new Routes(appRoutes({})), '/app/mac/appcast.xml')).status, 404, 'no folder configured: nothing');
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
