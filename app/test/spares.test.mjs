// Spare logins (lib/spares.mjs) and the switch to one when a chat's own login hits a usage limit (ChatManager.failover).
// No Claude: a stand-in setup-token under a real pseudo-terminal, and a stand-in process for the switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Spares, SpareLogin, checkApiKey, apiCapUntil, refusalOf, keyRoom, dropLimitWakes } from '../lib/spares.mjs';
import { ChatManager } from '../lib/chat.mjs';

const TOK = (c) => `sk-ant-oat01-${c.repeat(40)}`;
const tmp = () => mkdtempSync(path.join(tmpdir(), 'spares-'));

test('choose: own login while it has room, then the first spare with room, never personal for work', () => {
	const d = tmp(); let now = 1_000_000;
	const s = new Spares({ dataDir: d, now: () => now });
	assert.deepEqual(s.choose('work'), { login: 'work' });
	s.note('work', { status: 'rejected', resetsAt: 2000, rateLimitType: 'five_hour' }); // until 2 000 000 ms
	assert.deepEqual(s.choose('work'), { login: 'work', none: true }); // no spares: stays (and says so)
	s.add('max2', TOK('a')); s.add('max3', TOK('b'));
	assert.deepEqual(s.choose('work'), { login: 'spare:max2', token: TOK('a'), kind: 'oauth' });
	assert.deepEqual(s.choose('personal'), { login: 'personal' }); // personal is not limited: untouched
	assert.equal(s.choose('work', new Set(['work', 'spare:max2'])).login, 'spare:max3');
	s.note('spare:max2', { status: 'rejected', resetsAt: 3000 });
	assert.equal(s.choose('work').login, 'spare:max3');
	s.setOn(false); assert.deepEqual(s.choose('work'), { login: 'work', none: true });
	s.setOn(true);
	now = 2_000_001; // work's window reset
	assert.deepEqual(s.choose('work'), { login: 'work' });
	// a later allowed call clears a limit early; persisted 0600
	s.note('spare:max2', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: 5000 } } });
	const again = new Spares({ dataDir: d, now: () => now });
	assert.equal(again.limitedUntil('spare:max2'), 0);
	assert.equal(again.view().spares.find((x) => x.name === 'max2').seen.windows.five_hour.percent, 40);
	assert.equal(statSync(path.join(d, 'spares.json')).mode & 0o777, 0o600);
	assert.ok(!JSON.stringify(again.view()).includes('sk-ant'), 'the view never carries tokens');
	assert.equal(again.remove('max2'), true); assert.deepEqual(again.names(), ['max3']);
	rmSync(d, { recursive: true, force: true });
});

test('add refuses bad names and things that are not tokens', () => {
	const d = tmp(); const s = new Spares({ dataDir: d });
	assert.throws(() => s.add('X y', TOK('a')), /letters/);
	assert.throws(() => s.add('ok', 'hello'), /token/);
	rmSync(d, { recursive: true, force: true });
});

// a stand-in for `claude setup-token`: it refuses to run without a terminal, like the real one (Ink)
function fakeBin(dir) {
	const bin = path.join(dir, 'claude');
	writeFileSync(bin, `#!/bin/sh
[ -t 0 ] || { echo "Raw mode is not supported" >&2; exit 1; }
[ "$1" = setup-token ] || exit 2
printf '\\033[1mBrowser didn\\047t open? Use the url below to sign in\\033[0m\\n\\n'
echo "https://claude.com/cai/oauth/authorize?code=true&client_id=abc&scope=user%3Ainference&state=xyz"
echo
echo "Paste code here if prompted >"
read code
if [ "$code" = "good#code" ]; then echo "Long-lived authentication token created successfully!"; echo; echo "Your OAuth token (valid for 1 year):"; echo; echo "${TOK('Q')}"; sleep 30
else echo "OAuth error: Invalid code"; exit 1; fi
`);
	chmodSync(bin, 0o755);
	return bin;
}

test('setup-token through a pseudo-terminal: link, code, token', async () => {
	const d = tmp(); const bin = fakeBin(d);
	const l = new SpareLogin({ bin });
	const { url } = await l.start();
	assert.match(url, /^https:\/\/claude\.com\/cai\/oauth\/authorize\?code=true.*state=xyz$/);
	assert.equal(await l.finish('good#code'), TOK('Q'));
	assert.equal(l.url, null, 'the command is gone once the token is in');
	rmSync(d, { recursive: true, force: true });
});

