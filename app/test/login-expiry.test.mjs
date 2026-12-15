// Claude sign-in expiry monitor (lib/login-expiry.mjs): the warning decision (pure, table-driven), the push words, the state file and the
// whole check with stand-in status and push functions. No real claude, no real push. node --test app/test/login-expiry.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { decide, pushText, earliestOf, LoginExpiry, DAY } from '../lib/login-expiry.mjs';
import { ClaudeLogin, loginExpiry } from '../lib/login.mjs';

const T0 = Date.UTC(2026, 11, 11, 12); // 2026-12-11 noon UTC
const EXP = T0 + 16 * DAY; // earliest = EXP - 3 days = T0 + 13 days
const L = (cur, prev, now) => decide({ now, prev, cur: { known: true, loggedIn: true, ...cur } });
const st = (expiresAt, pushed = [], loggedIn = true) => ({ expiresAt, loggedIn, pushed });

test('decide: table', () => {
	const rows = [
		// name, now, prev, cur, expected send, expected pushed after
		['far away: nothing', T0, undefined, { expiresAt: EXP }, null, []],
		['8 days to earliest: nothing', EXP - 3 * DAY - 8 * DAY, st(EXP), { expiresAt: EXP }, null, []],
		['crossing 7', EXP - 3 * DAY - 7 * DAY + 1000, st(EXP), { expiresAt: EXP }, 'd7', ['d7']],
		['crossing 3 after 7', EXP - 3 * DAY - 3 * DAY + 1000, st(EXP, ['d7']), { expiresAt: EXP }, 'd3', ['d7', 'd3']],
		['crossing 1 after 3', EXP - 3 * DAY - 1 * DAY + 1000, st(EXP, ['d7', 'd3']), { expiresAt: EXP }, 'd1', ['d7', 'd3', 'd1']],
		['first seen at 2 days: only the 3-day one', EXP - 3 * DAY - 2 * DAY, undefined, { expiresAt: EXP }, 'd3', ['d7', 'd3']],
		['first seen at 12 hours: only the 1-day one', EXP - 3 * DAY - 0.5 * DAY, undefined, { expiresAt: EXP }, 'd1', ['d7', 'd3', 'd1']],
		['already pushed: nothing', EXP - 3 * DAY - 2 * DAY, st(EXP, ['d7', 'd3']), { expiresAt: EXP }, null, ['d7', 'd3']],
		['between earliest and expiresAt, all pushed: nothing', EXP - DAY, st(EXP, ['d7', 'd3', 'd1']), { expiresAt: EXP }, null, ['d7', 'd3', 'd1']],
		['past expiresAt: expired', EXP + 1000, st(EXP, ['d7', 'd3', 'd1']), { expiresAt: EXP }, 'expired', ['d7', 'd3', 'd1', 'expired']],
		['expired once', EXP + DAY, st(EXP, ['expired']), { expiresAt: EXP }, null, ['expired']],
		['renewed: marks reset, no push', EXP - 3 * DAY - 2 * DAY, st(EXP, ['d7', 'd3']), { expiresAt: EXP + 30 * DAY }, null, []],
		['renewed after expiry: no push', EXP + 1000, st(EXP, ['expired']), { expiresAt: EXP + 30 * DAY }, null, []],
		['after a renewal the next threshold still fires', EXP + 30 * DAY - 3 * DAY - 7 * DAY + 1000, st(EXP + 30 * DAY, []), { expiresAt: EXP + 30 * DAY }, 'd7', ['d7']],
		['transient null while signed in keeps the date and the marks', T0, st(EXP, ['d7']), { expiresAt: null }, null, ['d7']],
		['transient null at a threshold: the next one still fires from the kept date', EXP - 3 * DAY - 2 * DAY, st(EXP, ['d7']), { expiresAt: null }, 'd3', ['d7', 'd3']],
		['expiresAt 1 s earlier: an already pushed mark is not sent again', EXP - 3 * DAY - 2 * DAY, st(EXP, ['d7', 'd3']), { expiresAt: EXP - 1000 }, null, ['d7', 'd3']],
		['expiresAt 1 s later is not a renewal: the next threshold still fires', EXP - 3 * DAY - 2 * DAY, st(EXP, ['d7']), { expiresAt: EXP + 1000 }, 'd3', ['d7', 'd3']],
		['moved later by under a day is not a renewal', EXP - 3 * DAY - 2 * DAY, st(EXP, ['d7', 'd3']), { expiresAt: EXP + 0.9 * DAY }, null, ['d7', 'd3']],
		['moved later by over a day is a renewal', EXP - 3 * DAY - 2 * DAY, st(EXP, ['d7', 'd3']), { expiresAt: EXP + 1.1 * DAY }, null, ['d7']],
		['expiresAt null with no earlier date (token login): nothing', T0, undefined, { expiresAt: null }, null, []],
		['signed out, expiresAt changed: expired is not sent again', T0, st(EXP, ['expired'], false), { loggedIn: false, expiresAt: EXP + 5 * DAY }, null, ['expired']],
		['never signed in (no state, no date): no expired push', T0, undefined, { loggedIn: false, expiresAt: null }, null, []],
		['never signed in, seen again: still nothing', T0 + DAY, st(null, [], false), { loggedIn: false, expiresAt: null }, null, []],
		['signed in once with no date, then signed out: expired', T0, st(null, [], true), { loggedIn: false, expiresAt: null }, 'expired', ['expired']],
		['null stays null', T0, st(null), { expiresAt: null }, null, []],
		['not logged in: expired once', T0, st(EXP), { loggedIn: false, expiresAt: null }, 'expired', ['expired']],
		['not logged in, already told', T0 + DAY, st(EXP, ['expired'], false), { loggedIn: false, expiresAt: null }, null, ['expired']],
		['signed back in (same expiresAt value) after being out: quiet', T0, st(EXP, ['expired'], false), { expiresAt: EXP }, null, []],
		['first signed in after never being signed in: quiet', T0, st(null, [], false), { expiresAt: EXP }, null, []],
		['status unreadable: nothing, state kept', T0, st(EXP, ['d7']), { known: false }, null, ['d7']],
	];
	for (const [name, now, prev, cur, send, pushed] of rows) {
		const r = decide({ now, prev, cur: { known: true, loggedIn: true, ...cur } });
		assert.equal(r.send, send, `${name}: send`);
		assert.deepEqual(r.next?.pushed, pushed, `${name}: pushed`);
	}
});

