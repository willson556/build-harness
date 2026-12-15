// The sidebar's wake-up clock, server side (task board 2026-12-11, "sidebar should mark when a wake is scheduled"):
// Wakes.brief()/row() (what a list row and the chat status carry), the feed ping on set / fire / cancel even for a chat with no view
// loaded, and buildctl's wake fields (tools/build-mcp.mjs wakeFields, chatRow, chat_status). A fake clock; no timers.
// `node --test app/test/wake-marks.test.mjs`
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const { Wakes } = await import('../lib/wakes.mjs');
const { wakeFields, chatRow, localIso, WAKE_LATE_MS } = await import('../tools/build-mcp.mjs');

const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const CHAT = '22222222-2222-2222-2222-222222222222', OTHER = '33333333-3333-3333-3333-333333333333';
function rig() {
	const dir = mkdtempSync(path.join(tmpdir(), 'wake-marks-test-'));
	const R = { dir, t: T0, pings: 0, pushed: [], calls: [] };
	R.chat = {
		views: new Map(), store: { session: () => ({}) }, pingFeed: () => { R.pings++; },
		view: async (id) => ({ id }), message: async (v, o) => { R.calls.push({ id: v.id, ...o }); return { queued: false }; }
	};
	R.w = new Wakes({ chat: R.chat, dataDir: dir, now: () => R.t, sh: async () => ({ code: 3, stdout: 'inactive' }), stat: async () => null, timers: false, home: '/home/x' });
	R.done = () => rmSync(dir, { recursive: true, force: true });
	return R;
}

test('brief(): soonest first, kinds, next = time trigger or deadline, message clipped; fired and cancelled drop out', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'deploy check', after_restart: true, commit: 'abcdef1', deadline_s: 7200 });
		const b = await R.w.create(CHAT, { message: 'x'.repeat(600), in_s: 600 });
		const c = await R.w.create(CHAT, { message: 'unit', unit: 'build-deploy-x', in_s: 3600 * 5 });
		await R.w.create(OTHER, { message: 'other chat', in_s: 60 });
		const l = R.w.brief(CHAT);
		assert.deepEqual(l.map((w) => w.id), [b.id, a.id, c.id]); // 10 min, the 2 h deadline, 5 h
		assert.deepEqual(l[0].kinds, ['time']); assert.equal(l[0].next, T0 + 600_000); assert.equal(l[0].at, T0 + 600_000);
		assert.equal(l[0].message.length, 240); assert.ok(l[0].message.endsWith('…'));
		assert.deepEqual(l[1].kinds, ['restart']); assert.equal(l[1].at, null); assert.equal(l[1].next, T0 + 7200_000); assert.match(l[1].label, /after the next restart/);
		assert.deepEqual(l[2].kinds, ['time', 'unit']); assert.equal(l[2].by, 'tool');
		assert.deepEqual(R.w.row(CHAT), { wakes: 3, wakeList: l });
		assert.deepEqual(R.w.row('44444444-4444-4444-4444-444444444444'), { wakes: 0 }); // no list on a row without any
		R.w.cancel(CHAT, a.id);
		R.t += 600_000; await R.w.tickTime(); // b fires
		assert.deepEqual(R.w.brief(CHAT).map((w) => w.id), [c.id]);
		assert.equal(R.calls.filter((c) => c.id === CHAT).length, 1); // (the other chat's 60 s one fired too)
	} finally { R.done(); }
});

test('the feed hears of a set, a fire and a cancel even when the chat has no view loaded; an open view pushes its status', async () => {
	const R = rig();
	try {
		const a = await R.w.create(CHAT, { message: 'one', in_s: 60 });
		assert.equal(R.pings, 1, 'set');
		R.w.cancel(CHAT, a.id); assert.equal(R.pings, 2, 'cancel');
		await R.w.create(CHAT, { message: 'two', in_s: 60 }); R.pings = 0;
		R.t += 60_000; await R.w.tickTime();
		assert.ok(R.pings >= 1, 'fire: as it is claimed, before delivery');
		R.chat.views.set(CHAT, { pushStatus: () => R.pushed.push(CHAT) }); R.pings = 0;
		const c = await R.w.create(CHAT, { message: 'three', in_s: 60 });
		R.w.cancel(CHAT, c.id);
		assert.deepEqual(R.pushed, [CHAT, CHAT]); assert.equal(R.pings, 0); // pushStatus pings the feed itself (lib/chat.mjs)
	} finally { R.done(); }
});

test('the list row a ChatManager builds carries the wake-ups (lib/chat.mjs list)', async () => {
	const { ChatManager } = await import('../lib/chat.mjs');
	const src = ChatManager.prototype.list.toString();
	assert.match(src, /this\.wakes\.row\(id\)/, 'list() spreads Wakes.row() into each row');
});

test('buildctl: wakeFields, the full list row and chat_status', () => {
	const now = T0;
	assert.deepEqual(wakeFields({}, now), {});
	assert.deepEqual(wakeFields({ wakes: 0 }, now), {});
	const s = { wakeList: [{ id: 'aaaa1111', label: 'in 10 min', next: now + 600_000, message: 'check the deploy' }, { id: 'bbbb2222', label: 'when x ends', next: now + 7200_000, message: 'later' }] };
	assert.deepEqual(wakeFields(s, now), { wakes: 2, nextWake: localIso(now + 600_000), nextWakeFor: 'in 10 min' });
	const late = wakeFields(s, now + 600_000 + WAKE_LATE_MS + 1, true);
	assert.equal(late.wakeOverdue, true);
	assert.deepEqual(late.wakeups.map((w) => [w.id, Boolean(w.overdue), w.message]), [['aaaa1111', true, 'check the deploy'], ['bbbb2222', false, 'later']]);
	assert.equal(wakeFields(s, now + 600_000 + 30_000).wakeOverdue, undefined, 'within the minute it is not overdue yet');
	const row = chatRow({ id: CHAT, title: 't', project: 'p', account: 'personal', state: 'idle', last: now, createdAt: now, wakes: 2, wakeList: s.wakeList }, now);
	assert.equal(row.wakes, 2); assert.equal(row.nextWakeFor, 'in 10 min');
	assert.equal('wakes' in chatRow({ id: CHAT, title: 't', state: 'idle', last: now, wakes: 0 }, now), false);
});