test('a refused code says so and ends the attempt; Spares keeps nothing', async () => {
	const d = tmp(); const bin = fakeBin(d);
	process.env.CLAUDE_LOGIN_BIN = bin;
	try {
		const s = new Spares({ dataDir: d });
		await s.start('max2');
		await assert.rejects(s.finish('max2', 'bad'), (e) => e.restart && /Invalid code/.test(e.message));
		assert.deepEqual(s.names(), []);
		await s.start('max2'); await s.start('max2'); // a second link for the same name: the code goes to the newest one
		await s.finish('max2', 'good#code');
		assert.deepEqual(s.names(), ['max2']);
		assert.equal(JSON.parse(readFileSync(path.join(d, 'spares.json'), 'utf8')).spares[0].token, TOK('Q'));
	} finally { delete process.env.CLAUDE_LOGIN_BIN; rmSync(d, { recursive: true, force: true }); }
});

// ChatManager.failover with a stand-in process: deliver() is replaced by one that "wakes" the way wake() does (choosePayer)
function setup({ spares = ['max2'], bg = 0 } = {}) {
	const dir = tmp();
	const store = { data: { sessions: {}, unpinnedAt: 1 }, session: () => ({}), upsertSession() {}, saveSoon() {} };
	const mgr = new ChatManager({ store, dataDir: dir });
	mgr.usage = async () => ({ rows: [] }); // plan usage unknown (recheck changes nothing) unless a test says otherwise; never a real ask
	mgr.spares.probeFn = async () => null; mgr.spares.alertFn = () => {}; mgr.spares.fetchFn = async () => { throw new Error('no network in tests'); }; // never a real test call, push or API request
	for (const n of spares) mgr.spares.add(n, TOK(n[3] || 'z'));
	const notes = [], sent = [];
	const v = { id: 'aaaaaaaa-1111-4222-8333-444444444444', cwd: dir, account: 'work', queued: [], starting: false, saveQueue() {}, pushStatus() {}, emit(e) { if (e.t === 'note' || e.t === 'error') notes.push(e.text); } };
	const proc = (payer) => ({ payer, working: false, pending: new Map(), bgTasks: Array.from({ length: bg }, (_, i) => ({ id: String(i) })), switching: true, slept: false, after: 0,
		sleep() { this.slept = true; if (v.live === this) v.live = null; return Promise.resolve(); }, afterTurn() { this.after++; } });
	v.live = proc('work'); mgr.views.set(v.id, v);
	mgr.deliver = async (_v, item) => { if (!v.live) { mgr.choosePayer(v); v.live = proc(v.pay?.login || v.account); } sent.push(item); v.live.working = true; };
	return { mgr, v, notes, sent, proc, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a refused turn carries on with a spare: old process ended, a hidden carry-on message to a new one paid by the spare', async () => {
	const t = setup();
	const old = t.v.live;
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
	await t.mgr.failover(t.v, old);
	assert.equal(old.slept, true);
	assert.equal(t.v.live.payer, 'spare:max2');
	assert.equal(t.sent.length, 1); assert.equal(t.sent[0].hidden, true); assert.match(t.sent[0].text, /^<system-reminder>.*Carry on exactly where you left off/);
	assert.ok(t.notes.some((n) => /work login hit its usage limit\. Carrying on with the spare login "max2"/.test(n)), t.notes.join('\n'));
	assert.equal(t.notes.length, 1, 'one note, not a second one from choosing the payer');
	assert.equal(t.v.switching, false);
	t.done();
});

