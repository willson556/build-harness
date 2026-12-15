// Chat engine reliability (architecture review, 2026-11-25): what sweep() may let go, writes to ended event streams, one shared
// session scan, the cost delta, the title scan from the end, afterTurn's order, and that a swapped account never leaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager, View, Live, evictable, userTitle, inAccount } from '../lib/chat.mjs';
import { baseEnv, BOOT_CONFIG_DIR } from '../lib/bootenv.mjs';

const mkView = (o = {}) => Object.assign(new View({ store: { session: () => ({}) } }, 's1', '/tmp'), { lastTouched: 0, ...o });

test('evictable: a voice tap, a start, a wake, a move or a process still exiting keeps the view', () => {
	assert.equal(evictable(mkView()), true);
	assert.equal(evictable(mkView({ live: {} })), false);
	const t = mkView(); t.taps.add(() => {}); assert.equal(evictable(t), false);
	for (const k of ['starting', 'waking', 'moving', 'closing']) assert.equal(evictable(mkView({ [k]: Promise.resolve() })), false, k);
	assert.equal(evictable(mkView({ queued: [{}] })), false);
	assert.equal(evictable(mkView({ askWaits: new Map([['a', {}]]) })), false);
	const s = mkView(); s.subs.add({}); assert.equal(evictable(s), false);
});

test('sweep keeps a tapped view and a view put to sleep in the same pass, and drops an idle one', () => {
	const mgr = Object.create(ChatManager.prototype);
	mgr.store = { session: () => ({}) };
	const tapped = mkView(); tapped.taps.add(() => {});
	const idle = mkView();
	let slept = 0;
	const sleeper = mkView();
	sleeper.live = { canSleep: () => true, lastActivity: 0, sleep() { slept++; sleeper.closing = new Promise(() => {}); sleeper.live = null; } };
	mgr.views = new Map([['tapped', tapped], ['idle', idle], ['sleeper', sleeper]]);
	mgr.sweep();
	assert.deepEqual([...mgr.views.keys()].sort(), ['sleeper', 'tapped']); assert.equal(slept, 1);
});

test('emit to an ended or failing response drops the subscriber instead of throwing', () => {
	const v = mkView();
	const ended = { writableEnded: true, write() { throw new Error('write after end'); }, writableLength: 0 };
	const broken = { writableEnded: false, writableLength: 0, write() { throw Object.assign(new Error('ERR_STREAM_WRITE_AFTER_END'), { code: 'ERR_STREAM_WRITE_AFTER_END' }); } };
	const ok = []; const good = { writableEnded: false, writableLength: 0, write: (d) => { ok.push(d); return true; } };
	v.subs.add(ended); v.subs.add(broken); v.subs.add(good);
	v.emit({ t: 'note', text: 'x' }, { store: false });
	assert.equal(v.subs.size, 1); assert.equal(ok.length, 1);
});

test('sessions(): concurrent callers share one scan; an invalidation starts a new one', async () => {
	const mgr = Object.create(ChatManager.prototype);
	mgr.listCache = null; mgr.listing = null;
	let n = 0;
	const origScan = mgr.sessions;
	// the SDK scan is replaced through inAccount's fn: count calls by wrapping listSessions is not possible, so count inAccount chain use
	const calls = []; const chain = await import('../lib/chat.mjs');
	assert.equal(typeof chain.inAccount, 'function');
	// two callers at once
	const [a, b] = await Promise.all([mgr.sessions(), mgr.sessions()]);
	assert.strictEqual(a, b, 'same list object: one scan');
	assert.equal(mgr.listing, null, 'cleared when done');
	mgr.listCache = mgr.listing = null;
	const c = await mgr.sessions();
	assert.notStrictEqual(c, a);
});

