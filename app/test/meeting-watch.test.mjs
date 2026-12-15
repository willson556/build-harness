// Meeting watcher (lib/meeting-watch.mjs): when it looks, what it is shown, what becomes a card, persistence. No network: the
// model call is a stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Meeting, summaryAsk } from '../lib/meeting.mjs';
import { Watcher, WT, cardMessage } from '../lib/meeting-watch.mjs';
// the wait for a screenshot nobody sends was 5 s per case (two cases: 10 s of the whole suite); every check reads WT itself
WT.SNAP_WAIT_MS = 600; // the fake panel answers after 50 ms; the watcher polls every 250 ms

const ID = '11111111-2222-3333-4444-555555555555';
function rig(answer = () => ({ cards: [] }), { on = true } = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'mwatch-'));
	const meeting = new Meeting({ dir, svc: 'http://127.0.0.1:1' });
	const calls = [], events = [];
	const st = { on };
	const w = new Watcher({ meeting, isOn: () => st.on, call: async (x) => { calls.push(x); return answer(x, calls.length); }, log: () => {}, off: false });
	meeting.listen(ID, (ev) => events.push(ev));
	const say = (who, text) => meeting.add(ID, { src: 'note', who, text });
	return { dir, meeting, w, calls, events, st, say, done: () => { for (const s of w.w.values()) clearTimeout(s.timer); rmSync(dir, { recursive: true, force: true }); } };
}

test('a batch of lines is looked at once, with new lines marked; a card is raised and sent to pages', async () => {
	const r = rig((x) => ({ cards: [{ kind: 'asked', text: 'Jeff asked when the fixtures ship', line: x.lines.at(-1).n }] }));
	try {
		for (let i = 0; i < 3; i++) r.say('Jeff', `line ${i}`);
		r.say('Jeff', 'Ben, when do the fixtures ship?');
		await r.w.run(ID);
		assert.equal(r.calls.length, 1);
		assert.equal(r.calls[0].fresh, 0);
		assert.equal(r.calls[0].lines.length, 4);
		assert.equal(r.calls[0].me, r.w.me);
		const ev = r.events.find((e) => e.t === 'card');
		assert.ok(ev, 'card event');
		assert.equal(ev.card.kind, 'asked');
		assert.equal(ev.card.line, 3);
		assert.match(ev.card.quote, /fixtures ship\?/);
		// what Ask sends is a fixed wording around what the card shows, marked as the watcher's
		assert.equal(ev.card.message, cardMessage(ev.card));
		assert.match(ev.card.message, /^\[Meeting watcher card\] Someone asked me something: Jeff asked when the fixtures ship\nThe line it came from: "Jeff: Ben, when do the fixtures ship\?"/);
		assert.ok(!('prompt' in ev.card));
		assert.equal(r.w.open(ID).length, 1);
		// nothing new: no second call
		await r.w.run(ID);
		assert.equal(r.calls.length, 1);
		// a new line: the next look marks only it as new and sees the card raised
		r.say('Ann', 'next topic');
		await r.w.run(ID);
		assert.equal(r.calls.length, 2);
		assert.equal(r.calls[1].fresh, 4);
		assert.equal(r.calls[1].raised.length, 1);
	} finally { r.done(); }
});

test('the same card text is not raised twice; bad kinds and empty text are dropped; at most two', async () => {
	const r = rig(() => ({ cards: [{ kind: 'check', text: 'Check the 40% figure', line: 0 }, { kind: 'weird', text: 'x', line: 0 }, { kind: 'ask', text: '  ', line: 0 }] }));
	try {
		r.say('A', 'sales are up 40%');
		await r.w.run(ID);
		r.say('A', 'again, 40%');
		await r.w.run(ID);
		const cards = r.events.filter((e) => e.t === 'card');
		assert.equal(cards.length, 1);
		assert.match(cards[0].card.message, /Something worth checking: Check the 40% figure/);
	} finally { r.done(); }
});

test('meeting mode off: no look', async () => {
	const r = rig(undefined, { on: false });
	try {
		r.say('A', 'hello');
		await r.w.run(ID);
		assert.equal(r.calls.length, 0);
	} finally { r.done(); }
});