test('the spare runs out too: the next spare; none left: stays and says so', async () => {
	const t = setup({ spares: ['max2', 'max3'] });
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
	await t.mgr.failover(t.v, t.v.live);
	assert.equal(t.v.live.payer, 'spare:max2');
	t.mgr.spares.note('spare:max2', { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
	await t.mgr.failover(t.v, t.v.live);
	assert.equal(t.v.live.payer, 'spare:max3');
	t.mgr.spares.note('spare:max3', { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
	const last = t.v.live;
	await t.mgr.failover(t.v, last);
	assert.equal(t.v.live, last); assert.equal(last.slept, false); assert.equal(last.after, 1, 'the turn ends normally');
	assert.match(t.notes.at(-1), /No other spare has room left/);
	assert.equal(t.v.tried, null);
	t.done();
});

test('no spares: nothing restarts, the note points to Settings', async () => {
	const t = setup({ spares: [] });
	const live = t.v.live;
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
	await t.mgr.failover(t.v, live);
	assert.equal(live.slept, false); assert.equal(t.sent.length, 0);
	assert.match(t.notes.at(-1), /Add a spare login or an API key in Settings/);
	t.done();
});

test('background work keeps the process (and its tasks) alive; the switch waits for a later message', async () => {
	const t = setup({ bg: 1 });
	const live = t.v.live;
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
	await t.mgr.failover(t.v, live);
	assert.equal(live.slept, false); assert.equal(t.sent.length, 0);
	assert.match(t.notes.at(-1), /Background work is still running/);
	live.bgTasks = []; live.working = false;
	assert.equal(t.mgr.payerStale(t.v), true, 'idle again: the next message starts a process on the spare');
	t.done();
});

test('payerStale: back to the own login once it has room again', async () => {
	const t = setup();
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
	await t.mgr.failover(t.v, t.v.live);
	t.v.live.working = false; t.v.tried = null;
	assert.equal(t.mgr.payerStale(t.v), false, 'work still limited: the spare stays');
	t.mgr.spares.note('work', { status: 'allowed' });
	assert.equal(t.mgr.payerStale(t.v), true);
	t.v.live.working = true; assert.equal(t.mgr.payerStale(t.v), false, 'never in the middle of a turn');
	t.v.live.working = false; t.v.live.tasks = new Map([['wf', { background: true, type: 'local_workflow' }]]);
	assert.equal(t.mgr.payerStale(t.v), false, 'a workflow known only from task events keeps it on the spare (deep busy)');
	t.v.live.tasks.clear(); assert.equal(t.mgr.payerStale(t.v), true);
	t.done();
});

test('messages sent while switching wait behind the carry-on turn', async () => {
	const t = setup();
	t.v.switching = true;
	const r = await t.mgr.message(t.v, { text: 'hello' });
	assert.equal(r.queued, true); assert.equal(t.v.queued[0].reason, 'after');
	t.done();
});

const KEY = (c) => `sk-ant-api03-${c.repeat(40)}`;

test('API keys come after every spare login, whatever order they were added in; spend is counted per day', () => {
	const d = tmp(); let now = new Date('2026-11-18T10:00:00').getTime();
	const s = new Spares({ dataDir: d, now: () => now });
	s.add('api', KEY('k'), 'api'); s.add('max2', TOK('a')); s.setPolicy('work', { apiAll: true }); s.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	assert.throws(() => s.add('bad', TOK('a'), 'api'), /API key/);
	assert.throws(() => s.add('bad', `sk-ant-admin01-${'a'.repeat(40)}`, 'api'), /API key/);
	s.add('usr', `sk-ant-usr-${'U'.repeat(60)}_-x`, 'api'); s.remove('usr'); // the newer key kind (2026-11-18)
	s.note('work', { status: 'rejected', resetsAt: now / 1000 + 3600 });
	assert.deepEqual(s.choose('work'), { login: 'spare:max2', token: TOK('a'), kind: 'oauth' });
	assert.deepEqual(s.choose('work', new Set(['work', 'spare:max2'])), { login: 'spare:api', token: KEY('k'), kind: 'api' });
	s.markBad('spare:max2', 3600_000, 'authentication_failed');
	assert.equal(s.choose('work').login, 'spare:api', 'a refused spare is set aside');
	s.markBad('work', 1, 'x'); assert.equal(s.d.limits.work.type !== 'x', true, 'markBad never touches a profile login');
	s.spend('spare:api', 0.5); s.spend('spare:api', 0.25); s.spend('spare:max2', 9); // a login spare costs nothing extra
	assert.deepEqual(s.view().spares.find((x) => x.name === 'api').spent, { total: 0.75, today: 0.75 });
	now += 86400_000; s.spend('spare:api', 1);
	assert.deepEqual(s.view().spares.find((x) => x.name === 'api').spent, { total: 1.75, today: 1 });
	assert.equal(s.view().spares[0].name, 'max2'); assert.equal(s.view().spares[1].kind, 'api');
	assert.ok(!JSON.stringify(s.view()).includes('sk-ant'), 'no keys in the view');
	rmSync(d, { recursive: true, force: true });
});

test('apiInfo (API usage mode): spend of every key today and in all, and the profiles a key pays for now', () => {
	const d = tmp(); let now = new Date('2026-12-01T10:00:00').getTime();
	const s = new Spares({ dataDir: d, now: () => now });
	assert.equal(s.apiInfo(['personal', 'work']), null, 'no key: no API mode');
	s.add('api', KEY('k'), 'api'); s.add('key2', KEY('b'), 'api'); s.setPolicy('work', { apiAll: true }); s.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	assert.deepEqual(s.apiInfo(['personal', 'work']), { mode: [], today: 0, total: 0 });
	s.spend('spare:api', 2); now += 86400_000; s.spend('spare:api', 0.5); s.spend('spare:key2', 0.25);
	s.note('personal', { status: 'rejected', resetsAt: now / 1000 + 3600 });
	assert.deepEqual(s.apiInfo(['personal', 'work']), { mode: ['personal'], today: 0.75, total: 2.75 });
	s.add('max2', TOK('a')); // a spare login with room pays before any key: not API mode
	assert.deepEqual(s.apiInfo(['personal', 'work']).mode, []);
	s.markBad('spare:max2', 3600_000, 'rate_limit');
	assert.deepEqual(s.apiInfo(['personal', 'work']).mode, ['personal']);
	s.setOn(false); assert.deepEqual(s.apiInfo(['personal']).mode, [], 'failover off: nothing pays');
	const meta = {}, store = { session: (id) => meta[id], upsertSession: (id, m) => { meta[id] = { ...meta[id], ...m }; } };
	s.spend('spare:api', 0.5, store, 'c1'); s.spend('spare:api', 0.25, store, 'c1'); s.spend('spare:max2', 3, store, 'c2'); s.spend('spare:api', 0, store, 'c3');
	assert.deepEqual(meta, { c1: { apiSpent: 0.75 } }, "a chat's share: API keys only, nothing for a login spare or a free turn");
	rmSync(d, { recursive: true, force: true });
});

test('checkApiKey: 401 refuses, 200 accepts, no network does not hold it against the key', async () => {
	assert.deepEqual(await checkApiKey('k', async () => ({ status: 401, ok: false })), { ok: false, why: 'Anthropic refused that key.' });
	assert.deepEqual(await checkApiKey('k', async () => ({ status: 200, ok: true })), { ok: true, checked: true });
	assert.deepEqual(await checkApiKey('k', async () => { throw new Error('offline'); }), { ok: true, checked: false });
});

test('a spare that was refused: the note says so and the API key takes over, billed per token', async () => {
	const t = setup({ spares: ['max2'] });
	t.mgr.spares.add('api', KEY('k'), 'api'); t.mgr.spares.setPolicy('work', { apiAll: true }); t.mgr.spares.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
	await t.mgr.failover(t.v, t.v.live);
	assert.equal(t.v.live.payer, 'spare:max2');
	t.mgr.spares.markBad('spare:max2', 6 * 3600_000, 'authentication_failed');
	await t.mgr.failover(t.v, t.v.live);
	assert.equal(t.v.live.payer, 'spare:api'); assert.equal(t.v.pay.kind, 'api');
	assert.match(t.notes.at(-1), /spare login "max2" was refused .*Carrying on with the API key "api" .*billed per token/);
	t.done();
});

test('apiCapUntil: an API key past its spend cap (a plain 400) is told apart by its text', () => {
	const now = Date.parse('2026-12-01T20:00:00Z');
	assert.equal(apiCapUntil('API Error: 400 You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.', now), Date.parse('2027-01-01T00:00:00Z'));
	assert.equal(apiCapUntil('You have reached your specified API usage limits.', now), now + 3600_000, 'no date: an hour');
	assert.equal(apiCapUntil('API Error: 400 messages: text content blocks must be non-empty', now), 0);
	assert.deepEqual(refusalOf({ error: 'unknown', message: { content: [{ type: 'text', text: 'API Error: 400 You have reached your specified API usage limits. You will regain access on 2026-12-01 at 21:00 UTC.' }] } }, now), { why: 'spend_cap', ms: 3600_000 });
	assert.deepEqual(refusalOf({ error: 'authentication_failed' }, now), { why: 'authentication_failed', ms: 6 * 3600_000 });
	assert.equal(refusalOf({ error: 'rate_limit', message: { content: [] } }, now), null);
});

test('Spares.recheck: an own limit reset early is noticed from plan usage, and the chat goes back to its own login', async () => {
	const t = setup({ spares: [] });
	t.mgr.spares.add('api', KEY('k'), 'api'); t.mgr.spares.setPolicy('work', { apiAll: true }); t.mgr.spares.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: Date.now() / 1000 + 86_400, rateLimitType: 'seven_day' });
	await t.mgr.failover(t.v, t.v.live);
	assert.equal(t.v.live.payer, 'spare:api');
	t.v.live.working = false; t.v.tried = null;
	t.mgr.spares.d.limits.work.at -= 6 * 60_000; // refused over 5 minutes ago (a fresher refusal is not rechecked)
	let asked = 0;
	t.mgr.usage = async () => { asked++; return { rows: [{ label: 'Current session', percent: 3 }, { label: 'Current week (all models)', percent: 100 }] }; };
	assert.equal(await t.mgr.spares.recheck('work', () => t.mgr.usage('work')), false, 'the week is still full');
	assert.equal(t.mgr.payerStale(t.v), false);
	t.mgr.usage = async () => { asked++; return { rows: [{ label: 'Current session', percent: 0 }, { label: 'Current week (all models)', percent: 0 }] }; };
	assert.equal(await t.mgr.spares.recheck('work', () => t.mgr.usage('work')), false, 'asked at most every 5 minutes');
	assert.equal(asked, 1);
	t.mgr.spares.checkedAt.work = 0;
	assert.equal(await t.mgr.spares.recheck('work', () => t.mgr.usage('work')), true);
	assert.equal(t.mgr.spares.limitedUntil('work'), 0);
	assert.equal(t.mgr.payerStale(t.v), true, 'the idle process on the key is replaced at the next message');
	assert.equal(await t.mgr.spares.recheck('work', () => t.mgr.usage('work')), false, 'not limited: no ask at all'); assert.equal(asked, 2);
	t.done();
});

test('the API key hits its spend cap: failover checks the own login first and goes back to it', async () => {
	const t = setup({ spares: [] });
	t.mgr.spares.add('api', KEY('k'), 'api'); t.mgr.spares.setPolicy('work', { apiAll: true }); t.mgr.spares.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: Date.now() / 1000 + 86_400, rateLimitType: 'seven_day' });
	await t.mgr.failover(t.v, t.v.live);
	assert.equal(t.v.live.payer, 'spare:api');
	t.v.tried = null; // a later turn
	t.mgr.spares.checkedAt = {}; t.mgr.spares.d.limits.work.at -= 6 * 60_000;
	t.mgr.usage = async () => ({ rows: [{ label: 'Current week (all models)', percent: 0 }] });
	t.mgr.spares.markBad('spare:api', apiCapUntil('You have reached your specified API usage limits. You will regain access on 2099-01-01 at 00:00 UTC.') - Date.now(), 'billing_error');
	await t.mgr.failover(t.v, t.v.live);
	assert.equal(t.v.live.payer, 'work');
	assert.ok(t.mgr.spares.limitedUntil('spare:api') > Date.now() + 86_400_000, 'the key stays set aside until the date it named');
	t.done();
});

