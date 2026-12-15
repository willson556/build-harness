/* Conversation mode in the transcript (task board, 2026-12-13: "show the spoken part and the display-only part distinctly in the
   transcript (the display-only part collapsed under a subtle 'Shown only' divider); highlight the sentence being spoken"; Ben, same
   day: "can we make the spoken part viewable in transcript via a disclosure button").
   - A reply that was spoken (it has a record, lib/voice-spoken.mjs) or that comes in while the chat is in conversation mode is drawn
     with its spoken part folded under a quiet "Spoken" line, collapsed (<details data-spoken>), and its shown-only parts
     (public/js/speech-split.js: after a "---" line, inside <display>, or what the fallback left out) drawn open as ordinary text
     (Ben, same day: "can we always have the shown only be shown and the spoken be hidden"; js/transcript.js build() takes layout()
     before md()). A reply that was spoken whole (nothing shown only) stays as it is.
   - Each spoken reply gets a button that opens the words exactly as they went to speech (numbers written out, paths named, build's
     own "The rest is in the chat." in italics), with what was not heard dimmed from the word playback stopped at: "Exact words"
     inside the Spoken fold, or "Spoken" under a reply spoken whole.
   - While the conversation bar plays a sentence (voice/voice.js posts 'voice-say'), that sentence is marked in an open panel and the
     reply's button and Spoken fold line light up.
   Records are fetched per chat (GET /api/voice/spoken) only when the chat is in conversation mode or a reply looks split (a divider
   line or a tag), never at page load. Nothing runs at load: initSpokenView(ctx) wires it. */
import { h, api, hooks } from '/js/core.js';
import { splitReply, hasAside, looksSplit } from '/js/speech-split.js';


