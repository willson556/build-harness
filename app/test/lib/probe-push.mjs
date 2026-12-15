// Fires one push through the board's sender (`board`) or the voice page's "Claude answered" push (`voice`); see envprobe.mjs.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const which = process.argv[2];
const D = mkdtempSync(path.join(os.tmpdir(), 'probe-push-'));
if (which === 'board') {
	const { Board } = await import('../../lib/board.mjs');
	const b = new Board({ chat: { views: new Map(), working: () => 0, store: { session: () => ({}) } }, dataDir: D, projects: () => [], origin: 'https://b' });
	b.send(['-t', 'board probe', 'body']);
} else {
	const { Voice } = await import('../../lib/voice.mjs');
	const voice = new Voice({ chat: {}, store: {}, file: path.join(D, 'voice.json'), account: 'personal' });
	const v = { id: '11111111-2222-3333-4444-555555555555', speakers: new Set(), taps: new Set(), live: { working: true, bgTasks: [] } };
	voice.away(v);
	for (const tap of [...v.taps]) { tap({ t: 'assistant', blocks: [{ type: 'text', text: 'The probe is done.' }] }); tap({ t: 'result' }); }
}
setTimeout(() => { rmSync(D, { recursive: true, force: true }); process.exit(0); }, 300);
