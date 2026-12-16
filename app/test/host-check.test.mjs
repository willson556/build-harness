// The Host header check (lib/host-check.mjs; remote access design step 0, docs/features/remote-access.md): a DNS-rebinding name gets a
// 403 on every listener but the control socket; IP literals, localhost and the configured names pass, whatever the port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHostCheck, hostName, originHost, localOnlyRefused, isLoopbackHost, hostGuard } from '../lib/host-check.mjs';
import { trustedProxyWarnings, defaultGateway } from '../lib/remote-access.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { directAllowWarning, normOrigin } from '../lib/config.mjs';

test('hostName: bare, lower-case, no port, brackets or trailing dot; junk is null', () => {
	assert.equal(hostName('Build.Example.COM:3009'), 'build.example.com');
	assert.equal(hostName('build.example.com.'), 'build.example.com');
	assert.equal(hostName('[::1]:3009'), '::1');
	assert.equal(hostName('[fd00::1]'), 'fd00::1');
	assert.equal(hostName('127.0.0.1:3009'), '127.0.0.1');
	for (const bad of ['', 'a b', 'evil.com/x', 'user@evil.com', '[::1', '[zz::1]', 'evil..com', '.evil.com', 'a:b:c', 'x:99999999']) assert.equal(hostName(bad), null, bad);
	assert.equal(originHost('https://build.example.com:8443'), 'build.example.com');
	assert.equal(originHost('not a url'), null);
});

test('rebinding names are refused; IP literals, localhost and the configured names pass', () => {
	const ok = makeHostCheck({ names: ['https://build.example.com', 'http://127.0.0.1:3009', 'http://localhost:3009', 'http://192.168.1.20:3011', 'pc.lan', ' Other.Lan '] });
	for (const h of [undefined, '', '127.0.0.1', '127.0.0.1:3009', '192.168.50.4:3009', '192.168.1.20:3011', '[::1]:3009', '[fd00::5]', 'localhost', 'localhost:3011', 'LOCALHOST:1',
		'build.example.com', 'build.example.com:443', 'BUILD.example.com.', 'pc.lan:3011', 'other.lan']) assert.equal(ok(h), true, `allowed: ${h}`);
	for (const h of ['evil.example', 'evil.example:3009', 'build.example.com.evil.example', 'example.com', 'sub.build.example.com', 'localhost.evil.example', '127.0.0.1.nip.io',
		'2130706433', '0x7f.1', 'evil.example/x', 'a b']) assert.equal(ok(h), false, `refused: ${h}`);
	assert.ok(ok.names.includes('localhost') && ok.names.includes('build.example.com') && ok.names.includes('192.168.1.20') && ok.names.includes('other.lan'));
});

test("the live unit's names: build.example.com through the proxy, its LAN address and loopback directly", () => {
	// deploy/build.service: PUBLIC_ORIGIN = ORIGINS = https://<name>; deploy.sh asks http://<HOST>:3009/healthz; tests use 127.0.0.1
	const ok = makeHostCheck({ names: ['https://build.example.com', 'https://build.example.com'] });
	assert.equal(ok('build.example.com'), true);
	assert.equal(ok('192.168.50.4:3009'), true);
	assert.equal(ok('127.0.0.1:3009'), true);
	assert.equal(ok('attacker.example'), false);
});

test('in Docker the local port refuses a LAN-address Host (a hand-widened bind), not loopback or names', () => {
	for (const h of ['192.168.1.20:3009', '172.16.0.5', '[fd00::1]:3009']) assert.equal(localOnlyRefused(h), true, h);
	for (const h of [undefined, '', '127.0.0.1:3009', '127.9.9.9', 'localhost:3009', '[::1]:3009', 'build.example.com']) assert.equal(localOnlyRefused(h), false, String(h));
	assert.equal(isLoopbackHost('127.0.0.1'), true); assert.equal(isLoopbackHost('172.16.0.1'), false);
});

