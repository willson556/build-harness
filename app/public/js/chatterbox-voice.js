// Chatterbox voices in the two places that set the voice (voice.json): App Settings -> Voice (js/settings.js) and the /voice/ page's
// settings sheet (voice/voice.js, a classic script that loads this with import()). Both call the same three things:
//   loadCatalog()                       GET /api/voice/chatterbox -> the service's catalog, or null (old service / down: no extras)
//   fillVoiceSelect(sel, list, cur, cat) the voice <select>, grouped "Pocket" / "Chatterbox", readable names
//   chatterboxPanel({ voice, knobs, cat, save, changed, ask, say })  the knobs for a Chatterbox voice, Add a voice, Delete
// Catalog shape (voice-core): presets [{ name, label, source: builtin|seed|custom, deletable }], knobs [{ key, label, min, max, step,
// default, help }], tags [], limits { min_s, max_s }. Knob ranges and labels always come from it, never from here.
// Plain DOM so the classic /voice/ page can use it too (no core.js, no icons); it adds its own small stylesheet the first time a panel is
// built. Nothing runs at load.
export const MIN_S = 5, MAX_S = 30, MAX_BYTES = 25 << 20;
export const READ_ALOUD = 'Read this aloud at a normal pace: “It was a quiet morning, and the kettle had only just started to sing. I stood by the window with my coffee, watching the street wake up, and thought about everything I wanted to get done before lunch.”';

export async function loadCatalog() {
	try { const r = await fetch('/api/voice/chatterbox'); if (!r.ok) return null; const j = await r.json(); return j?.ok && Array.isArray(j.presets) ? j : null; } catch { return null; }
}
const title = (s) => s.split(/[_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
// Kokoro names: af_heart = American female "Heart", bm_george = British male "George"; others just tidied
export const pocketName = (v) => (/^[ab][fm]_/.test(v) ? `${v.slice(3, 4).toUpperCase()}${v.slice(4)} (${v[0] === 'a' ? 'US' : 'UK'}, ${v[1] === 'f' ? 'female' : 'male'})` : title(v));
export const isChatterbox = (v) => v === 'chatterbox' || String(v || '').startsWith('chatterbox:');
export function chatterboxLabel(name, cat) {
	const p = cat?.presets?.find((x) => x.name === name);
	return p ? `Chatterbox · ${p.label}${p.calls === false ? ' · private' : ''}` : name; // no catalog: the raw name; private = cloned from a recording, build voice only (calls never use it)
}
export function fillVoiceSelect(sel, list, cur, cat) {
	const opt = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; o.selected = value === cur; return o; };
	const pocket = list.filter((v) => !isChatterbox(v)), cb = list.filter(isChatterbox);
	const group = (label, items) => { const g = document.createElement('optgroup'); g.label = label; g.append(...items); return g; };
	if (!cb.length) { sel.replaceChildren(...pocket.map((v) => opt(v, pocketName(v)))); return; }
	// the catalog's own order for the presets (default, seeds, then yours); names it does not list keep the service's order
	const rank = (n) => { const i = cat?.presets?.findIndex((x) => x.name === n) ?? -1; return i < 0 ? 999 : i; };
	cb.sort((a, b) => rank(a) - rank(b));
	sel.replaceChildren(...(pocket.length ? [group('Pocket', pocket.map((v) => opt(v, pocketName(v))))] : []), group('Chatterbox', cb.map((v) => opt(v, chatterboxLabel(v, cat).replace(/^Chatterbox · /, '')))));
}

let styled = false;
const css = `.cbx{margin:10px 0;padding:10px 12px;border:1px solid var(--line,#ddd);border-radius:12px;background:var(--surface,transparent)}
.cbx h4{margin:0 0 6px;font-size:14px;font-weight:650}.cbx .cbx-sub{color:var(--muted,#777);font-size:13px;margin:4px 0;line-height:1.4}
.cbx .cbx-row{display:flex;align-items:center;gap:10px;margin:8px 0;flex-wrap:wrap}.cbx .cbx-row label{flex:0 0 9em;font-size:14px}
.cbx input[type=range]{flex:1;min-width:120px;accent-color:var(--accent,#b5532f);min-height:44px}
.cbx .cbx-sub.cbx-help{margin-top:-4px}.cbx .cbx-add-sum{cursor:pointer;font-weight:600;font-size:14px;min-height:44px;display:flex;align-items:center}
.cbx output{min-width:3.2em;text-align:right;font-variant-numeric:tabular-nums;font-size:14px}
.cbx button.cbx-btn{border:1px solid var(--line,#ddd);background:var(--surface,#fff);color:inherit;border-radius:10px;padding:8px 14px;min-height:40px;font:inherit;font-size:14px;font-weight:650;cursor:pointer}
.cbx button.cbx-btn.go{background:var(--accent,#b5532f);border-color:var(--accent,#b5532f);color:var(--accent-fg,#fff)}
.cbx button.cbx-btn.warn{color:var(--rec,#c8372d)}.cbx button.cbx-btn:disabled{opacity:.5;cursor:default}
.cbx input[type=text]{flex:1;min-width:140px;font:inherit;font-size:16px;color:inherit;background:var(--surface,#fff);border:1px solid var(--line,#ddd);border-radius:10px;padding:8px 10px}
.cbx .cbx-bad{color:var(--rec,#c8372d)}.cbx .cbx-read{font-style:italic;margin:6px 0}
.cbx label.cbx-consent{display:flex;gap:8px;align-items:flex-start;font-size:13.5px;margin:8px 0;flex:1 1 100%}.cbx label.cbx-consent input{margin-top:2px;width:20px;height:20px;flex:none;accent-color:var(--accent,#b5532f)}
@media(prefers-reduced-motion:no-preference){.cbx .cbx-wait{animation:cbxp 1.2s ease-in-out infinite}}@keyframes cbxp{50%{opacity:.5}}`;
function el(tag, attrs, ...kids) {
	const e = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v); }
	e.append(...kids.flat().filter((x) => x != null)); return e;
}
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const recMime = () => ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';

