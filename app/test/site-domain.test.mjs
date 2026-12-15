// SITE_DOMAIN (lib/config.mjs): the site's own domain, from PUBLIC_ORIGIN. The meeting watcher's web lookups treat hosts under it as
// private (lib/meeting-insights.mjs webGuard), which replaced a hard-coded domain so the code ships without a private name (2026-12-10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CONFIG = fileURLToPath(new URL('../lib/config.mjs', import.meta.url));
const siteDomain = (origin) => execFileSync(process.execPath, ['--input-type=module', '-e', `const c = await import(${JSON.stringify(CONFIG)}); process.stdout.write(JSON.stringify(c.SITE_DOMAIN));`],
	{ env: { ...process.env, PUBLIC_ORIGIN: origin, PORT: '3009' }, encoding: 'utf8' });

test('SITE_DOMAIN: the parent of a 3+ label host, a 2-label host itself, nothing for localhost or an IP', () => {
	assert.equal(JSON.parse(siteDomain('https://build.example.com')), 'example.com');
	assert.equal(JSON.parse(siteDomain('https://build.example.co.uk')), 'example.co.uk');
	assert.equal(JSON.parse(siteDomain('https://example.com')), 'example.com');
	assert.equal(JSON.parse(siteDomain('https://example.co.uk')), 'example.co.uk'); // a two-level public suffix is never the site's domain
	assert.equal(JSON.parse(siteDomain('https://build.mysite.dev')), 'mysite.dev');
	assert.equal(JSON.parse(siteDomain('http://localhost:3009')), '');
	assert.equal(JSON.parse(siteDomain('http://192.168.1.5:3009')), '');
	assert.equal(JSON.parse(siteDomain('http://[::1]:3009')), '');
});
