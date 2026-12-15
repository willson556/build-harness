// lib/restart-wakes.mjs: at a deploy's restart, chats that are working get an after-restart wake; idle, asleep and already-hooked
// ones do not; no marker (not a deploy), a stale or already-used marker, or max 0 do nothing; the cap keeps the newest; the next
// boot delivers the wake through the real ChatManager.message() with the live commit in the reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const { Wakes } = await import('../lib/wakes.mjs');
const { ChatManager } = await import('../lib/chat.mjs');
const { recordInterrupted, interruptedChats, MARKER, FRESH_MS } = await import('../lib/restart-wakes.mjs');

const COMMIT = 'abcdef1234567890abcdef1234567890abcdef12';
const live = (o = {}) => ({ working: false, pending: new Map(), bgTasks: [], tasks: new Map(), lastActivity: 0, ...o });
function rig() {
	const dir = mkdtempSync(path.join(tmpdir(), 'restart-wakes-'));
	const mgr = Object.create(ChatManager.prototype);
	const metas = {}; mgr.store = { session: (id) => metas[id], upsertSession: (id, p) => { metas[id] = { ...(metas[id] || {}), ...p }; } };
	mgr.pingFeed = () => {}; mgr.dataDir = dir; mgr.views = new Map(); mgr.restartHold = true;
	mgr.delivered = []; mgr.deliver = async (v, item) => { mgr.delivered.push({ ...item, chat: v.id }); };
	const add = (id, o = {}) => { const v = { id, live: null, starting: false, queued: [], emit() {}, pushStatus() {}, saveQueue() {}, heldAsks: () => [], status: () => ({ title: `chat ${id}` }), ...o }; mgr.views.set(id, v); return v; };
	const chat = { views: mgr.views, store: mgr.store, view: async (id) => mgr.views.get(id) || null, message: (v, o) => mgr.message(v, o) };
	const wakes = (opts = {}) => new Wakes({ chat, dataDir: dir, timers: false, deployInfo: () => ({ commit: COMMIT }), ...opts });
	const marker = (o = {}) => writeFileSync(path.join(dir, MARKER), JSON.stringify({ at: Date.now(), commit: COMMIT, from: 'deployer', by: '/x/app', max: 10, ...o }));
	const readMarker = () => JSON.parse(readFileSync(path.join(dir, MARKER), 'utf8'));
	return { dir, mgr, add, chat, wakes, marker, readMarker, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const quiet = () => {};

test('not a deploy restart: no marker, nothing recorded, no wakes', async () => {
	const R = rig();
	try {
		R.add('a', { live: live({ working: true }) });
		const w = R.wakes();
		assert.equal(await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet }), null);
		assert.equal(w.waiting().length, 0);
		assert.equal(existsSync(path.join(R.dir, MARKER)), false);
	} finally { R.done(); }
});

test('a deploy with nothing working: no wakes, the marker only says it was read', async () => {
	const R = rig();
	try {
		R.add('idle', { live: live() }); R.add('asleep');
		R.marker(); const w = R.wakes();
		const out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		assert.deepEqual(out.chats, []); assert.equal(out.skipped, undefined);
		assert.equal(w.waiting().length, 0);
		assert.ok(R.readMarker().recordedAt);
	} finally { R.done(); }
});