export function initSpokenView({ S, convoOn }) {
	const REC = new Map(); // chat id -> { at, items: Map("uuid:block" -> record), loading }
	const key = (ref) => `${ref.uuid}:${ref.block || 0}`;
	const recOf = (sid, ref) => (ref?.uuid ? REC.get(sid)?.items.get(key(ref)) : null);
	const convoNow = () => { try { return Boolean(S.status && convoOn(S.status)); } catch { return false; } };
	let waiting = [], again = null; // waiting: { box, ref, text, sid } drawn before the chat's records came; again: one later look per chat
	function load(sid, force) {
		let c = REC.get(sid);
		if (c?.loading) return c.loading;
		// a chat with no records is not asked again for 10 minutes unless it is in conversation mode (a text chat that uses "---" as a rule)
		if (c && Date.now() - c.at < (force ? 1000 : c.items.size ? 4000 : 600_000)) { if (!c.soon) c.soon = setTimeout(() => { c.soon = 0; settle(sid); }, 0); return Promise.resolve(); } // after the reply being drawn is in the page
		c ||= { at: 0, items: new Map(), loading: null }; REC.set(sid, c);
		c.loading = api('GET', `/api/voice/spoken?session=${sid}`).then((r) => {
			c.items = new Map((r.items || []).map((x) => [key(x), x])); c.at = Date.now();
		}, () => { c.at = Date.now(); }).finally(() => { c.loading = null; settle(sid); });
		return c.loading;
	}
	// replies that waited for their chat's records: redrawn split if they were spoken; their Spoken button added
	function settle(sid) {
		const now = waiting.filter((w) => w.sid === sid); waiting = waiting.filter((w) => w.sid !== sid);
		for (const w of now) {
			if (!w.box.isConnected || !recOf(sid, w.ref)) continue;
			if (!w.box.querySelector(':scope > details[data-spoken]') && folds(splitReply(w.text)) && hooks.rebuildReply) {
				const fresh = hooks.rebuildReply(w.text, w.ref); Object.assign(fresh.dataset, w.box.dataset); fresh.className = w.box.className; w.box.replaceWith(fresh);
			} else addButton(w.box, w.ref, sid);
		}
		for (const p of document.querySelectorAll('#log .spokenpanel[data-sid="' + sid + '"]')) paintPanel(p); // a cut recorded since
	}
	// a split worth folding: something shown only, and a spoken part to fold (a reply that is all <display> is drawn as it is)
	const folds = (r) => hasAside(r) && r.segs.some((x) => x.kind === 'main' && x.text.trim());
	// the markdown to draw for a reply: its shown-only parts in folds, when it was (or is being) spoken; null leaves it as it is
	hooks.spokenLayout = (text, ref) => {
		const sid = S.current; if (!sid || !ref?.uuid || !text) return null;
		if (!recOf(sid, ref) && !convoNow()) return null;
		const r = splitReply(text); if (!folds(r)) return null;
		// Ben, 2026-12-13: "can we always have the shown only be shown and the spoken be hidden": the spoken part (already heard)
		// folds under "Spoken", the shown-only part is drawn open as ordinary text
		return r.segs.map((x) => (x.kind === 'main' && x.text.trim() ? `\n\n<details data-spoken><summary>Spoken</summary>\n\n${x.text.trim()}\n\n</details>\n\n` : x.text)).join('');
	};
	// every finished reply (js/transcript.js speakBtn): a Spoken button when it was spoken; else ask for the chat's records if worth it
	hooks.spokenReply = (box, ref, text) => {
		const sid = S.current; if (!sid || !ref?.uuid) return;
		if (recOf(sid, ref)) return addButton(box, ref, sid);
		const convo = convoNow(); if (!convo && !looksSplit(text)) return;
		waiting.push({ box, ref, text, sid }); if (waiting.length > 400) waiting.shift();
		load(sid, convo && REC.get(sid)?.at > 0); // in conversation mode a new reply's record is written as it ends: ask again
		// its last sentences may still be playing when it is drawn: one more look a little later, for all the chat's replies at once
		if (convo && !again) again = setTimeout(() => { again = null; if (waiting.some((w) => w.sid === sid)) load(sid, true); }, 2500);
	};
	function addButton(box, ref, sid) {
		if (box.querySelector(':scope > .spokenbtn')) return;
		const panel = h('div', { class: 'spokenpanel', hidden: true, 'data-sid': sid, 'data-key': key(ref), role: 'region', 'aria-label': 'What was spoken' });
		const btn = h('button', { class: 'spokenbtn', type: 'button', 'aria-expanded': 'false', title: 'What was read aloud', onclick: (e) => { e.stopPropagation(); const open = panel.hidden; panel.hidden = !open; btn.setAttribute('aria-expanded', String(open)); if (open) paintPanel(panel); } }, 'Spoken');
		const at = box.querySelector(':scope > details[data-spoken]'); // inside the (first) Spoken fold, after its text: "Exact words"
		if (at) { btn.textContent = 'Exact words'; btn.title = 'The words exactly as they were read aloud'; at.append(btn, panel); } else { const tail = box.querySelector(':scope > .speak, :scope > .mpin'); if (tail) { tail.before(btn); btn.after(panel); } else box.append(btn, panel); }
	}
	function paintPanel(p) {
		const rec = REC.get(p.dataset.sid)?.items.get(p.dataset.key); if (!rec) return;
		const cut = rec.cut, rescue = new Set(rec.rescue || []);
		const rows = rec.s.map((t, i) => {
			const cls = ['sent', rescue.has(i) ? 'by-build' : ''].filter(Boolean).join(' ');
			if (!cut || i < cut.i) return h('span', { class: cls, 'data-i': i }, t + ' ');
			if (i > cut.i || !cut.k) return h('span', { class: cls + ' unheard', 'data-i': i }, t + ' ');
			const w = t.split(/\s+/); return h('span', { class: cls, 'data-i': i }, w.slice(0, cut.k).join(' ') + ' ', h('span', { class: 'unheard' }, w.slice(cut.k).join(' ') + ' '));
		});
		p.replaceChildren(h('p', null, ...rows), cut ? h('div', { class: 'spokennote' }, `Not heard from the dimmed part on (${cut.why || 'playback was cut'}).`) : null);
	}
	// the sentence the conversation bar is playing now: marked in an open panel, and its reply's button pulses
	addEventListener('message', (e) => {
		const d = e.data; if (e.origin !== location.origin || d?.t !== 'voice-say') return;
		for (const x of document.querySelectorAll('#log .spokenpanel .sent.now, #log .spokenbtn.now, #log details[data-spoken] > summary.now')) x.classList.remove('now');
		if (!d.text) return;
		const panels = [...document.querySelectorAll('#log .spokenpanel')].slice(-6).reverse();
		for (const p of panels) {
			const rec = REC.get(p.dataset.sid)?.items.get(p.dataset.key); const i = rec?.s.indexOf(d.text) ?? -1; if (i < 0) continue;
			p.previousElementSibling?.classList.add('now'); p.closest('details[data-spoken]')?.querySelector(':scope > summary')?.classList.add('now'); if (!p.hidden) p.querySelector(`.sent[data-i="${i}"]`)?.classList.add('now');
			break;
		}
	});
}