// voice: the selected voice name; knobs: voice.json's chatterboxKnobs; cat: the catalog.
// save(body): POST /api/voice/settings with that body, resolves the reply (rejects with an Error). changed(selectName?): the caller repaints
// (new voice list, selected voice). ask({title, body, ok, danger}) -> Promise<boolean>; say(text, bad). Returns the panel element, or null
// when the voice is not a Chatterbox one and there is no catalog.
export function chatterboxPanel({ voice, knobs = {}, cat, save, changed, ask, say }) {
	if (!cat) return null;
	if (!styled) { styled = true; document.head.append(el('style', { id: 'cbx-style' }, css)); }
	const box = el('div', { class: 'cbx', id: 'cbx-panel' });
	const cur = cat.presets.find((p) => p.name === voice), mine = isChatterbox(voice);
	if (mine) box.append(knobBlock(), cur?.deletable ? el('div', { class: 'cbx-row' }, el('button', { class: 'cbx-btn warn', type: 'button', id: 'cbx-delete', onclick: del }, `Delete “${cur.label}”`)) : null);
	box.append(addBlock());
	return box; // box.dispose(): stops a recording in progress (the callers call it before they repaint)

	function knobBlock() {
		const now = { ...knobs }, rows = [], bits = [];
		const put = (k) => save({ chatterboxKnobs: { ...now } }).catch((e) => say(e.message, true));
		for (const k of cat.knobs || []) {
			const v = Number.isFinite(now[k.key]) ? now[k.key] : k.default, id = `cbx-k-${k.key}`;
			const out = el('output', { for: id }), inp = el('input', { type: 'range', id, min: k.min, max: k.max, step: k.step, value: v, 'aria-label': k.label, title: k.help || '' });
			const show = () => { out.textContent = String(Math.round(Number(inp.value) * 100) / 100); };
			inp.addEventListener('input', show); show();
			inp.addEventListener('change', () => { const x = Number(inp.value); if (Math.abs(x - k.default) < 1e-9) delete now[k.key]; else now[k.key] = x; put(k.key); }); // at its default a knob is left out
			rows.push({ k, inp, show });
			bits.push(el('div', { class: 'cbx-row' }, el('label', { for: id }, k.label), inp, out), k.help ? el('div', { class: 'cbx-sub cbx-help' }, k.help) : null);
		}
		const reset = el('button', { class: 'cbx-btn', type: 'button', id: 'cbx-reset', onclick: () => { for (const k of Object.keys(now)) delete now[k]; for (const r of rows) { r.inp.value = r.k.default; r.show(); } save({ chatterboxKnobs: {} }).then(() => say('Voice knobs back to their defaults.'), (e) => say(e.message, true)); } }, 'Reset to defaults');
		return el('div', null, el('h4', null, 'Voice knobs'), ...bits, el('div', { class: 'cbx-row' }, reset),
			cat.tags?.length ? el('div', { class: 'cbx-sub' }, `Chatterbox understands tags in the text, such as ${cat.tags.slice(0, 3).join(' ')}.`) : null);
	}

	async function del() {
		if (!cur?.deletable || !await ask({ title: `Delete the voice “${cur.label}”?`, body: 'The recording’s voice is removed from the speech service. Adding it again needs a new recording.', ok: 'Delete', danger: true })) return;
		try { const r = await fetch(`/api/voice/chatterbox/${encodeURIComponent(cur.name.replace(/^chatterbox:/, ''))}`, { method: 'DELETE' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Could not delete (${r.status}).`); say(`Deleted “${cur.label}”.`); changed(); }
		catch (e) { say(e.message, true); }
	}

	function addBlock() {
		const lim = cat.limits || {}, minS = lim.min_s || MIN_S, maxS = lim.max_s || MAX_S, maxBytes = lim.max_bytes || MAX_BYTES;
		const det = el('details', { id: 'cbx-add' }, el('summary', { class: 'cbx-add-sum' }, 'Add a voice from a recording'));
		let blob = null, secs = 0, timer = 0, rec = null, stream = null;
		const name = el('input', { type: 'text', id: 'cbx-name', maxlength: 40, placeholder: 'Name, e.g. Ben', 'aria-label': 'Voice name' });
		const ok = el('input', { type: 'checkbox', id: 'cbx-consent' });
		const status = el('div', { class: 'cbx-sub', role: 'status', id: 'cbx-status' });
		const recBtn = el('button', { class: 'cbx-btn', type: 'button', id: 'cbx-rec', onclick: toggle }, 'Record');
		const file = el('input', { type: 'file', accept: 'audio/*,video/webm,.m4a,.mp3,.wav,.ogg,.webm', hidden: true, id: 'cbx-file' });
		const pick = el('button', { class: 'cbx-btn', type: 'button', onclick: () => file.click() }, 'Upload a file');
		const go = el('button', { class: 'cbx-btn go', type: 'button', id: 'cbx-go', onclick: upload }, 'Add this voice');
		const refresh = () => { go.disabled = !(blob && ok.checked && name.value.trim()); };
		for (const e of [ok, name]) e.addEventListener('input', refresh); ok.addEventListener('change', refresh);
		const have = (b, secsKnown, label) => { blob = b; status.className = 'cbx-sub'; status.textContent = label || (secsKnown ? `Recorded ${fmt(secsKnown)}.` : `${(b.size / 1048576).toFixed(1)} MB ready.`); refresh(); };
		file.addEventListener('change', () => { const f = file.files[0]; file.value = ''; if (!f) return; if (f.size > maxBytes) { status.className = 'cbx-sub cbx-bad'; status.textContent = `That file is too big (${Math.round(maxBytes / 1048576)} MB at most).`; return; } have(f, 0, `${f.name} (${(f.size / 1048576).toFixed(1)} MB) ready. It needs to be ${minS} to ${maxS} seconds.`); });
		async function toggle() {
			if (rec) { stop(); return; }
			if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { status.className = 'cbx-sub cbx-bad'; status.textContent = 'This browser cannot record here. Upload a file instead.'; return; }
			try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } }); } catch (e) { status.className = 'cbx-sub cbx-bad'; status.textContent = e.name === 'NotAllowedError' ? 'The microphone is blocked for this page. Allow it in the browser settings, then try again.' : 'Could not open the microphone.'; return; }
			const mime = recMime(), parts = []; rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
			rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
			rec.onstop = () => { clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); stream = null; const r = rec; rec = null; recBtn.textContent = 'Record again'; const b = new Blob(parts, { type: r.mimeType || mime || 'audio/webm' });
				if (secs < minS) { blob = null; status.className = 'cbx-sub cbx-bad'; status.textContent = `That was ${fmt(secs)}; it needs at least ${minS} seconds. Try again.`; refresh(); } else have(b, secs); };
			secs = 0; blob = null; refresh(); const t0 = Date.now(); rec.start(); recBtn.textContent = 'Stop'; status.className = 'cbx-sub'; status.textContent = `Recording 0:00 of ${fmt(maxS)} …`;
			timer = setInterval(() => { secs = Math.min(maxS, Math.floor((Date.now() - t0) / 1000)); status.textContent = `Recording ${fmt(secs)} of ${fmt(maxS)} …`; if ((Date.now() - t0) / 1000 >= maxS) stop(); }, 250);
		}
		const stop = () => { try { rec?.stop(); } catch {} };
		box.dispose = () => { clearInterval(timer); stop(); stream?.getTracks().forEach((t) => t.stop()); };
		async function upload() {
			if (!blob || go.disabled) return; const label = name.value.trim(); if (!label) return;
			for (const e of [go, recBtn, pick, name, ok]) e.disabled = true;
			const t0 = Date.now(), tick = setInterval(() => { status.textContent = `Learning the voice… ${Math.round((Date.now() - t0) / 1000)} s (it can take up to a minute)`; }, 1000);
			status.className = 'cbx-sub cbx-wait'; status.textContent = 'Learning the voice… (it can take up to a minute)';
			try {
				const r = await fetch(`/api/voice/chatterbox?label=${encodeURIComponent(label)}`, { method: 'POST', headers: { 'content-type': blob.type || 'application/octet-stream' }, body: blob });
				const j = await r.json().catch(() => ({})); if (!r.ok || !j.preset) throw new Error(j.error || `The speech service could not add that voice (${r.status}).`);
				try { await save({ voice: j.preset.name }); say(`Added “${j.preset.label}” and selected it.`); } catch { say(`Added “${j.preset.label}”, but could not select it: pick it in the list.`, true); }
				changed(j.preset.name); // added either way: repaint with it in the list (a retry would only hit "already exists")
			} catch (e) { status.className = 'cbx-sub cbx-bad'; status.textContent = e.message; for (const x of [recBtn, pick, name, ok]) x.disabled = false; refresh(); }
			finally { clearInterval(tick); }
		}
		det.append(el('div', { class: 'cbx-sub' }, `Record ${minS} to ${maxS} seconds (about 15 is plenty) in a quiet room, or upload a file. For a recording, read this aloud:`), el('div', { class: 'cbx-sub cbx-read' }, READ_ALOUD),
			el('div', { class: 'cbx-row' }, recBtn, pick, file), status,
			el('div', { class: 'cbx-row' }, name),
			el('label', { class: 'cbx-consent' }, ok, 'Only your own voice, or someone who agreed to have their voice cloned.'),
			el('div', { class: 'cbx-row' }, go));
		refresh(); return det;
	}
}
