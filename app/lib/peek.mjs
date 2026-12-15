/* A chat's preview for the Quick thought search's long press (Ben, 2026-12-13: "should also allow for previewing chat, by long pressing in
   quick thought search"; js/quick-find.js, GET /api/find/peek/:id in routes/search.mjs). What the card shows of one chat without opening it:
   the last message to it and Claude's last reply (trimmed), whether that message was his or build's own (a "not from Ben" row: lib/injected-tag
   injTag), the question it is waiting on, and its kept summary. Every text goes through redactText (lib/secret-scan.mjs) before it leaves.
   The transcript is read from its end, async, at most PEEK_BYTES (the request path stays off sync I/O). */
import fs from 'node:fs/promises';
import { redactText } from './secret-scan.mjs';
import { stripReminders } from './reminders.mjs';
import { injTag } from './injected-tag.mjs';
import { injected, previewLine } from '../public/js/injected.js';

const PEEK_BYTES = 256 << 10, TRIM = 420;
// masked first, then shortened (review, 2026-12-13: shortening first could cut a key below the scanner's minimum and let its start out);
// a cut never splits a [redacted] marker
const clip = (s, n = TRIM) => { if (s.length <= n) return s; let c = s.slice(0, n - 1); const k = c.lastIndexOf('['); if (k >= 0 && '[redacted]'.startsWith(c.slice(k)) && c.length - k < 10) c = c.slice(0, k); return c.trimEnd() + '…'; };
export const clean = (s, n = TRIM) => clip(redactText(String(s || '').replace(/\n{3,}/g, '\n\n').trim()), n);

// the last user message and the last assistant reply in a transcript's tail: { user: { text, src?, at }, reply: { text, at } } (each may be null)
export async function lastTurns(file, inj = null) {
	const out = { user: null, reply: null };
	if (!file) return out;
	let fh; try { fh = await fs.open(file, 'r'); } catch { return out; }
	try {
		const { size } = await fh.stat(), len = Math.min(size, PEEK_BYTES), buf = Buffer.alloc(len);
		await fh.read(buf, 0, len, size - len);
		const lines = buf.toString('utf8').split('\n'); if (len < size) lines.shift(); // the first line is cut
		for (let i = lines.length - 1; i >= 0 && !(out.user && out.reply); i--) {
			if (!lines[i].includes('"message"')) continue;
			let m; try { m = JSON.parse(lines[i]); } catch { continue; }
			if (m.isSidechain || m.isMeta || m.isCompactSummary) continue;
			const c = m.message?.content, at = Date.parse(m.timestamp) || null;
			if (m.type === 'assistant' && !out.reply && Array.isArray(c)) {
				const t = c.filter((b) => b.type === 'text' && b.text?.trim()).map((b) => b.text).join('\n\n');
				if (t) out.reply = { text: clean(t), at };
			}
			if (m.type === 'user' && !out.user) {
				const t = typeof c === 'string' ? stripReminders(c) : Array.isArray(c) && !c.some((b) => b.type === 'tool_result') ? c.map((b) => (b.type === 'text' ? stripReminders(b.text) : '')).filter(Boolean).join('\n') : '';
				if (!t || /^<(command|local-command|system-reminder|task-notification)/.test(t.trim())) continue;
				const tag = injTag(inj, m.uuid, t), inj1 = tag.src ? injected(t, tag.src, tag.srcChats) : null;
				out.user = inj1 ? { text: clean(previewLine(inj1), 300), src: tag.src, at } : { text: clean(t), at };
			}
		}
		return out;
	} catch { return out; } finally { await fh.close().catch(() => {}); }
}

// the open question cards of a chat (store meta `asks`): their first question, masked
export function openQuestion(asks) {
	for (const a of Object.values(asks || {})) if (a?.state === 'open') { const q = a.questions?.[0]; const t = q?.question || q?.header; if (t) return clean(t, 240); }
	return null;
}