test('costDelta: the baseline is per session (meta), so a resumed process does not bill the history again', () => {
	const data = {};
	const store = { session: () => data, upsertSession: (id, m) => Object.assign(data, m) };
	const mk = () => { const l = Object.create(Live.prototype); l.mgr = { store }; l.view = { id: 's' }; return l; };
	data.costTotal = 30;
	let live = mk(), sum = 0;
	sum += live.costDelta(30.4); sum += live.costDelta(31.0);
	assert.ok(Math.abs(sum - 1.0) < 1e-9, 'history not counted: ' + sum);
	live = mk(); // a new process continues from the saved total
	assert.ok(Math.abs(live.costDelta(31.5) - 0.5) < 1e-9);
	assert.equal(live.costDelta(0.2), 0.2, 'a total that went down: counted from zero again');
	assert.equal(live.costDelta(undefined), 0);
});

test('costDelta: a chat with no saved baseline charges nothing for its first result', () => {
	const data = {};
	const store = { session: () => data, upsertSession: (id, m) => Object.assign(data, m) };
	const live = Object.create(Live.prototype); live.mgr = { store }; live.view = { id: 's' };
	assert.equal(live.costDelta(42), 0);
	assert.equal(data.costTotal, 42);
	assert.ok(Math.abs(live.costDelta(42.5) - 0.5) < 1e-9);
});

test('userTitle: last custom-title wins, scanned from the end in chunks, and a grown file only scans what was added', () => {
	const d = mkdtempSync(path.join(tmpdir(), 'ut-')); const f = path.join(d, 't.jsonl');
	const line = (o) => JSON.stringify(o) + '\n';
	const filler = line({ type: 'user', message: { content: 'x'.repeat(300) } });
	writeFileSync(f, filler.repeat(50) + line({ type: 'custom-title', customTitle: 'First' }) + filler.repeat(50) + line({ type: 'custom-title', customTitle: 'Second' }) + filler.repeat(50));
	assert.equal(userTitle(f, 512), 'Second'); // chunks smaller than a line: lines cross chunk borders
	assert.equal(userTitle(f), 'Second');
	appendFileSync(f, filler.repeat(5)); assert.equal(userTitle(f, 512), 'Second'); // grown, nothing new
	appendFileSync(f, line({ type: 'custom-title', customTitle: 'Third' })); assert.equal(userTitle(f, 512), 'Third');
	writeFileSync(f, filler.repeat(10)); assert.equal(userTitle(f), null); // rewritten shorter: rescanned
	writeFileSync(f, line({ type: 'custom-title', customTitle: 'Only' })); assert.equal(userTitle(f, 16), 'Only'); // marker at byte 0
	writeFileSync(f, line({ type: 'custom-title', customTitle: 'Keep' }) + line({ type: 'custom-title', customTitle: '' })); assert.equal(userTitle(f, 64), 'Keep'); // an empty title is skipped as before
	assert.equal(userTitle(path.join(d, 'missing')), null); assert.equal(userTitle(null), null);
	rmSync(d, { recursive: true, force: true });
});

test('afterTurn: status, queue and slots first; the title/context sync is detached and its failure is only logged', async () => {
	const order = []; let release; const gate = new Promise((r) => { release = r; });
	const live = Object.create(Live.prototype);
	const v = { events: [], id: 'abcdef12', account: 'personal', cwd: '/tmp', pushStatus: () => order.push('push'), live };
	live.view = v; live.bgTasks = []; live.pending = new Map();
	live.q = { getContextUsage: async () => { order.push('ctx'); await gate; throw new Error('boom'); } };
	live.mgr = { store: { session: () => ({}), upsertSession: () => order.push('upsert') }, drain: () => order.push('drain'), releaseSlots: () => order.push('release'), settleMove() {} };
	await live.afterTurn(); // resolves without waiting for the gate
	assert.deepEqual(order.slice(0, 4), ['upsert', 'push', 'drain', 'release']);
	release(); await new Promise((r) => setTimeout(r, 10));
});

test('baseEnv keeps the boot account folder while inAccount has switched it', async () => {
	const seen = await inAccount('work', async () => baseEnv().CLAUDE_CONFIG_DIR);
	assert.equal(seen, BOOT_CONFIG_DIR);
});