test('decide: thresholds count down to the earliest end (expiresAt - 3 days)', () => {
	assert.equal(earliestOf(EXP), EXP - 3 * DAY);
	assert.equal(L({ expiresAt: EXP }, st(EXP), EXP - 3 * DAY - 7 * DAY - 1000).send, null); // 7 days + 1 s to the earliest end
	assert.equal(L({ expiresAt: EXP }, st(EXP), EXP - 3 * DAY - 7 * DAY).send, 'd7');
	assert.equal(L({ expiresAt: EXP }, st(EXP, ['d7', 'd3', 'd1']), EXP - 1000).send, null); // not "expired" before expiresAt itself
});

test('pushText', () => {
	const w = pushText({ profile: 'personal', mark: 'd3', expiresAt: EXP });
	assert.equal(w.title, 'Claude sign-in: personal');
	assert.match(w.body, /^Ends between Dec 2\d and Dec \d+\. Tap to renew\.$/);
	assert.deepEqual(pushText({ profile: 'work', mark: 'expired', expiresAt: EXP }), { title: 'Claude sign-in: work', body: 'Has expired. Tap to sign in again.' });
	assert.equal(pushText({ profile: 'work', mark: 'expired', expiresAt: null }).body, 'Has expired. Tap to sign in again.');
});

test('loginExpiry parses claude auth status', () => {
	assert.equal(loginExpiry('2027-01-09T09:59:38.366Z'), Date.parse('2027-01-09T09:59:38.366Z'));
	for (const v of [null, undefined, '', 'soon', 0]) assert.equal(loginExpiry(v), null);
});