// a Spares with stand-in usage, probe and pushes
function guarded({ rows = [], probe = null } = {}) {
	const d = tmp(); let now = Date.parse('2026-12-01T20:00:00Z');
	const pushes = [];
	const api = { status: 0, text: '', asked: 0 }; // what the stand-in count_tokens answers (status 0: no network)
	const fetch = async () => { api.asked++; if (!api.status) throw new Error('offline'); return { ok: api.status === 200, status: api.status, text: async () => api.text }; };
	const s = new Spares({ dataDir: d, now: () => now, usage: async () => ({ rows: typeof rows === 'function' ? rows() : rows }), probe: probe || (async () => null), alert: (argv) => pushes.push(argv.at(-1)), fetch });
	return { s, pushes, api, tick: (ms) => (now += ms), done: () => rmSync(d, { recursive: true, force: true }) };
}

test('sweep: a limited own login is rechecked with no chat sending; spares are not', async () => {
	let full = 100;
	const g = guarded({ rows: () => [{ label: 'Current week (all models)', percent: full }] });
	g.s.add('api', KEY('k'), 'api'); g.s.setPolicy('work', { apiAll: true }); g.s.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	g.s.note('personal', { status: 'rejected', resetsAt: Date.parse('2026-12-02T21:00:00Z') / 1000, rateLimitType: 'seven_day' });
	g.s.markBad('spare:api', 86_400_000, 'spend_cap');
	await g.s.sweep(); assert.ok(g.s.limitedUntil('personal'), 'still full');
	full = 0; await g.s.sweep(); assert.ok(g.s.limitedUntil('personal'), 'not again within 5 minutes');
	g.tick(10 * 60_000); await g.s.sweep();
	assert.equal(g.s.limitedUntil('personal'), 0);
	assert.ok(g.s.limitedUntil('spare:api'), 'a spare stays set aside');
	g.done();
});

