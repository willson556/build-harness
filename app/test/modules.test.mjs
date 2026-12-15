// The page script is an ES module (public/app.js + public/js/*.js): the server must treat the modules like app.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, statSync, readdirSync, utimesSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

const root = path.join(import.meta.dirname, '..');
const server = readFileSync(path.join(root, 'server.mjs'), 'utf8');

test('pageVersion() changes when a file in public/js changes, and not for other pages', () => {
	const fn = server.match(/let versionCache = [^\n]*\nfunction pageVersion\(\) \{[\s\S]*?\n\}\n/);
	assert.ok(fn, 'pageVersion() not found in server.mjs');
	const PUBLIC = mkdtempSync(path.join(os.tmpdir(), 'pv-'));
	for (const f of ['index.html', 'app.js', 'app.css', 'sw.js']) writeFileSync(path.join(PUBLIC, f), f);
	mkdirSync(path.join(PUBLIC, 'js')); mkdirSync(path.join(PUBLIC, 'voice'));
	writeFileSync(path.join(PUBLIC, 'js', 'jobs.js'), 'one'); writeFileSync(path.join(PUBLIC, 'voice', 'voice.js'), 'one');
	const pageVersion = new Function('PUBLIC', 'path', 'existsSync', 'statSync', 'readFileSync', 'readdirSync', 'createHash', `${fn[0]}\nreturn pageVersion;`)(PUBLIC, path, existsSync, statSync, readFileSync, readdirSync, createHash);
	const v0 = pageVersion();
	writeFileSync(path.join(PUBLIC, 'voice', 'voice.js'), 'two'); utimesSync(path.join(PUBLIC, 'voice', 'voice.js'), new Date(), new Date(Date.now() + 5000));
	assert.equal(pageVersion(), v0, 'voice/ is not part of the page version');
	writeFileSync(path.join(PUBLIC, 'js', 'jobs.js'), 'two'); utimesSync(path.join(PUBLIC, 'js', 'jobs.js'), new Date(), new Date(Date.now() + 5000));
	assert.notEqual(pageVersion(), v0, 'a changed module must change the version');
});

test('the lock lets the page modules load, and index.html loads app.js as a module', () => {
	const re = new RegExp(server.match(/const OPEN_WHILE_LOCKED = \/(.*)\/;/)[1]);
	assert.ok(re.test('/js/jobs.js') && re.test('/app.js'));
	assert.ok(!re.test('/js/../lib/x.mjs') && !re.test('/js/'));
	const html = readFileSync(path.join(root, 'public/index.html'), 'utf8');
	assert.match(html, /<script type="module" src="\/app\.js"><\/script>/);
	assert.match(html, /<link rel="modulepreload" href="\/js\/jobs\.js">/);
	assert.ok(html.indexOf('/vendor/marked.js') < html.indexOf('type="module"'), 'vendor scripts stay before app.js');
});