test('ClaudeLogin.status carries expiresAt (stand-in claude)', async () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'login-exp-bin-'));
	const bin = (name, json) => { const f = path.join(dir, name); writeFileSync(f, `#!/bin/sh\ncat <<'EOF'\n${json}\nEOF\n`, { mode: 0o755 }); return f; };
	try {
		const a = await new ClaudeLogin({ bin: bin('a', '{"loggedIn":true,"email":"a@b.c","subscriptionType":"max","loginExpiresAt":"2027-01-09T09:59:38.366Z"}') }).status();
		assert.deepEqual({ ...a, pending: null }, { known: true, loggedIn: true, email: 'a@b.c', plan: 'max', expiresAt: Date.parse('2027-01-09T09:59:38.366Z'), pending: null });
		const b = await new ClaudeLogin({ bin: bin('b', '{"loggedIn":true,"email":"a@b.c","loginExpiresAt":null}') }).status();
		assert.equal(b.expiresAt, null); assert.equal(b.loggedIn, true);
		const c = await new ClaudeLogin({ bin: bin('c', '{"loggedIn":false}') }).status();
		assert.equal(c.expiresAt, null); assert.equal(c.loggedIn, false); assert.equal(c.known, true);
		const d = await new ClaudeLogin({ bin: bin('d', 'not json') }).status();
		assert.equal(d.known, false); assert.equal(d.expiresAt, null);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

// the whole monitor with a fake clock, fake status and a recording push
function rig(initial = {}) {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'login-exp-')); const file = path.join(dir, 'login-expiry.json');
	const r = { dir, file, now: T0, status: { ...initial }, pushes: [], mode: null, logs: [] };
	r.make = () => new LoginExpiry({ file, accounts: () => Object.keys(r.status), statusOf: async (n) => r.status[n], send: async (a) => { if (r.mode === 'throw') throw new Error('down'); if (r.mode === 'zero') return 0; if (r.mode === 'hang') return new Promise(() => {}); r.pushes.push(a); return 1; }, sendMs: 30, origin: 'https://build.example', now: () => r.now, log: (m) => r.logs.push(m) });
	r.m = r.make(); r.done = () => rmSync(dir, { recursive: true, force: true });
	return r;
}
const ok = (expiresAt, extra = {}) => ({ known: true, loggedIn: true, expiresAt, ...extra });

test('monitor: pushes once per threshold, the link opens that profile, state survives a restart', async () => {
	const r = rig({ personal: ok(EXP), work: ok(null) });
	try {
		await r.m.check(); assert.equal(r.pushes.length, 0);
		r.now = EXP - 3 * DAY - 7 * DAY + 1000; await r.m.check(); await r.m.check();
		assert.equal(r.pushes.length, 1);
		assert.deepEqual(r.pushes[0].slice(0, 4), ['-t', 'Claude sign-in: personal', '--click', 'https://build.example/#/signin/personal']);
		assert.match(r.pushes[0][4], /^Ends between .* and .*\. Tap to renew\.$/);
		const saved = JSON.parse(readFileSync(r.file, 'utf8')); assert.deepEqual(saved.profiles.personal.pushed, ['d7']); assert.equal(saved.profiles.personal.expiresAt, EXP);
		assert.equal(r.m.isExpired('personal'), false);
		const m2 = r.make(); await m2.check(); assert.equal(r.pushes.length, 1, 'a restart does not repeat the push'); // state read back from the file
		r.now = EXP - 3 * DAY - 2 * DAY; await m2.check(); assert.equal(r.pushes.length, 2); // d3
		r.now = EXP + 1; await m2.check(); assert.equal(r.pushes.length, 3); assert.equal(r.pushes[2][4], 'Has expired. Tap to sign in again.'); assert.equal(m2.isExpired('personal'), true);
		r.status.personal = ok(EXP + 30 * DAY); await m2.check(); assert.equal(r.pushes.length, 3, 'renewal is not announced'); assert.equal(m2.isExpired('personal'), false);
		assert.equal(r.pushes.some((p) => /work/.test(p[1])), false);
		assert.equal(readdirSync(r.dir).some((f) => f.endsWith('.tmp')), false, 'no temp file left behind');
	} finally { r.done(); }
});

test('monitor: signed out, unreadable status, undelivered push retried, corrupt file', async () => {
	const r = rig({ personal: ok(EXP) });
	try {
		await r.m.check(); assert.equal(r.pushes.length, 0);
		r.status.personal = { known: true, loggedIn: false, expiresAt: null };
		await r.m.check(); await r.m.check(); assert.equal(r.pushes.length, 1, 'signed out after being signed in: expired, once'); assert.equal(r.m.isExpired('personal'), true);
		r.status.personal = { known: false }; await r.m.check(); assert.equal(r.pushes.length, 1); assert.equal(r.m.info('personal').loggedIn, false); // unreadable: state kept
		r.status.work = ok(T0 + 5 * DAY); r.now = T0;
		for (const mode of ['throw', 'zero', 'hang']) { // a push that did not get delivered puts only the marks back (the date and signed-in state stay fresh) and is tried again
			r.mode = mode; const before = r.pushes.length; await r.m.check('work');
			assert.equal(r.pushes.length, before, mode); assert.deepEqual(r.m.state.work.pushed, [], `${mode}: marks put back`); assert.equal(r.m.info('work').expiresAt, T0 + 5 * DAY, `${mode}: what status said is kept`);
		}
		r.mode = null; await r.m.check('work'); assert.equal(r.pushes.length, 2, 'delivered at last'); assert.deepEqual(r.m.state.work.pushed, ['d7', 'd3']);
		writeFileSync(r.file, '{not json'); const m3 = r.make(); await m3.load(); assert.deepEqual(m3.view().profiles.map((p) => p.known), [false, false]);
		assert.equal(readdirSync(r.dir).some((f) => /\.corrupt-/.test(f)), true, 'set aside, not overwritten');
	} finally { r.done(); }
});

