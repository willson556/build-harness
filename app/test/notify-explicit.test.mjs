// Explicit notifications and the decision log (2026-12-14: Ben asked the Concierge for a test push; it used Claude Code's own
// PushNotification tool, which said "this terminal is active" and sent nothing). Fake clock and senders: nothing reaches a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Notifier, HOLD } from '../lib/notify.mjs';
import { Push } from '../lib/push.mjs';
import { WAKE_TOOLS, BUILD_DISALLOWED } from '../lib/waketools.mjs';

function rig({ reach = 1, results = null, app = false } = {}) {
	let t = 1_000_000_000_000;
	const pushes = [], ntfys = [], feeds = [];
	const n = new Notifier({ store: { session: () => ({ notify: 'all' }) }, state: () => ({ state: 'requires_action', asks: 1 }), title: () => ({ project: 'proj', title: 'My chat' }),
		webpush: async (msg, opts) => { pushes.push({ msg, opts }); return opts?.detail ? { sent: reach, results: results || (reach ? [{ id: 'a', kind: 'app', device: 'iPhone app', env: 'production', ok: true }] : []) } : reach; },
		ntfy: (args) => ntfys.push(args), feed: { send: (e) => feeds.push(e) }, link: (sid) => `https://b.test/#/s/${sid}`, appInUse: () => app, now: () => t });
	const log = []; const orig = console.log; console.log = (s) => log.push(String(s));
	return { n, pushes, ntfys, feeds, log, restore: () => { console.log = orig; }, tick: (ms) => { t += ms; }, later: async (ms) => { t += ms; clearTimeout(n.timer); return n.flush(); } };
}

test('explicit: goes out at once even while a page is in use, to every device, and says what each did', async () => {
	const r = rig();
	try {
		r.n.presence('mac', { visible: true, chat: 'abc', active: true, device: 'Mac' });
		const out = await r.n.explicit('abc', { body: 'Test from the Concierge', why: 'asked' });
		assert.equal(r.pushes.length, 1, 'no hold, no toast instead');
		assert.equal(r.feeds.length, 0);
		assert.deepEqual([r.pushes[0].msg.title, r.pushes[0].msg.body, r.pushes[0].msg.url, r.pushes[0].opts.detail], ['proj: My chat', 'Test from the Concierge', '/#/s/abc', true]);
		assert.equal(out.sent, 1); assert.equal(out.results[0].device, 'iPhone app'); assert.equal(out.ntfy, false);
		const e = r.n.log.at(-1);
		assert.deepEqual([e.kind, e.why, e.devices], ['explicit', 'sent (asked)', ['iPhone app']]);
		assert.match(r.log.join('\n'), /\[notify\] abc explicit: sent \(asked\) → iPhone app/);
	} finally { r.restore(); }
});

test('explicit: nothing reached falls back to ntfy and says so; the Settings test has no chat', async () => {
	const r = rig({ reach: 0 });
	try {
		const out = await r.n.explicit(null, { title: 'Build', body: 'Test', why: 'test' });
		assert.deepEqual([out.sent, out.ntfy], [0, true]);
		assert.equal(r.ntfys.length, 1); assert.equal(r.ntfys[0][1], 'Build');
		assert.equal(r.pushes[0].msg.url, '/');
		assert.equal(r.n.log.at(-1).why, 'nothing reached (test)');
	} finally { r.restore(); }
});

