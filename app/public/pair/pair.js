// The pairing page (docs/features/remote-access.md): served on the remote listener to a device that is not paired yet, and loaded with
// nothing else (no app.js, no API but POST /api/devices/pair). The QR code on the PC opens /pair/#<secret>: the secret is taken from the
// fragment (never sent to a server log or a Referer), dropped from the address bar and history at once, and redeemed straight away; a
// typed 8-character code works the same way. On success the server has set the httpOnly device cookie and this page opens Build.
const $ = (id) => document.getElementById(id);
const name = $('pair-name'), code = $('pair-code'), go = $('pair-go'), msg = $('pair-msg'), open = $('pair-open'), form = $('pair-form'), ca = $('pair-ca');
const say = (text, kind = '') => { msg.textContent = text; msg.className = `msg${kind ? ` ${kind}` : ''}`; };
function deviceName() {
	const ua = navigator.userAgent;
	if (/iPhone/.test(ua)) return 'iPhone'; if (/iPad/.test(ua)) return 'iPad';
	if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
	if (/Macintosh/.test(ua)) return navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac'; if (/Windows/.test(ua)) return 'Windows PC';
	return 'Computer';
}
// what went wrong, in words that tell the failures apart (phone pairing plan, 2026-12-16: "build is down" and "pairing broke" looked alike)
const NO_PC = 'Cannot reach the PC from this device. Check that it is on the same network or VPN as the PC, that the PC is awake and signed in (after a restart, Docker Desktop and build start only when someone signs in), and that the PC’s firewall lets this port through.';
const NO_BUILD = 'The PC answered, but build is not running (stopped, or still starting). Wait a minute and try again; on the PC, check that build is running in Docker Desktop.';
async function pair(body) {
	go.disabled = true; say('Pairing…');
	try {
		let r;
		try { r = await fetch('/api/devices/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ ...body, name: name.value.trim() || deviceName() }) }); }
		catch { throw new Error(NO_PC); } // nothing answered at all (network, PC asleep, firewall)
		if (r.status === 502 || r.status === 503 || r.status === 504) throw new Error(NO_BUILD); // the local TLS proxy is up, build behind it is not
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(j.error || `The server said ${r.status}.`);
		const t = (await caShown) ? await trusted : true;
		if (t !== true) { // paired, but this browser does not (or may not) trust the certificate yet: say so before leaving the page
			say(t === false ? `Paired as “${j.device?.name || 'this device'}”. One more step for this device: trust the PC’s certificate below, then open build.` : `Paired as “${j.device?.name || 'this device'}”. If your browser warned that this connection is not private, trust the PC’s certificate below first. Then open build.`, 'ok');
			open.hidden = false; form.classList.add('done'); ca.classList.add('warn'); ca.scrollIntoView({ block: 'start', behavior: 'smooth' });
			return;
		}
		say(`Paired as “${j.device?.name || 'this device'}”. Opening Build…`, 'ok');
		location.replace('/');
	} catch (e) {
		say(e.message, 'bad');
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
// The local certificate (the lan setup's https address; docs/features/remote-access.md "One-tap certificate"). Shown only when the address
// is https and Caddy serves the root here (an older setup, or plain http, has none). The steps for this kind of device come first.
// `trusted`: true / false when the browser can tell (a service worker registers only from an address whose certificate it trusts), null when not.
async function caOffered() {
	if (location.protocol !== 'https:') return false;
	try { const r = await fetch('/pair/build-local-ca.crt', { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' }); return r.ok && /octet-stream|x509|pkix/.test(r.headers.get('content-type') || ''); } catch { return false; }
}
async function probeTrust() {
	if (location.protocol !== 'https:' || !('serviceWorker' in navigator)) return null;
	try { const reg = await navigator.serviceWorker.register('/pair/sw-probe.js', { scope: '/pair/sw-probe/' }); reg.unregister().catch(() => {}); return true; }
	catch (e) { return /ssl|certificate|tls/i.test(String(e?.message)) ? false : null; } // other refusals (private browsing, settings) say nothing about the certificate
}
const trusted = probeTrust();
const kind = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'other';
const caShown = caOffered().then((on) => { if (on) showCa(); return on; });
async function showCa() {
	$(`pair-ca-${kind}`).hidden = false; ca.hidden = false;
	const t = await trusted;
	if (t === true) { $('pair-ca-h').textContent = 'This device trusts this PC’s certificate'; $('pair-ca-why').textContent = 'Nothing to do here. To set up another device, use the links below.'; $(`pair-ca-${kind}`).hidden = true; }
	else if (t === false) { ca.classList.add('warn'); $('pair-ca-h').textContent = 'This device does not trust this PC’s certificate yet'; }
}
name.placeholder = deviceName();
$('pair-http').hidden = location.protocol === 'https:'; // over https the cookie is Secure: it goes to this name only (remote-access.md, cookie scope)
const secret = /^#([A-Za-z0-9_-]{22})$/.exec(location.hash)?.[1];
if (secret) { history.replaceState(null, '', location.pathname + location.search); pair({ secret }); }
else code.focus();