test('monitor: a first-time never-signed-in profile is not told it expired', async () => {
	const r = rig({ fresh: { known: true, loggedIn: false, expiresAt: null } });
	try { await r.m.check(); await r.m.check(); assert.equal(r.pushes.length, 0); } finally { r.done(); }
});

test('monitor: early warnings that quiet hours defer come back as not delivered and go out later', async () => {
	const r = rig({ personal: ok(T0 + 5 * DAY) }); let quiet = true;
	r.m.send = async (a, { mark }) => (mark !== 'expired' && quiet ? 0 : (r.pushes.push(a), 1)); // the server's wrapper: only expired passes quiet hours
	try {
		await r.m.check(); assert.equal(r.pushes.length, 0); assert.deepEqual(r.m.state.personal.pushed, []); assert.equal(r.m.info('personal').expiresAt, T0 + 5 * DAY);
		quiet = false; await r.m.check(); assert.equal(r.pushes.length, 1);
		r.now = T0 + 5 * DAY + 1; quiet = true; await r.m.check(); assert.equal(r.pushes.length, 2, 'expired goes through quiet hours'); assert.match(r.pushes[1][4], /expired/);
	} finally { r.done(); }
});

test('monitor: checks for one scope are shared, and a fresh one waits for a running one', async () => {
	const r = rig({ personal: ok(EXP) }); const gates = []; let calls = 0;
	r.m.statusOf = () => { calls++; return new Promise((go) => gates.push(() => go(ok(EXP)))); };
	const tick = () => new Promise((x) => setTimeout(x, 20));
	try {
		const a = r.m.check('personal'), b = r.m.check('personal'); assert.strictEqual(a, b, 'queued: the same promise');
		await tick(); assert.equal(gates.length, 1, 'it is running now');
		assert.strictEqual(r.m.check('personal'), a, 'running: shared');
		const d = r.m.check('personal', { fresh: true }); assert.notStrictEqual(a, d, 'fresh after a sign-in does not trust a running check');
		assert.strictEqual(r.m.check('personal', { fresh: true }), d, 'but joins a queued fresh one');
		gates.shift()(); await a; await tick(); assert.equal(gates.length, 1); gates.shift()(); await d;
		assert.equal(calls, 2); assert.equal(r.m.pending.size, 0, 'finished checks are forgotten');
	} finally { r.done(); }
});

test('monitor: info shape and start/stop timers', async () => {
	const r = rig({ personal: ok(EXP) });
	try {
		await r.m.check();
		const i = r.m.info('personal'); assert.equal(i.expiresAt, EXP); assert.equal(i.earliest, EXP - 3 * DAY); assert.equal(i.expired, false); assert.equal(i.known, true);
		assert.equal(r.m.info('nosuch').known, false);
		r.m.start({ firstMs: 3_600_000, everyMs: 3_600_000 }); assert.equal(r.m.timers.length, 2); r.m.stop(); assert.equal(r.m.timers.length, 0);
		assert.equal(existsSync(r.file), true);
	} finally { r.done(); }
});

test('loginExpiryConfig: empty or garbage numbers fall back to the defaults', async () => {
	const { loginExpiryConfig } = await import('../lib/config.mjs');
	assert.deepEqual(loginExpiryConfig({ LOGIN_EXPIRY: '1', LOGIN_EXPIRY_FIRST_MS: '', LOGIN_EXPIRY_EVERY_MS: 'abc' }), { on: true, firstMs: 60_000, everyMs: 6 * 3600_000 });
	assert.deepEqual(loginExpiryConfig({ LOGIN_EXPIRY: '1', LOGIN_EXPIRY_FIRST_MS: '0', LOGIN_EXPIRY_EVERY_MS: '5000' }), { on: true, firstMs: 0, everyMs: 5000 });
	assert.equal(loginExpiryConfig({ LOGIN_EXPIRY: '0' }).on, false);
});
