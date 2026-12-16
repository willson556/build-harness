// The pairing page (docs/features/remote-access.md): served on the remote listener to a device that is not paired yet, and loaded with
// nothing else (no app.js, no API but POST /api/devices/pair). The QR code on the PC opens /pair/#<secret>: the secret is taken from the
// fragment (never sent to a server log or a Referer), dropped from the address bar and history at once, and redeemed straight away; a
// typed 8-character code works the same way. On success the server has set the httpOnly device cookie and this page opens Build.
const $ = (id) => document.getElementById(id);
const name = $('pair-name'), code = $('pair-code'), go = $('pair-go'), msg = $('pair-msg');
const say = (text, kind = '') => { msg.textContent = text; msg.className = `msg${kind ? ` ${kind}` : ''}`; };
function deviceName() {
	const ua = navigator.userAgent;
	if (/iPhone/.test(ua)) return 'iPhone'; if (/iPad/.test(ua)) return 'iPad';
	if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
	if (/Macintosh/.test(ua)) return navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac'; if (/Windows/.test(ua)) return 'Windows PC';
	return 'Computer';
}
async function pair(body) {
	go.disabled = true; say('Pairing…');
	try {
		const r = await fetch('/api/devices/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ ...body, name: name.value.trim() || deviceName() }) });
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(j.error || `The server said ${r.status}.`);
		say(`Paired as “${j.device?.name || 'this device'}”. Opening Build…`, 'ok');
		location.replace('/');
	} catch (e) {
		say(e.message === 'Failed to fetch' ? 'Cannot reach the PC right now. Check that this device is on the same network or VPN.' : e.message, 'bad');
		go.disabled = false; code.focus();
	}
}
// 4 + 4 characters with a dash, as the PC shows it (any case; the server also reads O as 0 and I or L as 1)
code.addEventListener('input', () => {
	const raw = code.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 8);
	code.value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
	if (msg.classList.contains('bad')) say('');
});
$('pair-form').addEventListener('submit', (e) => {
	e.preventDefault();
	if (code.value.replace(/-/g, '').length !== 8) { say('The code has 8 characters.', 'bad'); code.focus(); return; }
	pair({ code: code.value });
});
name.placeholder = deviceName();
$('pair-http').hidden = location.protocol === 'https:'; // over https the cookie is Secure: it goes to this name only (remote-access.md, cookie scope)
const secret = /^#([A-Za-z0-9_-]{22})$/.exec(location.hash)?.[1];
if (secret) { history.replaceState(null, '', location.pathname + location.search); pair({ secret }); }
else code.focus();