test('recheck: plan usage unreadable -> a test call on the login decides; both failing -> one push', async () => {
	let answer = { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0, resetsAt: 1 } } };
	const g = guarded({ rows: [], probe: async () => answer });
	g.s.note('personal', { status: 'rejected', resetsAt: Date.parse('2026-12-02T21:00:00Z') / 1000, rateLimitType: 'seven_day' });
	assert.equal(await g.s.recheck('personal'), false, 'refused under 5 minutes ago: not rechecked yet');
	g.tick(6 * 60_000);
	assert.equal(await g.s.recheck('personal'), true);
	assert.equal(g.s.limitedUntil('personal'), 0);
	g.s.note('personal', { status: 'rejected', resetsAt: Date.parse('2026-12-02T21:00:00Z') / 1000, rateLimitType: 'seven_day' });
	answer = null; g.tick(10 * 60_000);
	assert.equal(await g.s.recheck('personal'), false);
	g.tick(10 * 60_000); await g.s.recheck('personal');
	assert.equal(g.pushes.length, 1, 'one push, not one per recheck'); assert.match(g.pushes[0], /cannot check whether the personal login/);
	g.done();
});

test('pushes: moved onto an API key (once), a key at its spend limit, and nothing left', () => {
	const g = guarded();
	g.s.add('api', KEY('k'), 'api'); g.s.setPolicy('work', { apiAll: true }); g.s.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	g.s.note('personal', { status: 'rejected', resetsAt: Date.parse('2026-12-02T21:00:00Z') / 1000, rateLimitType: 'seven_day' });
	assert.equal(g.s.choose('personal').login, 'spare:api'); g.s.choose('personal');
	assert.equal(g.pushes.length, 1); assert.match(g.pushes[0], /personal login is out \(weekly limit until [^)]+\), so its chats now run on the API key "api", billed per token/);
	g.s.markBad('spare:api', 30 * 86_400_000, 'spend_cap');
	assert.match(g.pushes.at(-1), /API key "api" is at its account's spend limit/);
	assert.equal(g.s.choose('personal').none, true);
	assert.match(g.pushes.at(-1), /no spare login or API key has room/);
	g.s.markBad('spare:api', 300_000, 'rate_limit'); assert.equal(g.pushes.length, 3, 'a short 429 is not pushed');
	assert.deepEqual(new Spares({ dataDir: tmp(), alert: () => assert.fail('no push') }).choose('work'), { login: 'work' });
	g.done();
});