test('the decision log names the pages that counted as in use, with their device and idle time; routine drops stay out of the journal', async () => {
	const r = rig();
	try {
		r.n.presence('mac', { visible: true, chat: 'other', active: true, device: 'Mac' });
		r.tick(30_000);
		r.n.event('abc', 'ask', { text: 'Pick?', sub: 'card' });
		await r.later(HOLD.ask);
		const e = r.n.log.at(-1);
		assert.equal(e.why, 'toast');
		assert.deepEqual(e.pages, [{ device: 'Mac', chat: 'other', idleS: 40, inUse: true }]);
		assert.match(r.log.join('\n'), /abc ask: toast \(in use: Mac on other, 40s\)/);
		const before = r.log.length;
		r.n.event('zzz', 'done', { durationMs: 5 }); // short: routine
		assert.equal(r.log.length, before, 'not in the journal');
		assert.equal(r.n.log.at(-1).why, 'short', 'but in the decision log');
		assert.deepEqual(r.n.pagesNow(), [{ device: 'Mac', chat: 'other', idleS: 40, inUse: true }]);
	} finally { r.restore(); }
});

test('push.send with detail: every device with its outcome (reached, refused, removed, skipped as the iPhone copy)', async () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'push-'));
	const err = console.error, lg = console.log; console.error = () => {}; console.log = () => {};
	try {
		const p = new Push({ file: path.join(d, 'push.json'), subject: 'https://x', send: async (sub) => { if (sub.endpoint.includes('gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 }); },
			apns: { send: async (dev) => dev.env === 'development' ? { ok: false, status: 400, reason: 'BadDeviceToken', gone: true } : { ok: true, status: 200 } } });
		p.subscribe({ endpoint: 'https://w/mac', keys: { p256dh: 'p', auth: 'a' } }, 'Mac');
		p.subscribe({ endpoint: 'https://w/gone', keys: { p256dh: 'p', auth: 'a' } }, 'Mac');
		p.subscribe({ endpoint: 'https://w/iphone', keys: { p256dh: 'p', auth: 'a' } }, 'iPhone');
		p.subscribeApp('ab'.repeat(32), 'production'); p.subscribeApp('cd'.repeat(32), 'development');
		const r = await p.send({ title: 't', body: 'b' }, { detail: true });
		assert.equal(r.sent, 2);
		const by = (k, dev, f) => r.results.find((x) => x.kind === k && x.device === dev && f(x));
		assert.ok(by('app', 'iPhone app', (x) => x.env === 'production' && x.ok));
		assert.ok(by('app', 'iPhone app', (x) => x.env === 'development' && !x.ok && x.removed && x.reason === 'BadDeviceToken'));
		assert.ok(by('web', 'Mac', (x) => x.ok));
		assert.ok(by('web', 'Mac', (x) => !x.ok && x.removed && x.status === 410));
		assert.ok(by('web', 'iPhone', (x) => x.skipped === 'the iPhone app was reached'));
		assert.equal(typeof await p.send({ title: 't' }), 'number', 'without detail: the count, as before');
	} finally { console.error = err; console.log = lg; rmSync(d, { recursive: true }); }
});

test('chats get build\'s notify tool (allowed without asking) and not Claude Code\'s PushNotification', () => {
	assert.ok(WAKE_TOOLS.includes('mcp__build__notify'));
	assert.deepEqual(BUILD_DISALLOWED, ['PushNotification']);
});

test('explicit is limited to 5 a minute per chat (a looping chat cannot flood the phone) and has its own tag', async () => {
	const r = rig();
	try {
		for (let i = 0; i < 5; i++) assert.equal((await r.n.explicit('abc', { body: 'x' + i })).sent, 1);
		const sixth = await r.n.explicit('abc', { body: 'again' });
		assert.deepEqual([sixth.sent, sixth.limited], [0, true]);
		assert.equal(r.pushes.length, 5);
		assert.equal((await r.n.explicit('other', { body: 'y' })).sent, 1, 'another chat has its own allowance');
		r.tick(60_000);
		assert.equal((await r.n.explicit('abc', { body: 'later' })).sent, 1, 'a minute later it may again');
		assert.equal(r.pushes[0].msg.tag, 'abc:said', 'never replaces the chat\'s own "needs you"');
		assert.equal(r.n.log.find((e) => e.why === 'limited (explicit)')?.sid, 'abc');
	} finally { r.restore(); }
});
