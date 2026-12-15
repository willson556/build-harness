// The Siri Shortcut path: bearer gate, ask, the "still working" deadline, askStream/more order, STOP (architecture review voice-meeting-server-8)
process.env.VOICE_ASK_DEADLINE_MS = '80'; process.env.VOICE_NOTIFY = '0'; // read at import time
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const { Voice } = await import('../lib/voice.mjs');

function make(script) {
	const taps = new Set(); let interrupted = 0; const sent = [];
	const view = { id: 's1', taps, speakers: new Set(), live: { working: false, interrupt: async () => { interrupted++; }, bgTasks: [] }, status: () => ({ state: 'idle', bgTasks: [] }) };
	const chat = {
		view: async () => view, create: async () => view,
		message: async (v, m) => { sent.push(m); setTimeout(() => script([...taps]), 5); return {}; },
	};
	const voice = new Voice({ chat, store: { session: () => ({}), upsertSession() {} }, file: join(mkdtempSync(join(tmpdir(), 'vsp-')), 'voice.json'), account: 'personal', projects: () => [] });
	return { voice, view, sent, interrupted: () => interrupted };
}
const say = (taps, ev) => { for (const t of taps) t(ev); };
const text = (taps, s) => say(taps, { t: 'assistant', blocks: [{ type: 'text', text: s }] });

test('bearer: right, wrong, missing, odd-length', () => {
	const { voice } = make(() => {});
	const tok = voice.token;
	assert.equal(voice.bearer('Bearer ' + tok), true);
	assert.equal(voice.bearer('Bearer ' + tok + 'x'), false);
	assert.equal(voice.bearer('Bearer ' + tok.slice(0, 5)), false);
	assert.equal(voice.bearer('Bearer x'), false);
	assert.equal(voice.bearer('Bearer ' + 'a'.repeat(5000)), false);
	assert.equal(voice.bearer(tok), false, 'no scheme');
	assert.equal(voice.bearer('Basic ' + tok), false);
	assert.equal(voice.bearer('Bearer '), false);
	assert.equal(voice.bearer(''), false);
	assert.equal(voice.bearer(undefined), false);
});

test('ask: a fast reply comes back with next=listen', async () => {
	const { voice, sent } = make((taps) => { text(taps, 'It is noon.'); say(taps, { t: 'result' }); });
	const r = await voice.ask('what time is it', { fresh: true });
	assert.equal(r.reply, 'It is noon.'); assert.equal(r.done, true); assert.equal(r.next, 'listen'); assert.equal(r.end, false);
	assert.equal(sent.length, 1);
});

test('ask: past the deadline it says still working, and finishing later does not throw', async () => {
	let late;
	const { voice } = make((taps) => { late = () => { text(taps, 'Late answer.'); say(taps, { t: 'result' }); }; });
	const t0 = Date.now();
	const r = await voice.ask('slow thing', { fresh: true });
	assert.equal(r.done, false); assert.match(r.reply, /Still working/); assert.equal(r.next, 'listen');
	assert.ok(Date.now() - t0 >= 70);
	late(); await new Promise((r) => setTimeout(r, 10)); // notify is off (VOICE_NOTIFY=0); no timer is left behind
});

test('ask: STOP and a closing remark never reach Claude', async () => {
	const { voice, sent, interrupted } = make(() => {});
	voice.cfg.lastId = 's1'; voice.cfg.lastAt = Date.now();
	const r = await voice.ask('Stop.');
	assert.equal(interrupted(), 1); assert.equal(r.next, 'end'); assert.equal(r.end, true); assert.equal(r.ended, 'yes');
	const c = await voice.askStream('goodbye');
	assert.equal(c.next, 'end');
	assert.equal(sent.length, 0);
});

test('askStream/more: pieces in order, last piece is next=listen', async () => {
	const { voice } = make((taps) => {
		text(taps, 'First sentence. Second sentence. ');
		setTimeout(() => { text(taps, 'Third sentence.'); say(taps, { t: 'result' }); }, 15);
	});
	const parts = [];
	let r = await voice.askStream('tell me', { fresh: true });
	parts.push(r);
	for (let i = 0; r.next === 'more' && i < 5; i++) { r = await voice.more(); parts.push(r); }
	const all = parts.map((p) => p.reply).join(' ');
	assert.ok(all.indexOf('First') < all.indexOf('Second') && all.indexOf('Second') < all.indexOf('Third'), all);
	assert.equal(parts.at(-1).next, 'listen'); assert.equal(parts.at(-1).done, true);
	for (const p of parts.slice(0, -1)) { assert.equal(p.next, 'more'); assert.equal(p.has_more, 'yes'); }
});

test('more with no stream says that was all', async () => {
	const { voice } = make(() => {});
	const r = await voice.more();
	assert.equal(r.done, true); assert.equal(r.next, 'listen');
});

test('away: a reply after the page left is collected and the tap removed', () => {
	const { voice, view } = make(() => {});
	voice.away(view);
	assert.ok(view.awayTap && view.taps.has(view.awayTap));
	view.awayTap({ t: 'assistant', blocks: [{ type: 'text', text: 'Done thing.' }] });
	view.awayTap({ t: 'result' }); // notify is off
	assert.equal(view.awayTap, null); assert.equal(view.taps.size, 0);
});
