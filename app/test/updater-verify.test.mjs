// The updater sidecar's /prepare against a local release site and a fake `docker`: signatures of the index and the checksum, the checksum itself,
// and the refusal of compose files that ask for too much. (Its own file: updater.mjs reads its folder and keys from the environment at import.)
// The real Docker run is test/e2e-updater.mjs. node --test app/test/updater-verify.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const W = mkdtempSync(path.join(os.tmpdir(), 'updver-'));
const INSTALL = path.join(W, 'install'), KEYS = path.join(W, 'keys'), BIN = path.join(W, 'bin'), CFG = path.join(W, 'config.json');
mkdirSync(INSTALL); mkdirSync(KEYS); mkdirSync(BIN);
const KEY = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), OTHER = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
writeFileSync(path.join(KEYS, 'k.pem'), KEY.publicKey.export({ type: 'spki', format: 'pem' }));
// a docker that knows just what the updater asks in prepare(): who it is, and `compose config --format json` (answered from CFG; FAIL in it = an error)
writeFileSync(path.join(BIN, 'docker'), `#!/bin/sh
case "$1" in
  inspect) echo '{"Id":"i","Image":"sha256:1","Config":{"Image":"ghcr.io/acme/thing-app:2026.12.20-1","Labels":{"com.docker.compose.project":"build"}},"Mounts":[{"Destination":"${INSTALL}","Source":"${INSTALL}"}]}' ;;
  compose) case "$*" in *"config --format json"*) if grep -q FAIL "${CFG}"; then echo "invalid compose file" >&2; exit 1; fi; echo "warning on stderr" >&2; cat "${CFG}" ;; *) exit 0 ;; esac ;;
  *) exit 0 ;;
esac
`); chmodSync(path.join(BIN, 'docker'), 0o755);
const okConfig = () => ({ services: { build: { image: 'ghcr.io/acme/thing-app@sha256:' + 'a'.repeat(64), volumes: [{ type: 'bind', source: `${INSTALL}/data`, target: '/data' }] }, voice: { image: 'ghcr.io/acme/thing-voice@sha256:' + 'b'.repeat(64) },
	updater: { image: 'ghcr.io/acme/thing-app@sha256:' + 'a'.repeat(64), volumes: [{ type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker.sock' }] }, caddy: { image: 'caddy:2@sha256:' + 'c'.repeat(64) } } });
const setConfig = (c) => writeFileSync(CFG, typeof c === 'string' ? c : JSON.stringify(c));

const V = '2026.12.20-2';
function bundle(version = V) {
	const b = path.join(W, 'b', `build-${version}`); rmSync(path.join(W, 'b'), { recursive: true, force: true }); mkdirSync(b, { recursive: true });
	writeFileSync(path.join(b, 'compose.yaml'), 'name: x\n'); writeFileSync(path.join(b, 'VERSION'), `${version}\n`);
	execFileSync('tar', ['-C', path.join(W, 'b'), '-czf', path.join(W, 'b.tgz'), `build-${version}`]); return readFileSync(path.join(W, 'b.tgz'));
}
let files = {};
const sign = (data, k = KEY) => crypto.sign('sha256', Buffer.from(data), k.privateKey);
function release(over = {}) {
	const tgz = bundle(), idx = JSON.stringify({ channels: { edge: V, stable: null }, releases: [{ version: V }] }, null, 2), sha = `${crypto.createHash('sha256').update(tgz).digest('hex')}  build-${V}.tar.gz\n`;
	const n = `/releases/download/v${V}/build-${V}.tar.gz`;
	files = { '/main/releases.json': idx, '/main/releases.json.sig': sign(idx), [n]: tgz, [`${n}.sha256`]: sha, [`${n}.sha256.sig`]: sign(sha), ...over };
	for (const k of Object.keys(files)) if (files[k] === null) delete files[k];
	return { n, tgz, sha, idx };
}
const site = http.createServer((q, a) => { const f = files[q.url]; if (f === undefined) { a.statusCode = 404; a.end('no'); } else a.end(f); });
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${site.address().port}`;
writeFileSync(path.join(INSTALL, '.env'), `UPDATE_CHANNEL=edge\nBUILD_TAG=latest\nCOMPOSE_FILE=compose.yaml\nBUILD_RELEASE_BASE=${BASE}/releases\nBUILD_RELEASE_RAW=${BASE}/main\n`);
Object.assign(process.env, { UPDATER_TOKEN: 'tok', BUILD_INSTALL_MOUNT: INSTALL, RELEASE_KEYS_DIR: KEYS, UPDATE_PULL: '0', HOSTNAME: 'me', PATH: `${BIN}:${process.env.PATH}` });
const { server } = await import('../updater/updater.mjs');
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const U = `http://127.0.0.1:${server.address().port}`;
const call = (m, p, b) => fetch(U + p, { method: m, headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
async function prepare() {
	const r = await call('POST', '/prepare', { version: V }); assert.equal(r.status, 202, await r.clone().text());
	for (let i = 0; i < 200; i++) { const j = (await (await call('GET', '/status')).json()).job; if (j && j.state !== 'running') return j; await new Promise((x) => setTimeout(x, 25)); }
	throw new Error('prepare did not finish');
}
const staged = () => existsSync(path.join(INSTALL, '.updates/stage', V, '.prepared.json'));
test.after(() => { server.close(); site.close(); rmSync(W, { recursive: true, force: true }); });

test('a release signed by a trusted key, with a safe compose, is prepared', async () => {
	release(); setConfig(okConfig()); const j = await prepare(); assert.equal(j.state, 'done', j.error); assert.ok(staged());
});
test('an unsigned or wrongly signed release list is refused before anything is downloaded', async () => {
	const idx = release().idx;
	for (const [why, over, re] of [['no .sig', { '/main/releases.json.sig': null }, /release list has no signature/], ['signed over other data', { '/main/releases.json.sig': sign(`${idx}\n`) }, /release list is not from a trusted release key/],
		['another key', { '/main/releases.json.sig': sign(idx, OTHER) }, /not from a trusted release key/], ['garbage', { '/main/releases.json.sig': Buffer.from('garbage') }, /not from a trusted release key/]]) {
		release(over); setConfig(okConfig()); rmSync(path.join(INSTALL, '.updates'), { recursive: true, force: true });
		const j = await prepare(); assert.equal(j.state, 'failed', why); assert.match(j.error, re, why); assert.ok(!staged(), why);
	}
});
test('a tampered index is refused even with its old signature', async () => {
	const g = release(); release({ '/main/releases.json': g.idx.replace(V, '2026.12.20-9'), '/main/releases.json.sig': sign(g.idx) });
	rmSync(path.join(INSTALL, '.updates'), { recursive: true, force: true });
	const j = await prepare(); assert.equal(j.state, 'failed'); assert.match(j.error, /not from a trusted release key/);
});
test('an unsigned or wrongly signed checksum is refused; a bundle that does not match its (signed) checksum is refused', async () => {
	const g = release(), p = `${g.n}.sha256.sig`;
	for (const [why, over, re] of [['no .sig', { [p]: null }, /checksum has no signature/], ['another key', { [p]: sign(g.sha, OTHER) }, /checksum is not from a trusted release key/], ['signed over another checksum', { [p]: sign('0'.repeat(64)) }, /not from a trusted release key/]]) {
		release(over); setConfig(okConfig()); rmSync(path.join(INSTALL, '.updates'), { recursive: true, force: true });
		const j = await prepare(); assert.equal(j.state, 'failed', why); assert.match(j.error, re, why); assert.ok(!staged(), why);
	}
	// an attacker who swaps the bundle and the checksum but cannot sign
	const evil = Buffer.concat([g.tgz, Buffer.from('x')]), evilSha = `${crypto.createHash('sha256').update(evil).digest('hex')}  x\n`;
	release({ [g.n]: evil, [`${g.n}.sha256`]: evilSha }); rmSync(path.join(INSTALL, '.updates'), { recursive: true, force: true });
	let j = await prepare(); assert.equal(j.state, 'failed'); assert.match(j.error, /not from a trusted release key/);
	// the genuine checksum and signature with a swapped bundle
	release({ [g.n]: evil }); rmSync(path.join(INSTALL, '.updates'), { recursive: true, force: true });
	j = await prepare(); assert.equal(j.state, 'failed'); assert.match(j.error, /does not match its checksum/);
});
test('no trusted keys in the image: nothing is installed', async () => {
	release(); setConfig(okConfig()); rmSync(path.join(KEYS, 'k.pem')); rmSync(path.join(INSTALL, '.updates'), { recursive: true, force: true });
	const j = await prepare(); assert.equal(j.state, 'failed'); assert.match(j.error, /no release keys/);
	writeFileSync(path.join(KEYS, 'k.pem'), KEY.publicKey.export({ type: 'spki', format: 'pem' }));
});
test('compose files that ask for more than the shipped ones are refused with the reason, and nothing is staged for apply', async () => {
	for (const [why, f, re] of [
		['privileged', (c) => { c.services.build.privileged = true; }, /refused.*privileged/],
		['cap_add', (c) => { c.services.voice.cap_add = ['SYS_ADMIN']; }, /cap_add/],
		['host network', (c) => { c.services.build.network_mode = 'host'; }, /network_mode: host/],
		['host pid', (c) => { c.services.build.pid = 'host'; }, /pid: host/],
		['a bind of the root', (c) => { c.services.build.volumes.push({ type: 'bind', source: '/', target: '/host' }); }, /outside the install folder/],
		['a bind outside', (c) => { c.services.build.volumes.push({ type: 'bind', source: '/home/u/.ssh', target: '/k' }); }, /outside the install folder/],
		['the socket in the app', (c) => { c.services.build.volumes.push({ type: 'bind', source: '/var/run/docker.sock', target: '/s' }); }, /Docker socket/],
		['another image', (c) => { c.services.voice.image = 'alpine:3'; }, /not one of ours/],
		['a new service', (c) => { c.services.miner = { image: 'evil/miner:1' }; }, /service miner/]]) {
		release(); const c = okConfig(); f(c); setConfig(c); rmSync(path.join(INSTALL, '.updates'), { recursive: true, force: true });
		const j = await prepare(); assert.equal(j.state, 'failed', why); assert.match(j.error, re, why); assert.ok(!staged(), why);
	}
});
test('compose files that do not load, or print no JSON, are refused (fail closed)', async () => {
	release(); setConfig('FAIL'); rmSync(path.join(INSTALL, '.updates'), { recursive: true, force: true });
	let j = await prepare(); assert.equal(j.state, 'failed'); assert.match(j.error, /do not load, so they were not checked: invalid compose file/);
	setConfig('not json'); j = await prepare(); assert.equal(j.state, 'failed'); assert.match(j.error, /did not print JSON/);
	assert.ok(!staged());
});