const CAP = '{"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."}}';

test('recheck: a refusal under 5 minutes old is kept even when plan usage shows room (2026-12-04: a stale answer cleared work)', async () => {
	const g = guarded({ rows: [{ label: 'Current session', percent: 40 }] });
	g.s.note('work', { status: 'rejected', resetsAt: Date.parse('2026-12-01T23:00:00Z') / 1000, rateLimitType: 'five_hour' });
	g.tick(30_000);
	assert.equal(await g.s.recheck('work'), false); assert.ok(g.s.limitedUntil('work'));
	g.tick(5 * 60_000);
	assert.equal(await g.s.recheck('work'), true); assert.equal(g.s.limitedUntil('work'), 0);
	g.done();
});

test('recheckKeys: a key at its spend cap comes back once count_tokens answers 200; asked at most every 10 minutes; other refusals untouched', async () => {
	const g = guarded();
	g.s.add('api', KEY('k'), 'api'); g.s.add('api2', KEY('m'), 'api'); g.s.setPolicy('work', { apiAll: true }); g.s.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	g.s.markBad('spare:api', 20 * 86_400_000, 'spend_cap');
	g.s.markBad('spare:api2', 3600_000, 'billing_error');
	g.api.status = 400; g.api.text = CAP;
	assert.equal(await g.s.recheckKeys(), false); assert.ok(g.s.limitedUntil('spare:api')); assert.equal(g.api.asked, 1, 'only the capped key is asked');
	g.api.status = 200;
	assert.equal(await g.s.recheckKeys(), false, 'not again within 10 minutes'); assert.equal(g.api.asked, 1);
	g.tick(10 * 60_000);
	assert.equal(await g.s.recheckKeys(), true);
	assert.equal(g.s.limitedUntil('spare:api'), 0); assert.ok(g.s.limitedUntil('spare:api2'), 'billing_error lapses by itself');
	g.s.note('personal', { status: 'rejected', resetsAt: Date.parse('2026-12-02T21:00:00Z') / 1000, rateLimitType: 'seven_day' });
	assert.equal(g.s.choose('personal').login, 'spare:api');
	// the sweep does it too; no network decides nothing
	g.s.markBad('spare:api', 20 * 86_400_000, 'spend_cap'); g.tick(10 * 60_000); g.api.status = 0;
	await g.s.sweep(); assert.ok(g.s.limitedUntil('spare:api'));
	g.tick(10 * 60_000); g.api.status = 200; await g.s.sweep(); assert.equal(g.s.limitedUntil('spare:api'), 0);
	g.done();
});

