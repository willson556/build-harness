/* Share my actions with the chat (Ben, 2026-12-07, task board): while the Share switch is on, the clicks, drags, scrolls, named keys and
   shortcuts Ben sends to a remote desktop are posted in bursts to every chat attached to it (POST /api/desktop/<id>/share, worded for
   Claude by lib/desk-share.mjs), each with a screenshot of the screen. Ben's picks (2026-12-07): live (each burst reaches Claude at once,
   a turn of its own when the chat is idle), later "always send it screenshots"; a desktop attached to no chat asks which chat.
   - Off by default, per desktop and per tab (sessionStorage): a new tab or a new visit starts with it off. A red "Sharing" pill in the bar
     shows it is on; tapping it turns it off.
   - Recorded at noVNC's own two outlets (rfb.sendKey and rfb._sendMouse), so every way in is covered: a computer's mouse and keyboard, the
     phone's touch and trackpad layer, the key row, the clipboard's Type it. Positions are the desktop's own pixels.
   - Typed text never leaves the page: the viewer sees pixels only and cannot tell a password field from any other, so a printable key is
     recorded only as "typed some text", never which key. Modifier combos (ctrl+c, alt+Tab) and named keys (Return, Tab, arrows) are.
     Clipboard text put on the desktop is recorded as "put text on its clipboard", without the text.
   - Only while in control: view only sends nothing to the desktop, so there is nothing to record. */
import KeyTable from '/desktop/novnc/core/input/keysym.js';

// keysym -> name; the first name wins (KeyTable lists F11 before its alias L1, F12 before L2: review)
const NAME = new Map(); for (const [k, v] of Object.entries(KeyTable)) if (!NAME.has(v)) NAME.set(v, k.replace(/^XK_/, ''));
const MOD = new Map([['Shift_L', 'shift'], ['Shift_R', 'shift'], ['Control_L', 'ctrl'], ['Control_R', 'ctrl'], ['Alt_L', 'alt'], ['Alt_R', 'alt'], ['Meta_L', 'alt'], ['Meta_R', 'alt'],
	['Super_L', 'super'], ['Super_R', 'super'], ['ISO_Level3_Shift', 'altgr'], ['Mode_switch', 'altgr']].map(([n, m]) => [KeyTable[`XK_${n}`], m]));
const ORDER = ['ctrl', 'alt', 'altgr', 'shift', 'super'];
// a keysym that types a character: everything below the function-key block (Latin-1 and the legacy national sets), Unicode keysyms, and the
// keypad's digits and operators. KP_Enter, KP_Tab and the keypad's arrows are named keys
export const printable = (ks) => ks < 0xfe00 || ks >= 0x01000000 || (ks >= 0xffaa && ks <= 0xffb9) || ks === 0xff80 || ks === 0xffbd;
const IDLE_MS = 4000, MAX_MS = 30_000, MAX_EV = 80, OUTBOX_MAX = 10;
const BTN = [[1, 'left'], [2, 'middle'], [4, 'right']], WHEEL = [[8, 'up'], [16, 'down'], [32, 'left'], [64, 'right']];

