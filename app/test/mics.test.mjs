// lib/mics.mjs: which microphones feed a chat's conversation or meeting, on any device
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Mics, deviceLabel } from '../lib/mics.mjs';

test('deviceLabel names the device from its User-Agent', () => {
	const rows = [
		['Build%20Voice/1 CFNetwork/1568.100.1 Darwin/24.0.0', 'iPhone app'], // the app's own audio engine (URLSession)
		['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 BuildApp/1', 'iPhone app'], // its web view
		['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
		['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1', 'Chrome on iPhone'],
		['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Chrome on Mac'],
		['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 'Safari on Mac'],
		['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Edge on Windows'],
		['Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0', 'Firefox on Linux'],
		['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36', 'Chrome on Android'],
		['', 'Another device'],
		['curl/8.0', 'Another device'],
	];
	for (const [ua, want] of rows) assert.equal(deviceLabel(ua), want, ua);
});

const S = '11111111-2222-3333-4444-555555555555';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const APP = 'Build%20Voice/1 CFNetwork/1568 Darwin/24.0.0';

test('conversation streams are held until they close, and say their mute', () => {
	const seen = []; const m = new Mics({ onChange: (id) => seen.push(id) });
	const offApp = m.hold(S, { ua: APP }); // the app passes no client id: one is made up
	const offWeb = m.hold(S, { client: 'web1', ua: MAC });
	let l = m.list(S);
	assert.deepEqual(l.map((x) => [x.kind, x.device, x.muted]), [['convo', 'iPhone app', false], ['convo', 'Chrome on Mac', false]]);
	assert.equal(l[1].client, 'web1');
	assert.equal(seen.length, 2);
	assert.equal(m.report(S, { kind: 'convo', client: 'web1', muted: true }), true);
	assert.equal(m.list(S)[1].muted, true);
	assert.equal(m.report(S, { kind: 'convo', client: 'nobody', muted: true }), false); // not a stream it holds: nothing made
	assert.equal(m.list(S).length, 2);
	// the app's web page reports the app's mute
	m.report(S, { kind: 'convo', app: true, muted: true });
	assert.equal(m.list(S)[0].muted, true);
	offWeb(); assert.deepEqual(m.list(S).map((x) => x.device), ['iPhone app']);
	offApp(); assert.deepEqual(m.list(S), []);
	assert.equal(m.m.size, 0); // nothing left behind
});

test('a reconnect that opens the new stream before the old one closes keeps the entry', () => {
	const m = new Mics();
	const a = m.hold(S, { client: 'web1', ua: MAC });
	const b = m.hold(S, { client: 'web1', ua: MAC });
	assert.equal(m.list(S).length, 1);
	a(); assert.equal(m.list(S).length, 1);
	b(); assert.equal(m.list(S).length, 0);
});

test('meeting panels report their sources and expire without a refresh', () => {
	let t = 1000; const seen = []; const m = new Mics({ ttl: 40_000, now: () => t, onChange: (id) => seen.push(id) });
	m.report(S, { kind: 'meeting', client: 'p1', ua: APP.replace('Build%20Voice/1 ', ''), mic: true });
	m.report(S, { kind: 'meeting', client: 'p2', ua: MAC, mic: true, call: true });
	assert.deepEqual(m.list(S).map((x) => [x.device, x.mic, x.call]), [['iPhone app', true, false], ['Chrome on Mac', true, true]]);
	const n = seen.length;
	t += 15_000; m.report(S, { kind: 'meeting', client: 'p2', ua: MAC, mic: true, call: true }); // a refresh: no change to tell
	assert.equal(seen.length, n);
	t += 30_000; // p1 last reported 45 s ago
	assert.deepEqual(m.list(S).map((x) => x.client), ['p2']);
	m.report(S, { kind: 'meeting', client: 'p2', mic: false, call: false }); // both off: gone
	assert.deepEqual(m.list(S), []);
	assert.equal(m.report(S, { kind: 'meeting', client: 'bad id!', mic: true }), false);
	assert.equal(m.report(S, { kind: 'other', client: 'p3', mic: true }), false);
	clearTimeout(m.timer);
});

test('the sweep tells of a meeting report that stopped arriving', async () => {
	const seen = []; const m = new Mics({ ttl: 30, onChange: (id) => seen.push(id) });
	m.report(S, { kind: 'meeting', client: 'p1', ua: MAC, mic: true });
	assert.equal(seen.length, 1);
	await new Promise((r) => setTimeout(r, 120));
	assert.equal(seen.length, 2);
	assert.deepEqual(m.list(S), []);
});
