// The voice stream forwards the thinking stream's pace for the page's thinking grains (2026-12-08, lib/voice.mjs listen, t: 'think'):
// Claude Code's running token estimate as it comes, the main agent's thinking TEXT gathered for 120 ms (capped, never spoken), a
// subagent's thinking as a pace only ({sub: 1, chars}, own timer, no text), and nothing sent after the stream closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const { Voice } = await import('../lib/voice.mjs');
const mk = () => {
	const voice = new Voice({ chat: {}, store: {}, file: join(mkdtempSync(join(tmpdir(), 'vth-')), 'voice.json'), account: 'personal', projects: () => [] });
	voice.tts = async () => Buffer.from('x');
	const view = { id: 's', taps: new Set(), status: () => ({ state: 'running', bgTasks: [] }), live: null };
	const evs = [], stop = voice.listen(view, (e) => evs.push(e), { embedded: true });
	return { evs, stop, tap: (e) => [...view.taps][0](e) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test('thinking tokens go out at once as {t: think, tokens}', () => {
	const { evs, stop, tap } = mk();
	tap({ t: 'thinking_tokens', tokens: 120 }); tap({ t: 'thinking_tokens', tokens: 120 }); tap({ t: 'thinking_tokens', tokens: 180 }); // the repeat is not sent
	assert.deepEqual(evs.filter((e) => e.t === 'think'), [{ t: 'think', tokens: 120 }, { t: 'think', tokens: 180 }]);
	stop();
});
test('thinking text goes out as {t: think, text} gathered per 120 ms, capped; never spoken', async () => {
	const { evs, stop, tap } = mk();
	tap({ t: 'delta', kind: 'thinking', text: 'Let me think. ' }); tap({ t: 'delta', kind: 'thinking', text: 'Then act.' });
	assert.equal(evs.filter((e) => e.t === 'think').length, 0, 'not at once');
	await sleep(200);
	assert.deepEqual(evs.filter((e) => e.t === 'think'), [{ t: 'think', text: 'Let me think. Then act.' }]);
	tap({ t: 'delta', kind: 'thinking', text: 'x'.repeat(900) }); await sleep(200);
	assert.equal(evs.filter((e) => e.t === 'think').at(-1).text.length, 400, 'a frame is capped at 400 characters');
	assert.equal(evs.filter((e) => e.t === 'delta' || e.t === 'audio').length, 0, 'thinking is never spoken (no words delta, no audio)');
	stop();
});
test('a subagent’s thinking is only a pace ({t: think, sub: 1, chars}), on its own timer, never its text', async () => {
	const { evs, stop, tap } = mk();
	tap({ t: 'sub_think', chars: 30, parent: 'tool1', parents: 1 }); tap({ t: 'sub_think', chars: 12, parent: 'tool1', parents: 2 }); tap({ t: 'delta', kind: 'thinking', text: 'secret words', parent: 'tool1' }); // a subagent's raw text delta is never forwarded (chat.mjs does not emit it)
	tap({ t: 'delta', kind: 'thinking', text: 'main words' });
	await sleep(250);
	const th = evs.filter((e) => e.t === 'think');
	assert.deepEqual(th.find((e) => e.sub), { t: 'think', sub: 1, subCount: 2, chars: 42 }); // the most subagents seen thinking together in the window
	assert.deepEqual(th.find((e) => !e.sub), { t: 'think', text: 'main words' });
	assert.ok(!JSON.stringify(evs).includes('secret'), 'a subagent’s text is not forwarded');
	assert.equal(evs.filter((e) => e.t === 'delta').length, 0);
	stop();
});
test('nothing is sent after the stream closed', async () => {
	const { evs, stop, tap } = mk();
	tap({ t: 'delta', kind: 'thinking', text: 'abcd' }); tap({ t: 'sub_think', chars: 9, parent: 'x' }); stop();
	await sleep(250);
	assert.equal(evs.filter((e) => e.t === 'think').length, 0);
});
