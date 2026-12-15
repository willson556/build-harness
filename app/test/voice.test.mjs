// node test/voice.test.mjs: the sentence cutter and markdown-to-speech rules of voice mode
import assert from 'node:assert/strict';
import { Sentences, speakable, CLOSING, echoOf } from '../lib/voice.mjs';

function run(pieces) { const out = []; const s = new Sentences((x) => out.push(x)); for (const p of pieces) s.push(p); s.flush(); return out; }
const chars = (t) => [...t];

assert.equal(speakable('**Done.** See `foo.py` and [the page](https://x.y/z).'), 'Done. See foo and the page.'); // a file is named, not read (lib/speech-text.mjs)
assert.equal(speakable('# Title\n- one\n- two\n1. three'), 'Title. one. two. three.');
assert.equal(speakable('Look:\n```js\nlet a = 1;\n```\nThat is it.'), 'Look: That is it.');

// streamed a character at a time, sentences come out whole and in order
assert.deepEqual(run(chars('The pool is at 72.5 percent. All three drives are healthy! Anything else?')),
	['The pool is at seventy-two point five percent.', 'All three drives are healthy!', 'Anything else?']); // numbers in words (lib/speech-text.mjs)
// short fragments join the next sentence
assert.deepEqual(run(chars('Sure. Yes. The backup finished at three this morning.')), ['Sure. Yes. The backup finished at three this morning.']);
// nothing after a "---" line is spoken, whether it streams in or arrives whole
assert.deepEqual(run(chars('The script is in the chat for you.\n\n---\n\n```sh\nrm -rf /tmp/x\n```\nhttps://example.com')), ['The script is in the chat for you.']);
assert.deepEqual(run(['Here is the link you asked for.\n---\nhttps://example.com/a']), ['Here is the link you asked for.']);
assert.deepEqual(run(chars('It is written down below.\n---')), ['It is written down below.']);
// a code fence in the spoken part is skipped, not read
assert.deepEqual(run(chars('Run this command now:\n```\nls -la\n```\nThen tell me what you see.')), ['Run this command now:', 'Then tell me what you see.']);
// the cutter listens again after a message ends
{ const out = []; const s = new Sentences((x) => out.push(x)); s.push('First message here.\n---\nhidden'); s.flush(); s.push('Second message is spoken.'); s.flush(); assert.deepEqual(out, ['First message here.', 'Second message is spoken.']); }
// a long opening sentence starts being spoken at its first clause; later sentences are left whole
assert.deepEqual(run(chars('Jupiter is the largest planet in our solar system, so big that a thousand Earths fit inside. It spins fast, too, once every ten hours.')),
	['Jupiter is the largest planet in our solar system,', 'so big that a thousand Earths fit inside.', 'It spins fast, too, once every ten hours.']);
// punctuation-only leftovers are dropped
assert.deepEqual(run(['Okay then, all good here.\n\n**']), ['Okay then, all good here.']);
// closing remarks end a Shortcut conversation; anything with a request in it does not
for (const t of ['Goodbye.', 'bye', 'Okay, thanks, bye!', "That's all for now.", "No, that's it. Thanks.", 'Thank you, good night.', "Alright, we're done.", 'Talk to you later, Claude.', 'Thanks, that will be all.', 'See you later', 'End the conversation.'])
	assert.ok(CLOSING.test(t), `should close: ${t}`);
for (const t of ['Thanks.', 'Okay.', 'No.', 'Say goodbye in French.', 'Is that all the disks?', "That's it, now restart the service.", 'Bye the way, check the NAS.', 'Good night mode on the lights please', 'Stop.'])
	assert.ok(!CLOSING.test(t), `should not close: ${t}`);
console.log('voice.test: ok');

// Claude hearing itself (echoOf): a transcript that is what Claude just said, give or take speech-to-text slips, is dropped
{
	const at = Date.now(), W = (t, ago = 2000) => ({ at: at - ago, words: t.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(' ') });
	const log = [W('The pool is at seventy two percent and all three drives are healthy.', 6000), W('Anything else you would like me to check?', 2000)];
	assert.equal(echoOf('The pool is at seventy two percent and all three drives are healthy', log, at), true);
	assert.equal(echoOf('the pool is at 72 percent and all three drives are healthy', log, at), true); // "seventy two" heard as a number
	assert.equal(echoOf('pool is at seventy two percent and all three', log, at), true); // starts late, ends early
	assert.equal(echoOf('the pool is it 72 percent and all free drives are healthy', log, at), true); // slips
	assert.equal(echoOf('anything else you would like me to check', log, at), true);
	assert.equal(echoOf('stop', log, at), false); // too short to say anything about
	assert.equal(echoOf('yes please do', log, at), false);
	assert.equal(echoOf('what is the pool doing right now', log, at), false); // shares words, is a request
	assert.equal(echoOf('are all three drives healthy', log, at), false); // a question about the same thing, other word order
	assert.equal(echoOf('yes that is a good idea', log, at), false);
	assert.equal(echoOf('The pool is at seventy two percent and all three drives are healthy.', log, at + 200_000), false); // long ago: he may be repeating it
	assert.equal(echoOf('The pool is at seventy two percent and all three drives are healthy.', [], at), false);
}
console.log('echoOf ok');

