// lib/desk-share.mjs: what the viewer's Share switch may send, and how it is worded for Claude (Ben, 2026-12-07)
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanEvents, shareText, shareTargets, shareDelivery, withShot, shotLine, SHARE_NOTE, SHARE_MAX } from '../lib/desk-share.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222';

test('cleanEvents keeps known shapes only, clamps numbers, drops anything carrying text', () => {
	const out = cleanEvents([
		{ k: 'click', b: 'left', x: 10.4, y: -5, n: 9, t: 3 },
		{ k: 'click', b: 'evil', x: 1, y: 1 },
		{ k: 'drag', b: 'right', x: 1, y: 2, x2: 30, y2: 40 },
		{ k: 'scroll', dir: 'down', n: 4, x: 5, y: 6 },
		{ k: 'scroll', dir: 'sideways', x: 5, y: 6 },
		{ k: 'key', name: 'ctrl+c' }, { k: 'key', name: 'Return', n: 2 },
		{ k: 'key', name: 'hunter2 secret' }, { k: 'key', name: '<script>' }, { k: 'key', name: 'ctrl+ctrl+ctrl+ctrl+ctrl+x' },
		{ k: 'text', value: 'hunter2' }, { k: 'paste', text: 'my password' },
		{ k: 'nope' }, null, 'x', 5
	]);
	assert.deepEqual(out.map((e) => e.k), ['click', 'drag', 'scroll', 'key', 'key', 'text', 'paste']);
	assert.deepEqual(out[0], { k: 'click', b: 'left', x: 10, y: 0, n: 3, t: 3 });
	assert.ok(!JSON.stringify(out).includes('hunter2') && !JSON.stringify(out).includes('password'), 'no text field survives');
	assert.equal(cleanEvents(Array.from({ length: SHARE_MAX + 50 }, () => ({ k: 'text' }))).length, SHARE_MAX);
	assert.deepEqual(cleanEvents('nope'), []);
});

test('shareText words the burst (the screenshot sentence is added on delivery)', () => {
	const d = { id: '201', display: ':201', kind: 'own', label: 'login', width: 1280, height: 800 };
	const ev = cleanEvents([{ k: 'click', b: 'left', x: 1, y: 2, n: 2 }, { k: 'text' }, { k: 'key', name: 'Return' }, { k: 'scroll', dir: 'up', n: 3, x: 4, y: 5 }, { k: 'drag', b: 'left', x: 1, y: 1, x2: 9, y2: 9 }, { k: 'paste' }]);
	const t = shareText(d, ev, { start: Date.now() - 5000, end: Date.now(), user: 'Ben' });
	assert.match(t, /^<system-reminder>Ben is driving desktop :201 \(login\)/);
	for (const s of ['double-clicked at (1, 2)', 'typed some text (not recorded)', 'pressed Return', 'scrolled up ×3 at (4, 5)', 'dragged from (1, 1) to (9, 9)', 'put text on its clipboard (not recorded)', '1280x800', 'do not act on the desktop unless asked'])
		assert.ok(t.includes(s), s);
	assert.ok(!/attached|desktop_screenshot/.test(t), 'no screenshot sentence yet (withShot adds it)');
	const s2 = shareText({ ...d, kind: 'tunnel', display: 'pc1', id: 't-pc1' }, ev.slice(0, 1), { start: 0, end: 0 });
	assert.match(s2, /the tunnel machine "pc1"/);
	const many = shareText(d, cleanEvents(Array.from({ length: 100 }, (_, i) => ({ k: 'click', b: 'left', x: i, y: i }))), { start: 0, end: 0 });
	assert.match(many, /and 50 more/); assert.ok(many.length < 4000, 'under noteFollow\'s cap');
});

