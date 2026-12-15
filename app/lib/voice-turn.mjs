// End-of-turn check (2026-12-05, Ben: "ok let's use smart turn"; docs/features/voice-and-conversation.md "End of turn: Smart Turn").
// voice-svc's Smart Turn model on a clip that ends in a pause → 0..1, how likely he has finished. Fast (~35 ms; voice-svc runs it outside
// the Whisper lock). null = voice-svc down, no model loaded (503) or a bad answer: the voice page then waits out the pause as before.
import { SVC } from './voice.mjs';

export async function endCheck(buf) {
	try {
		const r = await fetch(`${SVC}/turn`, { method: 'POST', body: buf, signal: AbortSignal.timeout(3000) });
		const j = r.ok ? await r.json() : null;
		return typeof j?.turn === 'number' && j.turn >= 0 && j.turn <= 1 ? j.turn : null;
	} catch { return null; }
}
