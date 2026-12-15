// The meeting panel's Transcript | Minutes tabs (2026-11-30, part C of the meeting-minutes feature). meeting.js keeps the live
// transcript in #log (the Transcript tab); this module adds the tab bar, the Minutes tab (js/meeting-view.js draws the markdown, never
// raw HTML), Copy (the WHOLE transcript from GET /api/meetings/:mid, not just the lines the page holds) and Open file (asks the
// chat page to open transcript.md / minutes.md in its viewer: this page is an iframe inside it). It reads the stream events meeting.js
// forwards: {t:'meeting', mid, title, project, paths, live} and {t:'minutes', mid, md, v, at, busy}.
import { minutesView, lineAt, transcriptText, copyText } from '/js/meeting-view.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
let mid = null, paths = null, tab = 'transcript';
const view = minutesView({ onTime: jump });
$('minutes').append(view.el);

function setTab(t) {
	tab = t; root.dataset.tab = t;
	$('mt-tr').setAttribute('aria-selected', String(t === 'transcript')); $('mt-min').setAttribute('aria-selected', String(t === 'minutes'));
	$('minutes').hidden = t !== 'minutes';
	if (t === 'minutes') view.tick();
	paintFile();
}
function paintFile() { $('mt-file').disabled = !paths || (tab === 'minutes' && !view.md); }
function jump(t) {
	setTab('transcript');
	const el = lineAt([...$('log').querySelectorAll('.ln')], t); if (!el) return;
	el.scrollIntoView({ block: 'center' });
	el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

function onMeeting(ev) {
	if (!ev.mid) return;
	if (ev.mid !== mid) { mid = ev.mid; view.set({ md: '', at: 0, busy: false }); setTab('transcript'); } // a new meeting starts on its live transcript
	paths = ev.paths || null; $('mtabs').hidden = false; paintFile();
}
function onMinutes(ev) {
	if (mid && ev.mid && ev.mid !== mid) return;
	if (!mid && ev.mid) { mid = ev.mid; $('mtabs').hidden = false; }
	view.set({ md: ev.md || '', at: ev.at || 0, busy: Boolean(ev.busy) }); paintFile();
}
addEventListener('meeting-event', (e) => (e.detail.t === 'meeting' ? onMeeting : onMinutes)(e.detail));
for (const k of ['meeting', 'minutes']) if (window.mmState?.[k]) (k === 'meeting' ? onMeeting : onMinutes)(window.mmState[k]); // events that came before this module ran

$('mt-tr').addEventListener('click', () => setTab('transcript'));
$('mt-min').addEventListener('click', () => setTab('minutes'));
$('mt-copy').addEventListener('click', async () => {
	const b = $('mt-copy'); let text = '';
	try {
		if (tab === 'minutes') text = view.md;
		else { const r = await fetch(`/api/meetings/${mid}`); if (!r.ok) throw new Error(`HTTP ${r.status}`); text = transcriptText(await r.json()); }
	} catch (e) { b.textContent = 'Failed'; setTimeout(() => (b.textContent = 'Copy'), 2000); return; }
	b.textContent = (await copyText(text)) ? 'Copied' : 'Failed'; setTimeout(() => (b.textContent = 'Copy'), 1600);
});
$('mt-file').addEventListener('click', () => { const p = tab === 'minutes' ? paths?.minutes : paths?.transcript; if (p) try { parent.postMessage({ t: 'meeting-open-file', path: p }, location.origin); } catch {} });
setInterval(() => { if (tab === 'minutes' && !document.hidden) view.tick(); }, 15000);
setTab('transcript');