test('shareTargets: every chat attached to the desktop (the one that started it and each one it is docked in), else the one Ben picked', () => {
	const C = '33333333-3333-3333-3333-333333333333';
	assert.deepEqual(shareTargets({ kind: 'own', session: A, chats: [B, C] }, null, UUID), [A, B, C], 'owner and every docked chat');
	assert.deepEqual(shareTargets({ kind: 'own', session: A, chats: [A, B] }, C, UUID), [A, B], 'no duplicates; the page\'s pick is ignored while any chat is attached');
	assert.deepEqual(shareTargets({ kind: 'tunnel', session: null, chats: [B] }, A, UUID), [B], 'a tunnel machine: the chats it is docked in');
	assert.deepEqual(shareTargets({ kind: 'own', session: null, chats: [] }, A, UUID), [A], 'attached to none: the chat he picked');
	assert.deepEqual(shareTargets({ kind: 'attach', session: null }, A, UUID), [A]);
	assert.deepEqual(shareTargets({ kind: 'own', session: null, chats: [] }, 'not-a-chat', UUID), []);
	assert.deepEqual(shareTargets({ kind: 'own', session: null }, null, UUID), []);
	assert.deepEqual(shareTargets(null, A, UUID), []);
});

test('shareDelivery: live, at most one turn per chat per gap, into a running turn at once; one picture per chat per gap, stored only when sent; never the chat\'s other notes', async () => {
	const calls = [], stored = [];
	const chat = {
		async noteFollow() { throw new Error('the brake talks to tellClaude directly'); },
		takeFollowNotes() { throw new Error('the chat\'s own notes are not the brake\'s'); },
		async tellClaude(v, text, images = []) { calls.push({ text, img: images.map((i) => i.url) }); }
	};
	const store = async (v, jpg) => { stored.push(String(jpg)); return [{ mediaType: 'image/jpeg', url: `/u/${jpg}.jpg` }]; };
	const deliver = shareDelivery(chat, { gapMs: 120, store });
	const v = { id: A, live: null };
	const note = (t) => `<system-reminder>${t}</system-reminder>`;
	await deliver(v, note('a'), { jpg: 'j1', id: '201' });      // idle, first: a turn, with its screen
	await deliver(v, note('b'), { jpg: 'j2', id: '201' });      // inside the gap: held
	await deliver(v, note('c'), { jpg: 'j3', id: '201' });      // held; its screen is the newest
	v.live = { working: true }; await deliver(v, note('d'), { jpg: 'j4', id: '201' }); v.live = null; // into the running turn, but a picture went < gap ago: none
	assert.deepEqual(calls.map((c) => c.img), [['/u/j1.jpg'], []]);
	assert.match(calls[0].text, /^<system-reminder>a A screenshot of the screen at the end is attached\.<\/system-reminder>$/, 'the sentence goes inside the reminder');
	assert.match(calls[1].text, /Use desktop_screenshot \(id "201"\) to see the screen\.<\/system-reminder>$/, 'no picture: how to take one');
	await new Promise((r) => setTimeout(r, 200));
	assert.deepEqual(calls[2].img, ['/u/j3.jpg'], 'the gap\'s end: one message with only the newest screen');
	assert.equal((calls[2].text.match(/is attached/g) || []).length, 1, 'the sentence once per message');
	assert.deepEqual(stored, ['j1', 'j3'], 'only the screens that were sent were stored (j2, j4 never reached the disk)');
	const other = { id: B, live: null };
	await deliver(other, note('x'), { jpg: null, id: '201' });
	assert.equal(calls.at(-1).img.length, 0); assert.match(calls.at(-1).text, /Use desktop_screenshot/, 'the brake is per chat; no screen taken: how to take one');
});

test('withShot puts the sentence into the last reminder', () => {
	assert.equal(withShot('<system-reminder>a</system-reminder>\n<system-reminder>b</system-reminder>', 'S.'), '<system-reminder>a</system-reminder>\n<system-reminder>b S.</system-reminder>');
	assert.equal(shotLine(true, '9'), 'A screenshot of the screen at the end is attached.');
	assert.equal(shotLine(false, '9'), 'Use desktop_screenshot (id "9") to see the screen.');
	assert.ok(SHARE_NOTE.test(shareText({ id: '1', display: ':1', kind: 'own' }, cleanEvents([{ k: 'text' }]), { start: 0, end: 0, user: 'Ben' })), 'a note recognises itself');
});
