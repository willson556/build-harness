// Voice.ask() (the Siri Shortcut): a slow turn answers "still working" at the deadline and its reply goes out through the push hook
// (setVoicePush: the notification router in the server) when the turn ends; a fast turn answers in full and leaves no deadline timer behind
// (commit 648ee05, reviewed 2026-11-25). The hook is a recorder here, so no push of any kind is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';

const T = mkdtempSync(join(tmpdir(), 'voice-ask-')), pushes = [];
delete process.env.VOICE_NOTIFY; process.env.VOICE_ASK_DEADLINE_MS = '150';
const { Voice, setVoicePush } = await import('../lib/voice.mjs'); setVoicePush((args) => { pushes.push(args); });
test.after(() => rmSync(T, { recursive: true, force: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rig(answerAfter, text) {
	const taps = new Set();
	const view = { id: 'sess-1', taps, speakers: new Set(), live: { working: false, interrupt: async () => {}, bgTasks: [] }, status: () => ({ state: 'idle', bgTasks: [] }) };
	const chat = {
		view: async () => view, create: async () => view,
		message: async () => { setTimeout(() => { for (const t of [...taps]) { t({ t: 'delta', kind: 'text', text }); t({ t: 'result' }); } }, answerAfter); return {}; },
	};
	const voice = new Voice({ chat, store: { session: () => ({ convo: true }), upsertSession() {} }, file: join(T, `voice-${answerAfter}.json`), account: 'personal', projects: () => [] });
	voice.cfg.lastId = 'sess-1'; voice.cfg.lastAt = Date.now();
	return voice;
}
const timeouts = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;

test('a fast turn answers in full and clears the deadline timer', async () => {
	const voice = rig(10, 'It is three o clock.');
	const before = timeouts(), r = await voice.ask('what time is it'), after = timeouts();
	assert.equal(r.done, true); assert.match(r.reply, /three o clock/);
	assert.ok(after <= before, `no deadline timer left behind (${before} before, ${after} after)`);
	await sleep(250); assert.deepEqual(pushes, [], 'a full answer sends no notification');
});

test('a slow turn says it is still working at the deadline, then sends the answer through the push hook', async () => {
	const voice = rig(400, 'The build finished.');
	const t0 = Date.now(), r = await voice.ask('is the build done');
	assert.equal(r.done, false); assert.match(r.reply, /^Still working on it/);
	assert.ok(Date.now() - t0 < 380, 'answered at the deadline, not when the turn ended');
	assert.deepEqual(pushes, [], 'nothing sent before the turn ends');
	for (let i = 0; i < 40 && !pushes.length; i++) await sleep(50);
	assert.equal(pushes.length, 1); assert.deepEqual([pushes[0][0], pushes[0][1], pushes[0][4]], ['-t', 'Claude answered', 'The build finished.']);
});
