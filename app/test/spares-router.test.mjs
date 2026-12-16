// Spares' phone alerts go through the notification router: held until server.mjs attaches it, then sent as a push (never a toast) that opens Settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Spares } from '../lib/spares.mjs';
import { Notifier } from '../lib/notify.mjs';
import { pushSubject } from '../lib/config.mjs';

const mk = () => { const d = mkdtempSync(path.join(tmpdir(), 'spares-router-')); const s = new Spares({ dataDir: d }); s.probeFn = async () => null; s.fetchFn = async () => { throw new Error('no network in tests'); }; return { s, d }; };

test('an alert raised before the router is attached is kept and sent on attach, with a Settings link; later ones go straight through', () => {
	const { s, d } = mk();
	try {
		s.alert('k1', 'The work login is out.');
		const got = []; s.attach((args) => got.push(args));
		assert.equal(got.length, 1); assert.equal(got[0][1], 'build: Claude logins'); assert.match(got[0][got[0].indexOf('--click') + 1], /\/#\/settings$/); assert.equal(got[0].at(-1), 'The work login is out.');
		s.alert('k2', 'again'); assert.equal(got.length, 2);
	} finally { rmSync(d, { recursive: true, force: true }); }
});

test('wired to the router like server.mjs does: a push to the subscribed device even while a page is in use, tagged by its own path', async () => {
	const { s, d } = mk(); const pushes = [], feeds = [];
	try {
		const n = new Notifier({ store: { session: () => ({}) }, state: () => null, title: () => ({}), webpush: async (m) => { pushes.push(m); return 1; }, feed: { send: (e) => feeds.push(e) } });
		n.presence('mac', { visible: true, chat: null, active: true });
		s.attach((args) => n.external(args, { kind: 'ask', why: 'spares', sw: 'SPARES_NOTIFY', toast: false }));
		s.alert('k', 'The work login is out.');
		await new Promise((r) => setImmediate(r));
		assert.equal(pushes.length, 1); assert.equal(feeds.length, 0);
		assert.deepEqual([pushes[0].title, pushes[0].url, pushes[0].tag], ['build: Claude logins', '/#/settings', '/#/settings']);
	} finally { rmSync(d, { recursive: true, force: true }); }
});

test('the VAPID subject: PUSH_SUBJECT as set, else an https PUBLIC_ORIGIN, else a mailto placeholder (never http://localhost)', () => {
	assert.equal(pushSubject({ PUSH_SUBJECT: 'https://build.example.org' }, 'http://localhost:3009'), 'https://build.example.org');
	assert.equal(pushSubject({}, 'https://build.example.org'), 'https://build.example.org');
	assert.match(pushSubject({}, 'http://localhost:3009'), /^mailto:/);
	assert.match(pushSubject({}, 'https://localhost'), /^mailto:/);
	assert.match(pushSubject({}, 'http://10.1.2.3:3009'), /^mailto:/);
});
