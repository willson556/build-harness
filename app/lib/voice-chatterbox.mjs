// Chatterbox voices, knobs and custom voices (build's side; the speech service is voice-core's voice-svc, same URL as Pocket).
//   - knobs: voice.json `chatterboxKnobs` { temperature?, top_p?, repetition_penalty? } (numbers; a key left out = the service default).
//     They ride on every /tts and /tts/stream request whose voice is `chatterbox` or `chatterbox:<slug>` and are left off for any other voice.
//   - catalog / add / delete: thin forwards to the service's GET /voices/chatterbox, POST /voices/chatterbox?label=, DELETE /voices/chatterbox/<slug>.
//     A 404 on the catalog means an old service (the page then hides the Chatterbox extras): { ok: false }.
// All async; nothing runs at load.
import { HttpError } from './http.mjs';

// sanity limits only: the service's catalog ranges win (the page's sliders use them, and the service clamps again)
const LIMITS = { temperature: [0.05, 2], top_p: [0.05, 1], repetition_penalty: [1, 3] };
export const isChatterbox = (v) => v === 'chatterbox' || (typeof v === 'string' && v.startsWith('chatterbox:'));

// { key: number } for what the user set; throws HttpError(400) on an unknown key or a non-number. Values are clamped to LIMITS.
export function cleanKnobs(b) {
	if (b == null) return {};
	if (typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'chatterboxKnobs must be an object');
	const out = {};
	for (const [k, v] of Object.entries(b)) {
		const lim = LIMITS[k]; if (!lim) throw new HttpError(400, `unknown knob ${k}`);
		if (v == null) continue; // null = back to the default
		const x = Number(v); if (typeof v === 'boolean' || !Number.isFinite(x)) throw new HttpError(400, `${k} must be a number`);
		out[k] = Math.round(Math.min(lim[1], Math.max(lim[0], x)) * 1000) / 1000;
	}
	return out;
}
// the knobs a request for `voice` carries, or undefined (nothing to send)
export function knobsFor(cfg, voice) {
	if (!isChatterbox(voice)) return undefined;
	const k = cfg?.chatterboxKnobs; if (!k || typeof k !== 'object') return undefined;
	let out; try { out = cleanKnobs(k); } catch { return undefined; }
	return Object.keys(out).length ? out : undefined;
}

const down = () => Object.assign(new Error('The speech service is not running (voice-svc).'), { status: 503 });
// the service's own answer for a client error (400 bad clip, 403 seed, 404 gone, 409 duplicate or still being added, 413, 422); 502 for the rest
const status = (s) => ([400, 403, 404, 409, 413, 422].includes(s) ? s : s === 503 ? 503 : 502);
const detail = async (r, dflt) => { const j = await r.json().catch(() => ({})); return typeof j.detail === 'string' ? j.detail : dflt; };

export async function catalog(svc) {
	let r; try { r = await fetch(`${svc}/voices/chatterbox`, { signal: AbortSignal.timeout(4000) }); } catch { return { ok: false }; }
	if (!r.ok) return { ok: false };
	const j = await r.json().catch(() => null);
	return j && typeof j === 'object' ? { ...j, ok: true } : { ok: false };
}
// buf: the recording as it came (any container); the service decodes it, which takes up to a minute on the CPU
export async function addVoice(svc, label, buf) {
	let r; try { r = await fetch(`${svc}/voices/chatterbox?label=${encodeURIComponent(label)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: buf, signal: AbortSignal.timeout(90_000) }); } catch (e) { throw e?.name === 'TimeoutError' ? Object.assign(new Error('The speech service took too long to learn that voice.'), { status: 504 }) : down(); }
	if (r.ok) return r.json();
	throw new HttpError(status(r.status), await detail(r, 'The speech service could not add that voice.'));
}
export async function deleteVoice(svc, slug) {
	let r; try { r = await fetch(`${svc}/voices/chatterbox/${encodeURIComponent(slug)}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) }); } catch { throw down(); }
	if (r.ok) return r.json().catch(() => ({ ok: true }));
	throw new HttpError(status(r.status), await detail(r, 'The speech service could not delete that voice.'));
}