// build restart / stream reconnect: a page's minEpoch (the highest it has seen) must never exceed a new listener's epochs
{
	const { Voice } = await import('../lib/voice.mjs');
	const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
	const mkVoice = () => { const v = new Voice({ chat: {}, store: {}, file: join(mkdtempSync(join(tmpdir(), 'vep-')), 'voice.json'), account: 'personal', projects: () => [] }); v.tts = async () => Buffer.from('x'); return v; };
	const mkView = () => ({ id: 's', taps: new Set(), status: () => ({ state: 'idle', bgTasks: [] }), live: null });
	const attach = (voice, view) => { const evs = []; const stop = voice.listen(view, (e) => evs.push(e), { embedded: true }); return { evs, stop }; };
	// the old server: a conversation where he talked over Claude many times
	const old = mkVoice(), ov = mkView(), o = attach(old, ov);
	for (let i = 0; i < 5; i++) ov.speakers.forEach((sp) => sp.cut());
	const highest = Math.max(...[...ov.speakers].map((sp) => sp.epoch));
	// "restart": a fresh Voice and view, the old page reconnects by itself with its minEpoch = highest
	await new Promise((r) => setTimeout(r, 50));
	const fresh = mkVoice(), fv = mkView(), n = attach(fresh, fv);
	const hello = n.evs.find((e) => e.t === 'hello');
	assert.ok(hello && hello.epoch > highest, 'hello carries an epoch above anything the old server sent');
	[...fv.taps][0]({ t: 'delta', kind: 'text', text: 'Hello there, this is a spoken sentence.' }); [...fv.taps][0]({ t: 'result' });
	await new Promise((r) => setTimeout(r, 20));
	const audio = n.evs.filter((e) => e.t === 'audio');
	assert.ok(audio.length && audio.every((a) => a.epoch >= highest), 'old page (minEpoch = highest) still plays audio after a restart');
	// a second page on the same conversation shares the epoch, and a reconnect of the same page never starts lower
	const n2 = attach(fresh, fv); fv.speakers.forEach((sp) => sp.cut());
	assert.ok(n2.evs.find((e) => e.t === 'hello').epoch >= hello.epoch);
	// two listeners attached 50 ms apart share one epoch: after hear() answers, audio on BOTH is >= what it returned
	{
		const w = mkVoice(), wv = mkView(), a = attach(w, wv); await new Promise((r) => setTimeout(r, 50)); const b = attach(w, wv);
		assert.equal(a.evs.find((e) => e.t === 'hello').epoch, b.evs.find((e) => e.t === 'hello').epoch, 'both hellos carry one epoch');
		wv.speakers.forEach((sp) => sp.cut()); const returned = Math.max(...[...wv.speakers].map((sp) => sp.epoch));
		assert.equal(new Set([...wv.speakers].map((sp) => sp.epoch)).size, 1, 'listeners share the epoch after a cut');
		for (const t of wv.taps) { t({ t: 'delta', kind: 'text', text: 'Hello there, this is a spoken sentence.' }); t({ t: 'result' }); }
		await new Promise((r) => setTimeout(r, 20));
		for (const x of [a, b]) { const au = x.evs.filter((e) => e.t === 'audio'); assert.ok(au.length && au.every((e) => e.epoch >= returned), 'audio reaches every listener at the shared epoch'); }
		a.stop(); b.stop();
	}
	n.stop(); n2.stop(); o.stop();
	const again = attach(fresh, fv).evs.find((e) => e.t === 'hello').epoch;
	assert.ok(again > hello.epoch, 'a reconnect after cuts starts above where the page was');
	console.log('voice.test: epoch across restart ok');
}

{ // the Shortcut gate (architecture review, 2026-11-25)
	const { shortcutGate } = await import('../lib/voice.mjs');
	const lan = { local: false, ok: true }, local = { local: true, ok: true };
	assert.equal(shortcutGate('/api/voice/ask', lan, false), 401);
	assert.equal(shortcutGate('/api/voice/more', lan, false), 401);
	assert.equal(shortcutGate('/api/voice/ask', lan, true), 0);
	assert.equal(shortcutGate('/api/voice/ask', local, false), 0);
	assert.equal(shortcutGate('/api/sessions', lan, false), 0);
}

// OpenAI speech was removed 2026-11-27: a saved voice.json that chose it is cleaned once at load, the rest stays
{
	const { cleanOpenai } = await import('../lib/voice.mjs');
	const cfg = { token: 't', voice: 'af_heart', speed: 1.25, engine: 'openai', openaiVoice: 'marin', openaiTone: 'custom', openaiToneText: 'slow' };
	assert.equal(cleanOpenai(cfg), true);
	assert.deepEqual(cfg, { token: 't', voice: 'af_heart', speed: 1.25 });
	assert.equal(cleanOpenai(cfg), false);
	assert.equal(cleanOpenai({ engine: 'local', voice: 'x' }), false);
	assert.equal(cleanOpenai({ engine: 'local', openaiVoice: 'marin' }), true);
	const { Voice } = await import('../lib/voice.mjs');
	const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
	const file = join(mkdtempSync(join(tmpdir(), 'vclean-')), 'voice.json');
	writeFileSync(file, JSON.stringify({ token: 'tok', voice: 'am_adam', speed: 1.5, engine: 'openai', openaiVoice: 'cedar', openaiTone: 'warm', openaiToneText: 'x' }));
	const v = new Voice({ chat: {}, store: {}, file, account: 'personal', projects: () => [] });
	assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { token: 'tok', voice: 'am_adam', speed: 1.5 });
	assert.equal(v.speed, 1.5); assert.equal(v.token, 'tok');
	writeFileSync(file, JSON.stringify({ token: 'tok', voice: 'am_adam', speed: 1.5, engine: 'local', openaiTone: 'warm' }));
	new Voice({ chat: {}, store: {}, file, account: 'personal', projects: () => [] });
	assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { token: 'tok', voice: 'am_adam', speed: 1.5 });
}
