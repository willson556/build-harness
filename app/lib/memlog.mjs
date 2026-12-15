// The memory log (Ben, 2026-11-19, from the memory audit: "Log recalls"): one JSON line per time a build chat touches memory, so
// how memory is actually used can be measured. Claude Code's own `system:memory_recall` events are not kept in transcripts (and
// have not been seen live yet), and in practice a chat uses a note by Reading it, so both are logged:
//   { at, session, cwd, account, chat: 'chat'|'convo'|'concierge', kind: 'recall'|'read'|'write', paths, mode?, denied? }
// File: DATA_DIR/memory-log.jsonl, rotated to .1 past 5 MB. A memory file = anything under <config>/projects/<folder>/memory/,
// or the shared notes (~/.config/claude-shared/CLAUDE.md).
import { appendFileSync, statSync, renameSync } from 'node:fs';
import fsp from 'node:fs/promises';

const MEM_RE = /\/projects\/[^/]+\/memory\/.+|\/claude-shared\/CLAUDE\.md$/;
export const isMemoryPath = (p) => typeof p === 'string' && p.startsWith('/') && MEM_RE.test(p);
export const MEMLOG_MAX = 5 * 1024 * 1024;

export class MemLog {
	constructor(file, { max = MEMLOG_MAX } = {}) { this.file = file || null; this.max = max; }
	add(rec) {
		if (!this.file) return;
		try {
			let size = 0; try { size = statSync(this.file).size; } catch {}
			if (size > this.max) renameSync(this.file, this.file + '.1');
			appendFileSync(this.file, JSON.stringify({ at: Date.now(), ...rec }) + '\n');
		} catch (e) { console.error('[memlog]', e.message); }
	}
	// the same from a request (the memory explorer's own changes): no sync IO, appends queued so lines never interleave
	addAsync(rec) {
		if (!this.file) return Promise.resolve();
		const line = JSON.stringify({ at: Date.now(), ...rec }) + '\n';
		this.q = (this.q || Promise.resolve()).then(async () => {
			let size = 0; try { size = (await fsp.stat(this.file)).size; } catch {}
			if (size > this.max) await fsp.rename(this.file, this.file + '.1');
			await fsp.appendFile(this.file, line);
		}).catch((e) => console.error('[memlog]', e.message));
		return this.q;
	}
}