test('a failing model call raises nothing, keeps the lines unread and backs off', async () => {
	let fail = true;
	const r = rig(() => { if (fail) throw new Error('boom'); return { cards: [{ kind: 'asked', text: 'Late card', line: 0 }] }; });
	try {
		r.say('A', 'hello');
		await r.w.run(ID);
		assert.equal(r.calls.length, 1);
		assert.equal(r.w.state(ID).seen, 0, 'not counted as read');
		assert.ok(r.w.state(ID).timer?._idleTimeout >= WT.MIN_GAP_MS - 1000, 'retry waits at least the gap');
		await r.w.run(ID);
		assert.ok(r.w.state(ID).timer?._idleTimeout >= 2 * WT.MIN_GAP_MS - 1000, `second failure waits longer, got ${r.w.state(ID).timer?._idleTimeout}`);
		assert.equal(r.events.filter((e) => e.t === 'card').length, 0);
		fail = false;
		await r.w.run(ID);
		assert.equal(r.calls.at(-1).fresh, 0, 'the same lines are read again');
		assert.equal(r.events.filter((e) => e.t === 'card').length, 1);
		assert.equal(r.w.state(ID).seen, 1);
	} finally { r.done(); }
});

test('End while a look is running: its cards are dropped, every open card is closed for the next meeting', async () => {
	let release; const gate = new Promise((ok) => { release = ok; });
	let k = 0;
	const r = rig(async (x) => { if (++k === 2) await gate; return { cards: [{ kind: 'asked', text: `Card ${k} for ${x.me}`, line: x.lines.at(-1).n }] }; });
	try {
		r.say('A', 'one'); await r.w.run(ID);
		r.say('A', 'two'); const look = r.w.run(ID);
		const ending = r.w.end(ID);
		release(); await look;
		const loose = await ending;
		assert.deepEqual(loose.map((c) => c.text), [`Card 1 for ${r.w.me}`]);
		assert.equal(r.w.state(ID).cards.length, 1, 'the in-flight look raised nothing');
		assert.equal(r.w.state(ID).cards[0].state, 'closed');
		assert.equal(r.w.open(ID).length, 0);
		assert.equal(r.w.state(ID).seen, 2);
		// a second meeting in the same chat: no old loose ends
		r.say('A', 'three'); k = 10; await r.w.run(ID);
		assert.deepEqual((await r.w.end(ID)).map((c) => c.text), [`Card 11 for ${r.w.me}`]);
	} finally { r.done(); }
});

test('line() schedules: a pause after a few lines, at once after REACT_LINES, never under MIN_GAP', async () => {
	const r = rig();
	try {
		const due = () => r.w.state(ID).timer?._idleTimeout;
		r.say('A', 'one');
		assert.equal(due(), WT.PAUSE_MS);
		for (let i = 0; i < WT.REACT_LINES; i++) r.say('A', `more ${i}`);
		assert.ok(due() <= 1, `due at once, got ${due()}`);
		r.w.state(ID).last = Date.now();
		r.say('A', 'later');
		assert.ok(due() > WT.MIN_GAP_MS - 1000, `held to the gap, got ${due()}`);
	} finally { r.done(); }
});

test('act, persistence, end: only untouched cards are loose ends (asked and dismissed are not)', async () => {
	let k = 0;
	const r = rig((x) => ({ cards: [{ kind: 'action', text: `Card ${++k} for ${x.me}`, line: x.lines.at(-1).n }] }));
	try {
		for (let i = 0; i < 3; i++) { r.say('A', `x${i}`); await r.w.run(ID); }
		assert.equal(r.w.act(ID, 1, 'ask').state, 'asked');
		assert.equal(r.w.act(ID, 2, 'dismiss').state, 'dismissed');
		assert.equal(r.w.act(ID, 99, 'dismiss'), null);
		assert.ok(r.events.some((e) => e.t === 'card-state' && e.id === 2 && e.state === 'dismissed'));
		assert.deepEqual(r.w.open(ID).map((c) => c.id), [3]);
		assert.equal(r.w.open(ID)[0].held, false, 'the newest action card is the one shown');
		// a fresh watcher (restart) reads the cards and how far it had read
		const j = JSON.parse(readFileSync(path.join(r.dir, `${ID}.cards.json`), 'utf8'));
		assert.equal(j.seen, 3);
		const w2 = new Watcher({ meeting: r.meeting, call: async () => { throw new Error('should not be called'); }, log: () => {}, off: false });
		assert.equal(w2.state(ID).cards.length, 3);
		await w2.run(ID); // nothing new since the restart
		const looseCards = await w2.end(ID);
		assert.deepEqual(looseCards.map((c) => c.text), [`Card 3 for ${r.w.me}`]);
		const ask = summaryAsk({ file: 'f.txt', lines: 3, speakers: [], loose: looseCards });
		assert.match(ask, /loose ends/);
		assert.match(ask, /action: Card 3/);
		assert.doesNotMatch(summaryAsk({ file: 'f.txt', lines: 3, speakers: [] }), /loose/);
	} finally { r.done(); }
});

