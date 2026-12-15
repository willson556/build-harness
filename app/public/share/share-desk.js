/* A shared chat's desktops on its public page (lib/share-desk.mjs; Ben, 2026-12-03: "same performance as the regular desktop view,
   but view only, no controls"). noVNC (build's vendored copy, served under /s/_/novnc/) draws the picture from
   wss://<host>/s/<token>/desk/<handle>/ws. The server's proxy (lib/rfb-viewonly.mjs) passes no input and no clipboard whatever
   this page does; viewOnly here only keeps noVNC from trying. share.js calls window.shareDesk(desks) after every poll:
   desks = null (none shown) or [{ id, label, width, height, state: live | idle | paused }].
   noVNC (about 50 modules) is imported only once a desktop is shown, so a share page without one fetches none of it (review). */
let RFB = null, loading = null;
const loadRFB = () => (loading ||= import('/s/_/novnc/core/rfb.js').then((m) => { RFB = m.default; }, (e) => { loading = null; throw e; }));

const TOKEN = location.pathname.split('/')[2] || '';
const D = { list: null, cur: null, rfb: null, rfbFor: null, wait: 1000, dropAt: 0, timer: null, loading: false, shown: false, folded: false };
const h = (tag, attrs, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'onclick') e.onclick = v; else e.setAttribute(k, v); } e.append(...kids.filter((k) => k != null)); return e; };
const WORDS = { idle: 'The desktop is not in use right now. It shows here again when it is.', paused: 'Paused by the chat’s owner.', gone: 'The desktop is no longer shared.' };
let el = null;

function panel() {
	if (el) return el;
	el = h('section', { id: 'sdesk', 'aria-label': 'Shared desktop' },
		h('div', { class: 'sdbar' }, h('div', { class: 'sdtabs', id: 'sdtabs' }), h('span', { class: 'sdlive', id: 'sdlive' }, h('span', { class: 'dot' }), 'Live · view only'),
			h('button', { type: 'button', class: 'sdbtn', id: 'sdfull', title: 'Full screen', 'aria-label': 'Full screen', onclick: full }, '⤢'),
			h('button', { type: 'button', class: 'sdbtn', id: 'sdfold', title: 'Hide the desktop', 'aria-label': 'Hide the desktop', onclick: () => { D.folded = !D.folded; paint(); } }, '▾')),
		h('div', { class: 'sdview', id: 'sdview' }, h('div', { class: 'sdscreen', id: 'sdscreen' }), h('div', { class: 'sdmsg', id: 'sdmsg' })));
	document.getElementById('shead').after(el);
	return el;
}
function full() {
	const f = document.fullscreenElement || document.webkitFullscreenElement;
	if (f) return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
	const v = document.getElementById('sdview');
	const go = v.requestFullscreen || v.webkitRequestFullscreen;
	if (go) Promise.resolve(go.call(v)).catch(() => el.classList.toggle('sdfull'));
	else el.classList.toggle('sdfull'); // iPhone Safari: no element full screen, so the panel fills the page instead
}
function stop() { clearTimeout(D.timer); D.timer = null; const r = D.rfb; D.rfb = null; D.rfbFor = null; if (r) try { r.disconnect(); } catch {} document.getElementById('sdscreen')?.replaceChildren(); }
function connect(d) {
	stop();
	if (!RFB) { if (!D.loading) { D.loading = true; loadRFB().then(() => { D.loading = false; paint(); }, () => { D.loading = false; dropped(); }); } return; } // once, however many polls ask meanwhile
	const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/s/${TOKEN}/desk/${d.id}/ws`;
	let r;
	try { r = new RFB(document.getElementById('sdscreen'), url, { wsProtocols: ['binary'], shared: true }); } catch { return dropped(); }
	r.viewOnly = true; r.scaleViewport = true; r.focusOnClick = false; r.showDotCursor = false; r.qualityLevel = 6; r.compressionLevel = 2;
	D.rfb = r; D.rfbFor = d.id;
	r.addEventListener('connect', () => { D.wait = 1000; el?.classList.add('up'); });
	r.addEventListener('disconnect', () => { if (D.rfb !== r) return; D.rfb = null; D.rfbFor = null; el?.classList.remove('up'); dropped(); });
}
// the server closed it (idle, paused, turned off) or the network dropped: ask the server now (share.js polls at once); paint() then
// reconnects only if the desktop is still live, never sooner than the backoff
function dropped() { D.dropAt = Date.now(); D.wait = Math.min(15000, D.wait * 2); document.getElementById('sdscreen')?.replaceChildren(); window.sharePollNow?.(); }
function soon(d) {
	const left = D.dropAt + D.wait / 2 - Date.now();
	if (left <= 0) return connect(d);
	clearTimeout(D.timer); D.timer = setTimeout(() => { D.timer = null; paint(); }, left);
}

function paint() {
	const list = D.list;
	if (!list?.length) {
		if (!el) return;
		stop(); el.classList.remove('up');
		if (D.shown) { document.getElementById('sdmsg').textContent = WORDS.gone; el.dataset.state = 'gone'; document.getElementById('sdtabs').replaceChildren(); }
		return;
	}
	panel(); D.shown = true;
	if (!list.some((d) => d.id === D.cur)) D.cur = (list.find((d) => d.state === 'live') || list[0]).id;
	const d = list.find((x) => x.id === D.cur);
	document.getElementById('sdtabs').replaceChildren(...list.map((x) => h('button', { type: 'button', class: 'sdtab' + (x.id === D.cur ? ' on' : '') + (x.state === 'live' ? ' live' : ''), 'aria-pressed': String(x.id === D.cur), onclick: () => { if (D.cur !== x.id) { D.cur = x.id; stop(); paint(); } } }, x.label)));
	el.dataset.state = d.state; el.classList.toggle('folded', D.folded);
	document.getElementById('sdfold').textContent = D.folded ? '▸' : '▾';
	const view = document.getElementById('sdview');
	if (d.width && d.height) view.style.aspectRatio = `${d.width} / ${d.height}`;
	document.getElementById('sdmsg').textContent = d.state === 'live' ? '' : WORDS[d.state] || '';
	if (d.state !== 'live' || D.folded || document.hidden) { if (D.rfb) stop(); return; } // a page in the background gives its slot back
	if (D.rfbFor !== d.id && !D.timer) soon(d);
}
document.addEventListener('visibilitychange', () => { if (D.list) paint(); });
window.shareDesk = (list) => { D.list = Array.isArray(list) ? list : null; paint(); };
if (window.shareDeskLast !== undefined) window.shareDesk(window.shareDeskLast);
