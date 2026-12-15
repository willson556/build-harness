// The live view of a meeting that has no chat (#/meetings/live/<session>; Ben, 2026-12-02: "add a new meeting button in meetings, not tied to
// a specific chat yet."; server: lib/meeting-host.mjs, notes in docs/features/meeting.md). Loaded by js/meetings.js with a dynamic import() when
// the first live view opens (nothing at page boot): initMeetingLive(ctx) builds nothing until show().
// The meeting panel (/meeting/?session=<host>&host=1) sits full size under a small header: back, the title (tap: rename), the folder tag (tap: Move),
// and the panel's own New chat and End. Its frame lives in a container of its own on <body>, not inside the Meetings page: leaving the view clips it
// to nothing (like the chat panels' `.bg`) so the microphone, call audio and shared screens keep going; opening the view again shows the same frame.
// A frame goes when the meeting ends, is switched off, or becomes a chat (reveal: the chat's own frame takes over; the mic it had on starts again there).
import { h, api, toast, fail, trunc } from '/js/core.js';

export function initMeetingLive({ S, go, openSheet, closeSheet, openViewer, focusBox, loadSessions, moveSheet, projTag, ended }) {
	const L = { shown: '', frames: new Map(), meta: new Map(), el: null, box: null, slot: null, ro: null, tick: 0, busy: false }; // frames: session -> {fr, on, at}
	const wide = () => innerWidth >= 900;
	function style() {
		if (document.getElementById('mtglive-css')) return;
		document.head.append(h('style', { id: 'mtglive-css' }, `
.mtglive { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.mtglive .ml-title { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; font-weight: 600; background: none; border: 0; color: inherit; font: inherit; padding: 6px 4px; cursor: text; }
.mtglive .ml-slot { flex: 1; min-height: 0; }
.mtglive-frames { position: fixed; z-index: 30; display: block; background: var(--bg); }
.mtglive-frames > iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; display: block; }
.mtglive-frames.bg { left: 0 !important; top: 0 !important; width: 1px !important; height: 1px !important; opacity: 0; pointer-events: none; clip-path: inset(50%); }
`));
	}
	function build() {
		if (L.el) return;
		style();
		L.slot = h('div', { class: 'ml-slot' });
		L.title = h('button', { id: 'ml-title', class: 'ml-title', type: 'button', title: 'Rename this meeting', onclick: renameSheet }, 'New meeting');
		L.tag = h('span', { class: 'ml-tag' });
		L.el = h('section', { id: 'mtglive', class: 'mtglive', 'aria-label': 'Live meeting', hidden: true },
			h('header', { class: 'bd-top mm-top mtg-top' },
				h('button', { id: 'ml-back', class: 'icon', type: 'button', 'aria-label': 'All meetings', title: 'All meetings', onclick: () => go('#/meetings') }, '‹'),
				L.title, L.tag), // End and New chat are the panel's own buttons (one of each)
			L.slot);
		document.getElementById('mtgview').append(L.el);
		L.box = h('div', { id: 'mtglive-frames', class: 'mtglive-frames bg' }); document.body.append(L.box);
		L.ro = new ResizeObserver(place); L.ro.observe(L.slot); addEventListener('resize', place);
		addEventListener('message', onMessage);
		addEventListener('beforeunload', (e) => { if ([...L.frames.values()].some((f) => f.on)) { e.preventDefault(); e.returnValue = ''; } }); // closing the page ends a capture: the browser asks first
	}
	// Tell the shell (js/meetings.js listens from boot) which parked meetings are listening: its red pill and the Meetings button's dot say so on every page
	function announce() {
		const live = [...L.frames].filter(([id, x]) => x.on && id !== L.shown).map(([id]) => ({ id, title: metaOf(id).title || 'New meeting' }));
		dispatchEvent(new CustomEvent('mtglive', { detail: { live } }));
	}
	const frame = (id) => L.frames.get(id)?.fr || null;
	const metaOf = (id) => (L.meta.get(id) || L.meta.set(id, { title: null, project: 'unfiled', mid: null }).get(id));
	function place() {
		const f = L.shown && frame(L.shown); L.box.classList.toggle('bg', !f);
		for (const [id, x] of L.frames) { x.fr.style.visibility = id === L.shown ? 'visible' : 'hidden'; x.fr.style.pointerEvents = id === L.shown ? '' : 'none'; } // only the open one is seen; the rest keep listening
		if (!f) return;
		const r = L.slot.getBoundingClientRect();
		Object.assign(L.box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
		try { f.contentWindow.meetingLayout?.('side', wide()); } catch {}
	}
	function paint() {
		const m = metaOf(L.shown); L.title.textContent = trunc(m.title || 'New meeting', 60);
		const tag = projTag(m.project); tag.style.cursor = 'pointer'; tag.title = 'Folder: tap to move'; tag.onclick = moveHere; tag.setAttribute('role', 'button'); tag.tabIndex = 0; tag.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); moveHere(); } }; L.tag.replaceChildren(tag);
	}
	// A frame whose session is no longer a live host (ended, or made a chat on another device) goes, so this device stops capturing it
	async function refresh(id) {
		if (!L.frames.has(id)) return;
		let d; try { d = await api('GET', `/api/meetings/host/${id}`); }
		catch (e) { if (/no such|404/i.test(e.message) && L.frames.has(id)) { const was = L.shown === id; drop(id); toast('That meeting is not open any more.'); if (was) go('#/meetings'); } return; }
		if (!L.frames.has(id)) return;
		if (!d.on) { const was = L.shown === id, mid = d.mid; drop(id); if (was) go(mid ? `#/meetings/${mid}` : '#/meetings'); return; }
		Object.assign(metaOf(id), { title: d.title, project: d.project, mid: d.mid });
		if (L.shown === id) paint();
		announce();
	}
	function poll() { // the open view every 8 s, a parked one every 20 s
		const t = Date.now();
		for (const [id, x] of L.frames) if (id === L.shown ? t - (x.at || 0) > 7000 : t - (x.at || 0) > 19000) { x.at = t; refresh(id); }
		if (!L.frames.size) { clearInterval(L.tick); L.tick = 0; }
	}
	function open(id) {
		if (L.frames.has(id)) return;
		const fr = h('iframe', { src: `/meeting/?session=${id}&host=1`, title: 'Meeting transcript', allow: 'microphone; display-capture; screen-wake-lock', 'data-id': id });
		fr.addEventListener('load', place);
		L.frames.set(id, { fr, on: false, at: Date.now() }); L.box.append(fr);
		if (!L.tick) L.tick = setInterval(poll, 4000);
	}
	// the frame goes (its sources stop); with `keepMic` the mic it had on is noted for the panel that takes over
	function drop(id, keepMic = false) {
		const x = L.frames.get(id); if (!x) return;
		try { if (keepMic && x.fr.contentWindow.meetingDebug?.SRC.mic.on) sessionStorage.setItem(`meeting-resume:${id}`, `mic:${Date.now()}`); } catch {} // honoured by the panel within 15 s only
		try { x.fr.contentWindow.meetingEnd?.(); } catch {}
		x.fr.remove(); L.frames.delete(id); L.meta.delete(id);
		if (L.shown === id) L.shown = '';
		place(); announce();
	}

	/* ---------- actions ---------- */
	function renameSheet() {
		const id = L.shown; if (!id) return;
		const f = h('input', { class: 'field', type: 'text', value: metaOf(id).title || '', 'aria-label': 'Meeting name', placeholder: 'Meeting name' });
		const save = async () => {
			const t = f.value.trim(); if (!t) return closeSheet();
			try { await api('POST', `/api/meetings/host/${id}`, { title: t }); closeSheet(); metaOf(id).title = t; paint(); } catch (e) { fail(e); }
		};
		f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
		openSheet(h('div', { class: 'setsheet' }, h('h2', null, 'Rename meeting'), h('div', { class: 'namerow' }, f, h('button', { class: 'btn sm', id: 'ml-save', type: 'button', onclick: save }, 'Save'))));
		requestAnimationFrame(() => { f.focus(); f.select(); });
	}
	function moveHere() { const id = L.shown, m = metaOf(id); moveSheet([{ host: true, session: id, mid: m.mid, project: m.project, onMoved: () => { refresh(id); } }]); }

	// A chat for this meeting. A live host becomes the chat (same session id, the meeting carries on); `after` runs once its page is open.
	async function newChat(id, after = null) {
		if (L.busy) return; L.busy = true;
		let r; try { r = await api('POST', `/api/meetings/host/${id}/chat`); } catch (e) { return fail(e); } finally { L.busy = false; }
		if (r.revealed) drop(r.session, true); // the chat's own panel takes over this meeting
		go(`#/s/${r.session}`); loadSessions();
		setTimeout(focusBox, 300);
		if (after) toOpenChat(r.session, after);
		return r;
	}
	async function toOpenChat(id, fn) {
		for (let i = 0; i < 100; i++) { if (S.current === id && S.status?.id === id) return fn(); await new Promise((r) => setTimeout(r, 50)); }
	}
	// a watcher card's Ask with no chat to put it in: offer a new chat first, then carry on with the card's words there
	function askSheet(id, text, send) {
		openSheet(h('div', { class: 'setsheet' }, h('h2', null, 'Ask Claude'), h('div', { class: 'sub' }, 'This meeting has no chat yet. Start one (it gets the transcript so far, and the meeting carries on in it), then your question goes there.'),
			h('div', { class: 'namerow' }, h('button', { class: 'btn sm', id: 'ml-ask-chat', type: 'button', onclick: () => { closeSheet(); newChat(id, () => {
				const inp = document.getElementById('input'); if (!inp) return;
				inp.value = text; inp.dispatchEvent(new Event('input', { bubbles: true }));
				if (send) document.getElementById('send')?.click(); else { inp.focus(); inp.setSelectionRange(text.length, text.length); }
			}); } }, 'New chat'), h('button', { class: 'btn sm', type: 'button', onclick: closeSheet }, 'Not now'))));
	}
	async function off(id) { // the panel's ✕: meeting mode off, the transcript and minutes kept; no summary (there is no chat)
		try { await api('PATCH', `/api/sessions/${id}`, { meeting: false }); } catch (e) { return fail(e); }
		const mid = metaOf(id).mid; drop(id);
		go(mid ? `#/meetings/${mid}` : '#/meetings');
	}
	function onMessage(e) {
		if (e.origin !== location.origin) return;
		const id = [...L.frames].find(([, x]) => x.fr.contentWindow === e.source)?.[0]; if (!id) return;
		const t = e.data?.t, x = L.frames.get(id);
		if (t === 'meeting-state') { const on = Boolean(e.data.on) || Number(e.data.screens) > 0; if (on !== x.on) { x.on = on; announce(); } }
		else if (t === 'meeting-ask') askSheet(id, String(e.data.text || '').slice(0, 4000), Boolean(e.data.send));
		else if (t === 'meeting-newchat') newChat(id);
		else if (t === 'meeting-off') off(id);
		else if (t === 'meeting-ended') { const mid = e.data.mid || metaOf(id).mid; drop(id); if (mid) ended(mid, Boolean(e.data.writing)); else { toast('Nothing was said, so no meeting was kept.'); go('#/meetings'); } }
		else if (t === 'meeting-open-file' && typeof e.data.path === 'string' && e.data.path.length <= 1000 && /\/meetings\/.*\/(minutes|transcript)\.md$/.test(e.data.path) && !e.data.path.includes('..')) openViewer(e.data.path);
	}

	return {
		show(id) {
			build(); L.shown = id; L.el.hidden = false; open(id); paint(); place(); L.frames.get(id).at = 0; poll(); announce();
		},
		hide() { if (!L.el) return; L.el.hidden = true; L.shown = ''; place(); announce(); },
		newChat,
		has: (id) => L.frames.has(id),
	};
}