test('keyRoom: 200 = room, the spend-cap 400 = none, anything else = cannot tell', async () => {
	const f = (status, text = '') => async () => ({ ok: status === 200, status, text: async () => text });
	assert.equal(await keyRoom(KEY('k'), f(200)), true);
	assert.equal(await keyRoom(KEY('k'), f(400, CAP)), false);
	assert.equal(await keyRoom(KEY('k'), f(401, '{}')), null);
	assert.equal(await keyRoom(KEY('k'), async () => { throw new Error('offline'); }), null);
});

test('resetOf: the limit record, else the latest reset of a full window last seen, else 0', () => {
	const g = guarded(); const now = Date.parse('2026-12-01T20:00:00Z');
	assert.equal(g.s.resetOf('work'), 0);
	g.s.seen('work', { unifiedWindows: { five_hour: { utilization: 1, resetsAt: now / 1000 + 3600 }, seven_day: { utilization: 0.4, resetsAt: now / 1000 + 86_400 } } });
	assert.equal(g.s.resetOf('work'), now + 3600_000);
	g.s.note('work', { status: 'rejected', resetsAt: now / 1000 + 7200, rateLimitType: 'five_hour' });
	assert.equal(g.s.resetOf('work'), now + 7200_000);
	g.done();
});

test('nothing left to fail over to: a wake hook (by limit) a minute after the own login resets; a newer one replaces it', async () => {
	const t = setup({ spares: [] });
	t.mgr.spares.add('api', KEY('k'), 'api'); t.mgr.spares.setPolicy('work', { apiAll: true }); t.mgr.spares.setPolicy('personal', { apiAll: true }); // these tests predate Allow API fallback (default off since 2026-12-10)
	const made = [], cancelled = [];
	t.mgr.wakes = { waiting: () => made.filter((w) => !cancelled.includes(w.id)), cancel: (_c, id) => cancelled.push(id), create: async (chat, input, { by }) => { const w = { id: `w${made.length}`, chat, by, ...input }; made.push(w); return { id: w.id }; } };
	const reset = Date.now() + 3600_000;
	t.mgr.spares.note('work', { status: 'rejected', resetsAt: reset / 1000, rateLimitType: 'five_hour' });
	t.mgr.spares.markBad('spare:api', 20 * 86_400_000, 'spend_cap');
	const live = t.v.live;
	await t.mgr.failover(t.v, live);
	assert.equal(live.after, 1); assert.equal(made.length, 1);
	assert.equal(made[0].chat, t.v.id); assert.equal(made[0].by, 'limit'); assert.equal(made[0].at, reset + 60_000);
	assert.match(made[0].message, /work login's usage limit has reset.*Carry on exactly where you left off/);
	assert.match(t.notes.at(-1), /No other spare has room left\. build wakes this chat when the work login's limit resets/);
	t.v.live = t.proc('work'); await t.mgr.failover(t.v, t.v.live);
	assert.equal(made.length, 2); assert.deepEqual(cancelled, ['w0'], 'one limit wake per chat');
	dropLimitWakes(t.mgr.wakes, t.v.id); assert.deepEqual(cancelled, ['w0', 'w1'], 'a turn that ended normally drops it');
	t.done();
});