test('working chats get an after-restart wake on the commit; idle, asleep, restart-chip-only, build-queued-only, side chats and already-hooked ones do not', async () => {
	const R = rig();
	try {
		R.add('working', { live: live({ working: true, lastActivity: 5 }) });
		R.add('starting', { starting: true });
		R.add('asking', { live: live({ pending: new Map([['q', {}]]) }) });
		R.add('bg', { live: live({ bgTasks: [{ id: 't' }] }) });
		R.add('queued', { live: live(), queued: [{ id: 'm', text: 'next', reason: 'slot' }] });
		R.add('idle', { live: live() });
		R.add('asleep');
		R.add('chips', { live: live(), queued: [{ id: 'm', text: 'later', reason: 'restart' }, { id: 'n', text: 'not sent', reason: 'held' }] });
		R.add('deployer', { live: live({ working: true }) });
		R.add('wakequeued', { live: live(), queued: [{ id: 'w', text: '[Wake-up …]', reason: 'after', system: true }] });
		R.add('side', { live: live({ working: true }) }); R.mgr.store.upsertSession('side', { sideOf: 'working' });
		const w = R.wakes();
		await w.create('deployer', { message: 'your deploy', after_restart: true, commit: COMMIT }, { by: 'deploy' });
		R.marker();
		const out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		const got = out.chats.map((c) => c.id).sort();
		assert.deepEqual(got, ['asking', 'bg', 'queued', 'starting', 'working']);
		const mine = w.waiting().filter((x) => x.by === 'restart');
		assert.equal(mine.length, 5);
		for (const x of mine) { assert.equal(x.when.after_restart, true); assert.equal(x.when.commit, COMMIT); assert.match(x.message, /cut short: build restarted to install a deploy \(commit abcdef123\)/); }
		assert.match(w.waiting('asking')[0].message, /while this chat was waiting for an answer/);
		assert.match(w.waiting('queued')[0].message, /with a message queued/);
		assert.equal(w.waiting('deployer').length, 1, 'the deploying chat keeps only its own hook');
		const m = R.readMarker(); assert.ok(m.recordedAt); assert.equal(m.chats.length, 5); assert.equal(m.from, 'deployer');
		// a second SIGTERM (a rollback's restart) does nothing more
		assert.equal(await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet }), null);
		assert.equal(w.waiting().filter((x) => x.by === 'restart').length, 5);
	} finally { R.done(); }
});

test('the cap keeps the most recently active; max 0 is off; a stale marker is ignored; a bad commit is left out', async () => {
	const R = rig();
	try {
		for (let i = 0; i < 4; i++) R.add(`c${i}`, { live: live({ working: true, lastActivity: i }) });
		let w = R.wakes(); R.marker({ max: 2 });
		let out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		assert.deepEqual(out.chats.map((c) => c.id), ['c3', 'c2']); assert.deepEqual(out.skipped.map((c) => c.id), ['c1', 'c0']);
		rmSync(path.join(R.dir, 'wakes.json'));
		w = R.wakes(); R.marker({ max: 0 });
		out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		assert.deepEqual(out.chats, []); assert.equal(w.waiting().length, 0);
		R.marker({ at: Date.now() - FRESH_MS - 1000 });
		assert.equal(await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet }), null); assert.equal(w.waiting().length, 0);
		R.marker({ max: 999, commit: 'not-a-commit' });
		out = await recordInterrupted({ chat: R.mgr, wakes: w, dataDir: R.dir, log: quiet });
		assert.equal(out.max, 50); assert.equal(out.chats.length, 4);
		for (const x of w.waiting()) { assert.equal(x.when.commit, undefined); assert.doesNotMatch(x.message, /\(commit/); }
	} finally { R.done(); }
});

test('the next boot wakes the chat with the live commit in the reason, through ChatManager.message()', async () => {
	const R = rig();
	try {
		const v = R.add('working', { live: live({ working: true }) });
		R.marker(); const w1 = R.wakes();
		await recordInterrupted({ chat: R.mgr, wakes: w1, dataDir: R.dir, log: quiet });
		// the restart: the process is gone, the chat is asleep in the new one
		v.live = null;
		const w2 = R.wakes(); await w2.start();
		assert.equal(R.mgr.delivered.length, 1);
		const d = R.mgr.delivered[0];
		assert.equal(d.chat, 'working'); assert.equal(d.system, true);
		assert.match(d.text, /^\[Wake-up [0-9a-f]{8} from build: build restarted; live commit abcdef123 matches the abcdef123 you waited for\]\nYour turn was cut short/);
		assert.match(d.text, /Pick up where you left off/);
		assert.equal(w2.waiting().length, 0);
		// a rollback: the live commit differs, and the reason says so
		const R2 = rig();
		try {
			R2.add('x', { live: live({ working: true }) }); R2.marker(); await recordInterrupted({ chat: R2.mgr, wakes: R2.wakes(), dataDir: R2.dir, log: quiet });
			R2.mgr.views.get('x').live = null;
			await R2.wakes({ deployInfo: () => ({ commit: '1111111222222' }) }).start();
			assert.match(R2.mgr.delivered[0].text, /NOT the abcdef123 you waited for/);
		} finally { R2.done(); }
	} finally { R.done(); }
});

test('interruptedChats: meeting hosts and views without an id are not chats', () => {
	const mgr = { views: new Map([['', { id: '' }], ['a', { id: 'a', live: live({ working: true }), queued: [] }]]) };
	assert.deepEqual(interruptedChats(mgr).map((c) => c.id), ['a']);
});