test('config: DIRECT_ALLOW beyond the gateway in Docker is warned about (and only in Docker); REMOTE_URLS entries are normalized origins', () => {
	assert.equal(directAllowWarning(['172.29.88.1'], true), '');
	assert.match(directAllowWarning(['172.29.88.1', '192.168.1.0/24'], true), /DIRECT_ALLOW lists 172\.29\.88\.1, 192\.168\.1\.0\/24/);
	assert.match(directAllowWarning(['192.168.1.0/24'], true), /pair phones on the remote port/);
	assert.equal(directAllowWarning(['172.29.88.1', '192.168.1.0/24'], false), '');
	assert.equal(normOrigin(' HTTP://192.168.1.20:3011/pair/ '), 'http://192.168.1.20:3011');
	assert.equal(normOrigin('https://PC.lan:443'), 'https://pc.lan');
	for (const bad of ['ftp://x', 'http://u:p@x', 'not a url', '']) assert.equal(normOrigin(bad), '', bad);
});

test('hostGuard: an unknown Host is a 403 (Connection: close) or a refused WebSocket before the handler runs; known names reach it', () => {
	const check = makeHostCheck({ names: ['https://share.example.com'] }), logs = [], calls = [];
	const h = hostGuard(check, (req) => calls.push(req.headers.host), { log: (m) => logs.push(m) });
	const res = () => ({ head: null, body: '', writeHead(st, hd) { this.head = [st, hd]; }, end(b) { this.body = b; } });
	const bad = res(); h({ headers: { host: 'evil.example' }, method: 'GET', url: '/s/SECRETTOKEN' }, bad);
	assert.equal(bad.head[0], 403); assert.equal(bad.head[1].connection, 'close'); assert.match(bad.body, /Unknown host name/);
	assert.doesNotMatch(logs.join(), /SECRETTOKEN/, 'the path (a share token) is not logged');
	for (const host of ['share.example.com', '127.0.0.1:3010', undefined]) h({ headers: { host }, method: 'GET', url: '/' }, res());
	assert.deepEqual(calls, ['share.example.com', '127.0.0.1:3010', undefined]);
	const refused = []; const up = hostGuard(check, () => calls.push('ws'), { refuse: (sock, st) => refused.push(st), log: () => {} });
	up({ headers: { host: 'evil.example' } }, {}, null); up({ headers: { host: 'share.example.com' } }, {}, null);
	assert.deepEqual(refused, [403]); assert.equal(calls.at(-1), 'ws');
});

test('boot warning: REMOTE_TRUSTED_PROXY on DIRECT_ALLOW, or the Docker gateway, is said; the TLS proxy alone is not', async () => {
	const D = mkdtempSync(path.join(os.tmpdir(), 'build-route-')), route = path.join(D, 'route');
	try {
		// /proc/net/route: the default route's gateway in little-endian hex (0111A8C0 = 192.168.17.1)
		writeFileSync(route, 'Iface\tDestination\tGateway \tFlags\nlo\t0000007F\t00000000\t0001\neth0\t00000000\t0111A8C0\t0003\neth0\t0011A8C0\t00000000\t0001\n');
		assert.equal(await defaultGateway(route), '192.168.17.1');
		assert.equal(await defaultGateway(path.join(D, 'none')), '');
		assert.deepEqual(await trustedProxyWarnings({ trusted: [], direct: ['192.168.17.1'], inDocker: true, routeFile: route }), []);
		assert.deepEqual(await trustedProxyWarnings({ trusted: ['192.168.17.5'], direct: ['192.168.17.1'], inDocker: true, routeFile: route }), [], 'the proxy container: fine');
		const gw = await trustedProxyWarnings({ trusted: ['192.168.17.1'], direct: [], inDocker: true, routeFile: route });
		assert.equal(gw.length, 1); assert.match(gw[0], /REMOTE_TRUSTED_PROXY lists 192\.168\.17\.1, which is the container's gateway/);
		const both = await trustedProxyWarnings({ trusted: ['192.168.17.1'], direct: ['192.168.17.1'], inDocker: true, routeFile: route });
		assert.equal(both.length, 1, 'said once'); assert.match(both[0], /on DIRECT_ALLOW too/);
		assert.match((await trustedProxyWarnings({ trusted: ['10.20.0.7'], direct: ['10.20.0.0/16'], inDocker: false, routeFile: route }))[0], /on DIRECT_ALLOW too/, 'a range counts, outside Docker too');
		assert.deepEqual(await trustedProxyWarnings({ trusted: ['192.168.17.1'], direct: [], inDocker: false, routeFile: route }), [], 'the gateway rule is for Docker only');
	} finally { rmSync(D, { recursive: true, force: true }); }
});
