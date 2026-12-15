// The meeting panel's "Audio kept" indicator and switch (Ben, 2026-12-01: "add keeping audio"; server: lib/meeting-audio.mjs).
// meeting.js forwards the stream's {t:'audio', available, keep, own} event; the button shows whether this meeting's audio is being
// kept ("Audio kept" with a red dot / "Audio not kept") in every layout, and a tap flips it for this meeting
// (POST /api/meeting/<id>/keep: true / false; back to the App Settings pick when it equals it).
const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get('session') || '';
let cur = null;
function paint(ev) {
	cur = ev; const b = $('keep');
	b.hidden = !ev.available;
	document.documentElement.dataset.audio = !ev.available ? '' : !ev.keep ? 'off' : ev.problem === 'failed' ? 'failed' : ev.problem === 'wav' ? 'wav' : 'kept'; // the footer's words in a narrow panel (meeting.css)
	b.classList.toggle('on', Boolean(ev.keep)); b.classList.toggle('warn', Boolean(ev.keep && ev.problem)); b.setAttribute('aria-pressed', String(Boolean(ev.keep)));
	$('keeptxt').textContent = !ev.keep ? 'Audio not kept' : ev.problem === 'failed' ? 'Audio: saving failed' : ev.problem === 'wav' ? 'Audio kept as WAV' : 'Audio kept';
	b.dataset.short = !ev.keep ? 'Not kept' : ev.problem === 'failed' ? 'Failed' : ev.problem === 'wav' ? 'WAV' : 'Kept'; // the strip's short word (meeting.css)
	b.setAttribute('aria-label', `${$('keeptxt').textContent}. Tap to change it for this meeting.`); // the words are hidden in a narrow panel: the name must not depend on them
	b.title = (ev.keep && ev.problem ? (ev.problem === 'failed' ? 'The last clip could not be saved (disk full?).' : 'The audio encoder failed: clips are kept as WAV files (larger).') : ev.keep ? 'Audio is being kept for this meeting, on this machine only (not backed up).' : 'Audio is not being kept for this meeting: only the words.') + ' Tap to change it for this meeting.' + (ev.own === null || ev.own === undefined ? ' (Following App Settings.)' : '');
}
addEventListener('meeting-event', (e) => { if (e.detail.t === 'audio') paint(e.detail); });
if (window.mmState?.audio) paint(window.mmState.audio);
$('keep').addEventListener('click', async () => {
	if (!cur) return;
	try {
		const r = await fetch(`/api/meeting/${id}/keep`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keep: !cur.keep }) });
		if (r.ok) paint(await r.json());
	} catch {}
});