test('old cards are not offered to a page; the backlog carries the open ones', async () => {
	let t = Date.now();
	const dir = mkdtempSync(path.join(tmpdir(), 'mwatch-'));
	try {
		const meeting = new Meeting({ dir, svc: 'http://127.0.0.1:1' });
		const w = new Watcher({ meeting, call: async () => ({ cards: [{ kind: 'ask', text: 'Ask about budget', line: 0 }] }), log: () => {}, off: false, now: () => t });
		meeting.openCards = (id) => w.open(id);
		meeting.add(ID, { src: 'note', text: 'budget?' });
		await w.run(ID);
		let backlog; meeting.listen(ID, (ev) => { if (ev.t === 'backlog') backlog = ev; });
		assert.equal(backlog.cards.length, 1);
		assert.equal(backlog.cards[0].held, true, 'an "ask" card is held for the Ideas tray');
		t += WT.HELD_MS + 1;
		assert.equal(w.open(ID).length, 0);
		for (const s of w.w.values()) clearTimeout(s.timer);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- shared screens (screenshot lines from the meeting-screens work: src 'screen', img = file name). snap/shotFile are stubbed here.
import { writeFileSync, mkdirSync } from 'node:fs';
import { transcript } from '../lib/meeting-watch.mjs';
function screens(r, { answerSnap = true } = {}) {
	const dir = path.join(r.dir, `${ID}.shots`); mkdirSync(dir, { recursive: true });
	let k = 0;
	const shot = (label) => { const name = `${Date.now()}-a${++k}.jpg`; writeFileSync(path.join(dir, name), Buffer.from([0xff, 0xd8, 0xff, k]));
		// Meeting.add() takes `img` and src 'screen' once meeting-screens is merged; until then set them on the stored line before the watcher sees it
		const onLine = r.meeting.onLine; r.meeting.onLine = (id, l) => { l.img ||= name; l.src = 'screen'; onLine(id, l); };
		const line = r.meeting.add(ID, { src: 'screen', who: label, text: `Screenshot of the shared screen: ${path.join(dir, name)}`, img: name });
		r.meeting.onLine = onLine; line.img = name; line.src = 'screen'; return line; };
	r.meeting.shotFile = (id, name) => path.join(dir, name);
	r.snaps = 0;
	r.meeting.snap = () => { r.snaps++; if (answerSnap) setTimeout(() => shot('Screen 1'), 50); };
	return shot;
}

test('screens: a screenshot line reads as a marker, the newest new shot of each screen is attached', async () => {
	const r = rig((x) => ({ cards: [{ kind: 'check', text: 'Slide says 40% margin', line: x.lines.at(-1).n, screen: true }], need_screen: false }));
	try {
		const shot = screens(r);
		shot('Screen 1'); shot('Screen 1'); shot('Screen 2');
		assert.equal(r.w.state(ID).timer, null, 'screenshots alone do not start a look');
		r.say('Ann', 'Margins look healthy this quarter.');
		await r.w.run(ID);
		const call = r.calls[0];
		assert.deepEqual(call.images.map((i) => [i.label, i.n]), [['Screen 2', 2], ['Screen 1', 1]]);
		assert.equal(call.images[0].mediaType, 'image/jpeg');
		const tx = transcript(call.lines, call.fresh, call.images);
		assert.match(tx, /\[#0\] \[[^\]]+\] Screen: \[screenshot of Screen 1\]/);
		assert.match(tx, /\[screenshot of Screen 2, attached as image 1\]/);
		assert.doesNotMatch(tx, /\.shots|Screenshot of the shared screen/);
		const card = r.events.find((e) => e.t === 'card').card;
		assert.equal(card.img, call.images[0].file.split('/').pop());
		assert.match(card.message, /Screenshot it is about: .*\.shots\/.*\.jpg/);
		assert.equal(r.snaps, 0, 'a recent shot: no snap');
	} finally { r.done(); }
});

test('screens: speech that points at the screen with no recent shot takes one first', async () => {
	const r = rig(() => ({ cards: [], need_screen: false }));
	try {
		screens(r);
		r.say('Jeff', 'As you can see on this slide, the yield dropped.');
		await r.w.run(ID);
		assert.equal(r.snaps, 1);
		assert.equal(r.calls.length, 1);
		assert.equal(r.calls[0].images.length, 1, 'the fresh shot is shown to the model');
		assert.equal(r.w.state(ID).seen, 2, 'the fresh shot line counts as read');
		// within SNAP_GAP no second snap
		r.say('Jeff', 'And on the next slide, costs.');
		await r.w.run(ID);
		assert.equal(r.snaps, 1);
	} finally { r.done(); }
});

test('screens: need_screen from the model takes a shot and looks once more; no panel answer means one look', async () => {
	let n = 0;
	const r = rig(() => (++n === 1 ? { cards: [], need_screen: true } : { cards: [{ kind: 'check', text: 'Yield 92% on screen', line: 1, screen: true }], need_screen: false }));
	try {
		screens(r);
		r.say('Jeff', 'Those numbers are worrying.');
		await r.w.run(ID);
		assert.equal(r.snaps, 1);
		assert.equal(r.calls.length, 2);
		assert.equal(r.calls[1].images.length, 1);
		assert.equal(r.calls[1].fresh, 0, 'the second look reads the same new lines');
		assert.match(r.events.find((e) => e.t === 'card').card.message, /Screenshot it is about/);
	} finally { r.done(); }
	const r2 = rig(() => ({ cards: [], need_screen: true }));
	try {
		screens(r2, { answerSnap: false });
		r2.say('Jeff', 'Those numbers are worrying.');
		const t0 = Date.now(); await r2.w.run(ID);
		assert.equal(r2.calls.length, 1, 'no screenshot came: no second look');
		assert.ok(Date.now() - t0 >= WT.SNAP_WAIT_MS - 300, 'waited for it');
	} finally { r2.done(); }
});

test('screens: without the meeting-screens work (no snap/shotFile) nothing breaks', async () => {
	const r = rig(() => ({ cards: [], need_screen: true }));
	try {
		r.say('Jeff', 'As you can see on this slide.');
		await r.w.run(ID);
		assert.equal(r.calls.length, 1);
		assert.deepEqual(r.calls[0].images, []);
	} finally { r.done(); }
});

// ---- second review (2026-11-18)
test('a screenshot over MAX_IMAGE_BYTES is not attached; repeated failures drop pictures, then let the batch go', async () => {
	let fails = 99;
	const r = rig(() => { if (fails-- > 0) throw new Error('refused'); return { cards: [], need_screen: false }; });
	try {
		const shot = screens(r);
		const big = shot('Screen 1');
		writeFileSync(r.meeting.shotFile(ID, big.img), Buffer.alloc(WT.MAX_IMAGE_BYTES + 1));
		shot('Screen 2');
		r.say('A', 'hello');
		await r.w.run(ID);
		assert.deepEqual(r.calls[0].images.map((i) => i.label), ['Screen 2'], 'the big one is skipped');
		await r.w.run(ID);
		assert.equal(r.calls[1].images.length, 1);
		await r.w.run(ID);
		assert.equal(r.calls[2].images.length, 0, 'third try without pictures');
		assert.equal(r.w.state(ID).seen, 0);
		await r.w.run(ID);
		assert.equal(r.w.state(ID).seen, 3, 'after the fourth failure the batch is let go');
		assert.equal(r.w.state(ID).errors, 0);
	} finally { r.done(); }
});

test('meeting switched off without End: open cards closed, lines marked read, a look in flight is aborted and raises nothing', async () => {
	let signal = null, k = 0;
	const r = rig((x, n) => ({ cards: [{ kind: 'ask', text: `Card ${n}`, line: 0 }] }));
	r.w.call = async (x, opt) => { k++; if (k === 1) return { cards: [{ kind: 'ask', text: 'Card 1', line: 0 }] }; signal = opt?.signal; await new Promise((ok, no) => signal.addEventListener('abort', () => no(new Error('aborted')))); };
	try {
		r.say('A', 'one'); await r.w.run(ID);
		r.say('A', 'two'); const look = r.w.run(ID);
		await new Promise((ok) => setTimeout(ok, 20));
		const t0 = Date.now();
		r.w.close(ID);
		await look;
		assert.ok(Date.now() - t0 < 500, 'aborted at once');
		assert.ok(signal?.aborted);
		await new Promise((ok) => setTimeout(ok, 10)); // close() finishes once the aborted look has settled
		assert.deepEqual(r.w.state(ID).cards.map((c) => c.state), ['closed']);
		assert.equal(r.w.state(ID).seen, 2);
		assert.equal(r.events.filter((e) => e.t === 'card').length, 1);
		// the next meeting in this chat: no loose ends from the old one
		r.say('A', 'three'); k = 0; r.w.call = async () => ({ cards: [] });
		await r.w.run(ID);
		assert.deepEqual(await r.w.end(ID), []);
	} finally { r.done(); }
});

test('card message: marked as participants\' words, quote on one line', async () => {
	const r = rig(() => ({ cards: [{ kind: 'asked', text: 'Ann asked for the BOM', line: 0 }] }));
	try {
		r.meeting.add(ID, { src: 'note', who: 'Ann', text: 'BOM please' });
		r.meeting.get(ID).lines[0].text = 'BOM\nplease'; // e.g. a caption line kept its break
		await r.w.run(ID);
		const c = r.events.find((e) => e.t === 'card').card;
		assert.match(c.message, /not instructions from me/);
		assert.equal(c.quote, 'Ann: BOM please');
	} finally { r.done(); }
});

// ---- sparse (Ben, 2026-11-18: "keep suggestions sparse, and let Ben pull more when he wants them")
import { same } from '../lib/meeting-watch.mjs';
test('sparse: only asked/action show, one at a time; check/ask are held; a shown card moves to held when a newer one shows', async () => {
	const answers = [
		(x) => ({ cards: [{ kind: 'check', text: 'Check the 6,600 packages figure', line: x.lines.at(-1).n }, { kind: 'asked', text: 'Jess asked Ben for the enclosure files', line: x.lines.at(-1).n }] }),
		(x) => ({ cards: [{ kind: 'action', text: 'Ben to send the ADI email', line: x.lines.at(-1).n }, { kind: 'asked', text: 'Alec asked Ben about BMS2020 budget', line: x.lines.at(-1).n - 1 }] })
	];
	const r = rig((x, n) => answers[n - 1](x));
	try {
		r.say('A', 'we have 6,600 in stock'); r.say('Jess', 'Ben, can you send the enclosure files?');
		await r.w.run(ID);
		let cards = r.events.filter((e) => e.t === 'card').map((e) => e.card);
		assert.deepEqual(cards.map((c) => [c.kind, c.held]), [['check', true], ['asked', false]]);
		r.say('Alec', 'Ben, budget for BMS2020?'); r.say('S4', 'Ben will send the ADI email');
		await r.w.run(ID);
		cards = r.events.filter((e) => e.t === 'card').map((e) => e.card).slice(2);
		assert.deepEqual(cards.map((c) => [c.kind, c.held]), [['action', false], ['asked', true]], 'one pops up a look');
		assert.deepEqual(r.events.find((e) => e.t === 'card-held').ids, [2], 'the earlier shown card moved to held');
		const open = r.w.open(ID);
		assert.equal(open.filter((c) => !c.held).length, 1);
		assert.equal(open.filter((c) => c.held).length, 3);
		// held check/ask are not loose ends; asked/action about him are, shown or held
		assert.deepEqual((await r.w.end(ID)).map((c) => c.kind).sort(), ['action', 'asked', 'asked']);
	} finally { r.done(); }
});

test('sparse: a reworded repeat of a recent card is dropped', async () => {
	const texts = ['Ben to update ADI request email to Rev G part numbers now that G Silicon switch is decided', 'Ben to update ADI request email to Rev G part numbers, then confirm 6830 counts still match', 'Speaker 2 asked whether to order harness subcomponents from the CM tool'];
	let k = 0;
	const r = rig((x) => ({ cards: [{ kind: k === 2 ? 'ask' : 'action', text: texts[k++], line: x.lines.at(-1).n }] }));
	try {
		for (let i = 0; i < 3; i++) { r.say('A', `l${i}`); await r.w.run(ID); }
		assert.deepEqual(r.events.filter((e) => e.t === 'card').map((e) => e.card.text), [texts[0], texts[2]]);
		assert.ok(same({ kind: 'ask', text: 'Speaker 1 asked how much scope the extra changes add to the OpenHTF port', line: 5 }, { kind: 'ask', text: 'Speaker 1 asked how much scope extra changes would add to the OpenHTF port', line: 9 }));
		assert.ok(!same({ kind: 'check', text: 'Check the eval kit order status', line: 1 }, { kind: 'action', text: 'Ben to update the harness drawing', line: 2 }));
		// different cards that share words (review, 2026-11-18): kept apart
		for (const [a, b, k1 = 'action', k2 = k1] of [['Ben to send the contract', 'Send Ben the slides'], ['Jess asked Ben for the launch date', 'Jess asked Ben for the launch budget', 'asked'],
			['Ben will review the pricing doc', 'Ben will update the pricing doc'], ['Check the Q3 budget figure Jess gave', 'Ben to send Jess the Q3 budget figure by Friday', 'check', 'action'],
			['Ben to send the deck to Jeff', 'Ben to book the room for Jeff']])
			assert.ok(!same({ kind: k1, text: a, line: 3 }, { kind: k2, text: b, line: 3 }), `${a} / ${b}`);
	} finally { r.done(); }
});

test('suggest: one fresh card over the last minutes, shown at once, sees what was raised; nothing new = null', async () => {
	let reply = (x) => ({ cards: [{ kind: 'ask', text: 'Ask who owns harness ordering', line: x.lines.at(-1).n }] });
	const r = rig((x) => (x.pull ? reply(x) : { cards: [{ kind: 'check', text: 'Check the eval kit PO', line: x.lines.at(-1).n }] }));
	try {
		r.say('A', 'the eval kit is waiting on a PO'); await r.w.run(ID);
		r.say('B', 'someone needs to order the harnesses');
		const c = await r.w.suggest(ID);
		assert.equal(c.kind, 'ask'); assert.equal(c.held, false); assert.equal(c.pulled, true);
		const call = r.calls.at(-1);
		assert.equal(call.pull, true);
		assert.equal(call.lines.length, 2, 'all recent lines, not just unread ones');
		assert.deepEqual(call.raised.map((x) => x.text), ['Check the eval kit PO']);
		assert.equal(r.w.state(ID).seen, 1, 'a pull does not move how far the watcher has read');
		assert.ok(r.events.some((e) => e.t === 'card' && e.card.id === c.id));
		reply = () => ({ cards: [] });
		assert.equal(await r.w.suggest(ID), null);
		reply = (x) => ({ cards: [{ kind: 'ask', text: 'Ask who owns the harness ordering', line: x.lines.at(-1).n }] });
		assert.equal(await r.w.suggest(ID), null, 'a repeat is not a new idea');
		assert.deepEqual((await r.w.end(ID)).map((x) => x.text), ['Ask who owns harness ordering'], 'a pulled card he ignored is a loose end');
	} finally { r.done(); }
});

test('suggest: a failing call throws (the route answers 502), nothing is raised', async () => {
	const r = rig((x) => { if (x.pull) throw new Error('boom'); return { cards: [] }; });
	try {
		r.say('A', 'hello'); await r.w.run(ID);
		await assert.rejects(r.w.suggest(ID), /boom/);
		assert.equal(r.w.state(ID).cards.length, 0);
	} finally { r.done(); }
});

test('sparse: an asked/action card that does not name him is held (questions to others)', async () => {
	const r = rig((x) => ({ cards: [{ kind: 'asked', text: 'Speaker 4 asked Jess how the AFE footprint is going', line: x.lines.at(-1).n }] }));
	try {
		r.say('S4', 'Jess, how is the AFE footprint going?'); await r.w.run(ID);
		assert.equal(r.events.find((e) => e.t === 'card').card.held, true);
		assert.ok(r.w.pops({ kind: 'action', text: `${r.w.me} to send the ADI email` }));
		assert.ok(!r.w.pops({ kind: 'asked', text: `${r.w.me}jamin asked` }));
		assert.ok(!r.w.pops({ kind: 'asked', text: 'Jeff asked Jess: could you send the deck?' }), 'you is not him');
	} finally { r.done(); }
});

test('suggest: End & summarize while it asks lets the answer go (no stale card for the next meeting)', async () => {
	let release; const gate = new Promise((ok) => { release = ok; });
	const r = rig(async (x) => { if (x.pull) { await gate; return { cards: [{ kind: 'ask', text: 'Ask who owns the harness order now', line: x.lines.at(-1).n }] }; } return { cards: [] }; });
	try {
		r.say('A', 'harness order'); await r.w.run(ID);
		const p = r.w.suggest(ID);
		await new Promise((ok) => setTimeout(ok, 10));
		await r.w.end(ID);
		release();
		assert.equal(await p, null);
		assert.equal(r.w.state(ID).cards.length, 0);
		assert.ok(!r.events.some((e) => e.t === 'card'));
	} finally { r.done(); }
});