export function initShare({ D, curRec, api, note, onChange }) {
	// b: the burst being recorded, with the desktop and chat it belongs to (fixed when it starts: a switch never moves it); out: bursts
	// waiting to be posted, one post at a time; dom: the last real key event's modifiers (see onKey)
	const S = { b: null, out: [], t: null, retryT: null, sending: false, mods: new Set(), mask: 0, down: null, dom: { at: -1e9, combo: false } };
	// on per desktop AND its start time: a display number used again later (another chat's new :201) starts off (review)
	const key = (d) => `desk-share-${d.id}-${d.created || 0}`;
	const isOn = (d = curRec()) => Boolean(d) && sessionStorage.getItem(key(d)) === '1';
	// where it goes (the server's shareTargets): every chat attached to the desktop, the one that started it and each one it is docked in
	// (Ben, 2026-12-07: "each chat ... should be subscribed to it"); a desktop attached to no chat: the one Ben picked when he turned it on
	// ("not just remote desktop, but also desktop"), kept per tab. attached() lists them; owner() is the first, or null
	const attached = (d = curRec()) => (!d ? [] : [...new Set([d.session, ...(d.chats || [])].filter(Boolean))]);
	const owner = (d = curRec()) => attached(d)[0] || null;
	const pickKey = (d) => `desk-share-chat-${d.id}-${d.created || 0}`;
	const pick = (d = curRec()) => { if (!d) return null; try { const p = JSON.parse(sessionStorage.getItem(pickKey(d)) || 'null'); return p?.id ? p : null; } catch { return null; } };
	const setPick = (d, p) => { if (d) { if (p?.id) sessionStorage.setItem(pickKey(d), JSON.stringify({ id: p.id, title: String(p.title || 'a chat').slice(0, 80) })); else sessionStorage.removeItem(pickKey(d)); } };
	const target = (d = curRec()) => owner(d) || pick(d)?.id || null;
	const live = () => isOn() && D.control && Boolean(target());
	const resetKeys = () => { S.mods.clear(); };
	// a modifier let go where this page cannot see it (another window, a button in the bar) must not stay "held"
	addEventListener('blur', resetKeys);
	// the browser's own events are the authority on Ctrl/Alt/Meta (second review): any key or pointer event that says none is down clears
	// them, so a release this page never saw (Ctrl let go over a bar button, then Type it) cannot name typed letters. The phone's sticky
	// keys press and release theirs inside one call, after the tap's pointerdown. keydown is also noted for onKey, read before noVNC's own
	// handler (which calls sendKey from inside it)
	const authority = (e) => { if (!e.ctrlKey && !e.altKey && !e.metaKey) { S.mods.delete('ctrl'); S.mods.delete('alt'); S.mods.delete('super'); } };
	document.addEventListener('keydown', (e) => { S.dom = { at: performance.now(), combo: e.ctrlKey || e.altKey || e.metaKey }; authority(e); }, true);
	document.addEventListener('keyup', authority, true);
	document.addEventListener('pointerdown', authority, true);
	function push(e) {
		if (!live()) return;
		if (S.b && S.b.id !== D.cur) seal();
		const now = Date.now();
		if (!S.b) { const d = curRec(); S.b = { id: D.cur, created: d?.created || 0, chat: target(d), picked: !owner(d), start: now, last: now, ev: [] }; }
		const b = S.b, prev = b.ev.at(-1);
		b.last = now; e.t = now - b.start;
		// runs of the same thing are one line: typing, a key pressed again, scrolling one way
		if (prev && e.k === 'text' && prev.k === 'text') return arm();
		if (prev && e.k === 'key' && prev.k === 'key' && prev.name === e.name && e.t - prev.t < 2000) { prev.n = (prev.n || 1) + 1; prev.t = e.t; return arm(); }
		if (prev && e.k === 'scroll' && prev.k === 'scroll' && prev.dir === e.dir && e.t - prev.t < 1500) { prev.n = (prev.n || 1) + 1; prev.t = e.t; return arm(); }
		if (prev && e.k === 'click' && prev.k === 'click' && prev.b === e.b && e.t - prev.t < 450 && Math.abs(prev.x - e.x) < 6 && Math.abs(prev.y - e.y) < 6 && (prev.n || 1) < 3) { prev.n = (prev.n || 1) + 1; prev.t = e.t; return arm(); }
		b.ev.push(e);
		arm();
	}
	function arm() {
		clearTimeout(S.t);
		if (S.b.ev.length >= MAX_EV || Date.now() - S.b.start >= MAX_MS) return seal();
		S.t = setTimeout(seal, IDLE_MS);
	}
	// the burst is finished: into the outbox, which posts it
	function seal() {
		clearTimeout(S.t); S.t = null;
		const b = S.b; S.b = null;
		if (b?.ev.length) { S.out.push(b); if (S.out.length > OUTBOX_MAX) S.out.shift(); }
		send();
	}
	async function send() {
		if (S.sending || S.retryT || !S.out.length) return;
		const b = S.out[0];
		S.sending = true;
		let again = 0;
		try { await api('POST', `/api/desktop/${encodeURIComponent(b.id)}/share`, { session: b.chat, events: b.ev, start: b.start, end: b.last }); S.out.shift(); }
		catch (e) {
			if (/too soon/.test(e.message)) again = 1600; // the same burst again shortly (never merged with others: each stays under the server's cap)
			else if (b.picked && /chat is gone|HTTP 404/.test(e.message)) { // the chat he picked was deleted: stop once, not a failure every burst (review)
				const d = { id: b.id, created: b.created };
				setPick(d, null); sessionStorage.removeItem(key(d)); S.out = S.out.filter((x) => x.id !== b.id); if (S.b?.id === b.id) S.b = null;
				note('The chat picked for sharing is gone: sharing stopped', 5000); onChange?.();
			}
			else { S.out.shift(); note(`Could not share with the chat: ${e.message}`, 4000); }
		} finally { S.sending = false; }
		if (again) S.retryT = setTimeout(() => { S.retryT = null; send(); }, again);
		else send();
	}
	function onMouse(x, y, mask) {
		const prev = S.mask; S.mask = mask;
		if (!live()) { S.down = null; return; }
		const pressed = mask & ~prev, released = prev & ~mask;
		for (const [bit, b] of BTN) if (pressed & bit) S.down = { bit, b, x, y };
		if (S.down && released & S.down.bit) {
			const d = S.down; S.down = null;
			if (Math.hypot(x - d.x, y - d.y) > 8) push({ k: 'drag', b: d.b, x: d.x, y: d.y, x2: x, y2: y });
			else push({ k: 'click', b: d.b, x: d.x, y: d.y });
		}
		for (const [bit, dir] of WHEEL) if (pressed & bit) push({ k: 'scroll', dir, x, y });
	}
	// modifiers are tracked on EVERY key event, view only included: noVNC lets go of held keys after it has turned view only on, and a
	// release missed there would leave Ctrl "held" and turn later typing into ctrl+h, ctrl+u… (review)
	function trackMod(ks, down) { const m = MOD.get(ks); if (!m) return false; if (down) S.mods.add(m); else S.mods.delete(m); return true; }
	function onKey(ks) {
		if (!live()) return;
		let held = ORDER.filter((x) => S.mods.has(x));
		let combo = held.some((x) => x === 'ctrl' || x === 'alt' || x === 'super'); // Shift alone (or AltGr) with a character is typing
		if (printable(ks)) {
			// a shortcut only when the browser's own key event agrees a modifier is down; one just now that says none means ours are stale
			if (combo && performance.now() - S.dom.at < 150 && !S.dom.combo) { resetKeys(); held = []; combo = false; }
			// ctrl+c and the like: the character names the shortcut (a letter or digit only; anything else stays unrecorded typing)
			const ch = ks < 0x80 ? String.fromCharCode(ks) : '';
			if (combo && /^[A-Za-z0-9]$/.test(ch)) return push({ k: 'key', name: [...held.filter((x) => x !== 'altgr'), ch.toLowerCase()].join('+') });
			return push({ k: 'text' });
		}
		const name = NAME.get(ks);
		if (name && /^[A-Za-z0-9_]{1,24}$/.test(name)) push({ k: 'key', name: [...held, name].join('+') });
	}
	return {
		// hook a new connection's two outlets; the originals still do all the work
		attach(rfb) {
			resetKeys(); S.mask = 0; S.down = null;
			const send = rfb._sendMouse?.bind(rfb), sendKey = rfb.sendKey.bind(rfb), paste = rfb.clipboardPasteFrom.bind(rfb);
			// noVNC hands _sendMouse canvas coordinates and converts them itself (absX/absY): the desktop's own pixels are recorded
			if (send) rfb._sendMouse = (x, y, mask) => { try { if (!rfb.viewOnly) { const dp = rfb._display; onMouse(Math.round(dp.absX(x)), Math.round(dp.absY(y)), mask); } } catch {} return send(x, y, mask); };
			// a press with no down/up (sendKey(ks, code)) comes back through here as a down and an up: noVNC calls this.sendKey for both
			rfb.sendKey = (ks, code, down) => { try { if (down !== undefined && !trackMod(ks, down) && down && !rfb.viewOnly) onKey(ks); } catch {} return sendKey(ks, code, down); };
			rfb.clipboardPasteFrom = (text) => { try { if (!rfb.viewOnly && text) push({ k: 'paste' }); } catch {} return paste(text); };
		},
		isOn, target, owner, attached, pick, setPick, live, resetKeys,
		set(on, d = curRec()) {
			if (!d) return;
			if (on) sessionStorage.setItem(key(d), '1');
			// off: the burst not sent yet is dropped (switching off right after something private should not still send it: review)
			else { sessionStorage.removeItem(key(d)); if (S.b?.id === d.id) { clearTimeout(S.t); S.t = null; S.b = null; } S.out = S.out.filter((b) => b.id !== d.id); }
			onChange?.();
		},
		// another desktop, a disconnect, the page going away: what was recorded so far goes out
		leave() { resetKeys(); S.mask = 0; S.down = null; if (S.b) seal(); }
	};
}
