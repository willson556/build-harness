// The Siri Shortcut's ask() joins a running turn instead of interrupting it (architecture review, 2026-11-25)
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { Voice } from '../lib/voice.mjs';

let interrupted = 0, sent = null;
const taps = new Set();
const view = { id: 's', taps, speakers: new Set(), live: { working: true, interrupt: async () => { interrupted++; }, bgTasks: [] }, status: () => ({ state: 'working', bgTasks: [] }) };
const chat = {
	view: async () => view,
	message: async (v, m) => { sent = m; setTimeout(() => { for (const t of [...taps]) { t({ t: 'delta', kind: 'text', text: 'It is three o clock.' }); t({ t: 'result' }); } }, 10); return {}; },
	create: async () => view,
};
const voice = new Voice({ chat, store: { session: () => ({ convo: true }), upsertSession() {} }, file: join(mkdtempSync(join(tmpdir(), 'vsc-')), 'voice.json'), account: 'personal', projects: () => [] });
voice.cfg.lastId = 's'; voice.cfg.lastAt = Date.now();
const r = await voice.ask('what time is it');
assert.equal(interrupted, 0, 'a question does not interrupt the running turn');
assert.equal(sent.when, 'now', 'delivered into the running turn');
assert.match(r.reply, /three o clock/);
// the stop word still interrupts
await voice.ask('stop');
assert.equal(interrupted, 1, 'only the stop word interrupts');
console.log('voice-shortcut ok');
