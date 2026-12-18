// App Settings → Phones and other devices (remote access, docs/features/remote-access.md; design approved by Ben 2026-12-15).
// The devices paired with build's remote address, each with Rename and Remove (on the device itself: Forget this device), and, on the PC
// only, Pair a device: one QR code per address the PC has (REMOTE_URLS, or its own addresses outside Docker) plus the 8-character code,
// single use, live for 10 minutes. While that sheet is open it asks every 2 s whether a device has paired (only while the page is
// visible), and gives the code up when the sheet closes. settings.js imports this module only when the server has a remote listener or
// paired devices, so an install without remote access loads none of it; nothing here runs at load.
import { h, api, ago, toast, fail } from '/js/core.js';
import { askConfirm } from '/js/confirm.js';

// an address as a phone opens it: http(s)://host[:port], no path; '' = not one. Typed without a scheme it gets the published one (the
// server's `scheme`: https in the lan profile), and without a port too the published port (`port`: BUILD_REMOTE_PORT or Caddy's, not the
// container's 3011); a scheme typed by hand is taken as it is.
export function cleanBase(s, { scheme = 'http', port = 0 } = {}) {
	let t = String(s || '').trim(); if (!t) return '';
	const bare = !/^[a-z]+:\/\//i.test(t);
	if (bare) t = `${scheme}://${t}`;
	try {
		const u = new URL(t); if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) return '';
		if (bare && !u.port && port && port !== (u.protocol === 'https:' ? 443 : 80)) u.port = String(port);
		return `${u.protocol}//${u.host}`;
	} catch { return ''; }
}
// an example address with the published scheme and port, for the sheet's hints
const example = (c) => { const sch = c.scheme || 'http', p = c.port || 3011; return `${sch}://192.168.1.20${p === (sch === 'https' ? 443 : 80) ? '' : `:${p}`}`; };
// a tailnet name (the Tailscale option, 2026-12-18): https://<name>.<tailnet>.ts.net
const isTailnet = (b) => /^https:\/\/[^/]+\.ts\.net(:\d+)?$/i.test(b);
const svgSrc = (svg) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

export function initDevices({ openSheet, closeSheet }) {
	// the section in App Settings; st = GET /api/devices, again() repaints the whole sheet
	function devicesBox(st, again) {
		const here = st.here;
		const remove = async (d) => {
			const self = d.id === here;
			if (!(await askConfirm(self ? { title: 'Forget this device?', body: 'It signs out of build now. Pairing it again needs a new code from the PC.', ok: 'Forget', danger: true }
				: { title: `Remove “${d.name}”?`, body: 'It can no longer open build, and its open pages and connections close now.', ok: 'Remove', danger: true }))) return;
			try { const r = await api('POST', `/api/devices/${d.id}/revoke`, {}); if (self) { location.assign(r.pair || '/pair/'); return; } toast(`“${d.name}” removed.`); again(); } catch (e) { fail(e); }
		};
		const rename = (d) => {
			const inp = h('input', { class: 'field', type: 'text', value: d.name, maxlength: '60', 'aria-label': 'Device name', autocomplete: 'off', spellcheck: 'false' });
			const save = async () => { try { await api('POST', `/api/devices/${d.id}/rename`, { name: inp.value }); closeSheet(); again(); } catch (e) { fail(e); } };
			inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
			openSheet(h('div', null, h('h2', null, 'Rename the device'), inp,
				h('div', { class: 'row' }, h('button', { class: 'btn go', type: 'button', onclick: save }, 'Save'), h('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(); again(); } }, 'Cancel'))));
		};
		const row = (d) => h('div', { class: 'kv' },
			h('span', { class: 'ol' }, h('b', null, d.name, d.id === here ? ' · this device' : ''),
				h('span', null, [`paired ${ago(d.createdAt)}`, d.lastUsedAt ? `last used ${ago(d.lastUsedAt)}` : null, d.lastIp ? `from ${d.lastIp}` : null].filter(Boolean).join(' · '))),
			h('button', { class: 'pill-btn', type: 'button', 'aria-label': `Rename ${d.name}`, onclick: () => rename(d) }, 'Rename'),
			h('button', { class: 'pill-btn', type: 'button', 'aria-label': `${d.id === here ? 'Forget' : 'Remove'} ${d.name}`, onclick: () => remove(d) }, d.id === here ? 'Forget' : 'Remove'));
		return h('div', { id: 'devices-box' }, h('h3', null, 'Phones and other devices'),
			h('div', { class: 'sub mb-3' }, st.remote
				? 'A phone, tablet or another computer uses build on its remote address after pairing once with a code from this PC. It stays signed in until you remove it here; removing it closes its open pages at once.'
				: 'Remote access is off on this install (no remote port), so these devices cannot reach build now.'),
			st.devices.map(row),
			st.canPair ? h('div', { class: 'row mt-1' }, h('button', { class: 'btn go', type: 'button', onclick: () => (st.blocked ? blockedSheet(st, again) : pairSheet(st, again)) }, 'Pair a device'))
				: st.remote ? h('div', { class: 'sub mt-2' }, 'New devices are paired from build’s page on the PC itself.') : null);
	}

	// No phone can reach build yet (lib/remote-access.mjs pairBlocker: the remote port is not published, or build listens on loopback only):
	// say why and how to turn it on, instead of a QR code that cannot work. "Show a code anyway" for a port forwarded some other way.
	function blockedSheet(st, again) {
		openSheet(h('div', { id: 'pair-sheet' }, h('h2', null, 'No phone can reach build yet'),
			h('div', { class: 'sub mb-3' }, st.blocked.why),
			h('div', { class: 'sub mb-3' }, st.blocked.fix),
			h('div', { class: 'row mt-3 gap-2' }, h('button', { class: 'btn', type: 'button', onclick: () => pairSheet(st, again) }, 'Show a code anyway'),
				h('button', { class: 'btn go', type: 'button', onclick: () => { closeSheet(); again(); } }, 'Done'))));
	}

	// Pair a device: the code, its QR codes, a box for another address, and the wait for the device
	async function pairSheet(st, again) {
		let c; try { c = await api('POST', '/api/devices/pair-code', {}); } catch (e) { fail(e); return; }
		const known = new Set(st.devices.map((d) => d.id));
		const qrs = h('div', { class: 'pair-qrs' });
		const addQr = (base, svg) => qrs.append(h('figure', { class: 'pair-qr' }, h('img', { src: svgSrc(svg), alt: `QR code that opens ${base}/pair/ with this code`, width: '200', height: '200' }), h('figcaption', null, isTailnet(base) ? `${base} · Tailscale` : base)));
		for (const q of c.qrs) addQr(q.base, q.svg);
		const left = h('span'), status = h('div', { class: 'sub mt-2', role: 'status', 'aria-live': 'polite' });
		const codeEl = h('div', { class: 'pair-code', 'aria-label': `Pairing code ${c.code.split('').join(' ')}` }, c.code);
		const other = h('input', { class: 'field', type: 'text', placeholder: `e.g. ${c.base ? c.base.replace(/^https?:\/\//, '') : example(c).replace(/^https?:\/\//, '')}`, 'aria-label': 'Another address for this PC', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', inputmode: 'url' });
		const showOther = async () => {
			const base = cleanBase(other.value, c); if (!base) { fail(new Error(`Type the address the phone should open, like ${example(c)}.`)); return; }
			try { const r = await api('POST', '/api/devices/qr', { text: `${base}/pair/#${c.secret}` }); addQr(base, r.svg); other.value = ''; } catch (e) { fail(e); }
		};
		other.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); showOther(); } });
		// an address first and names after (the lan installers, 2026-12-16): say which is which, so the phone is paired on a name only when it finds it
		const isAddr = (b) => /^https?:\/\/(\[|\d+\.\d+\.\d+\.\d+(:|$))/.test(b);
		const named = c.qrs.length > 1 && isAddr(c.qrs[0].base) && c.qrs.some((q) => !isAddr(q.base) && !isTailnet(q.base)), tailnet = c.qrs.some((q) => isTailnet(q.base));
		const node = h('div', { id: 'pair-sheet' }, h('h2', null, 'Pair a device'),
			h('div', { class: 'sub mb-3' }, c.qrs.length ? 'Scan a QR code with the device’s camera (the one for the network it is on). Or open the address with /pair/ on the device and type the code.' : `Open this PC’s address with /pair/ on the device (for example ${example(c)}/pair/) and type the code, or type the address below for a QR code.`),
			named ? h('div', { class: 'sub mb-3 pair-names' }, 'The first code is this PC’s address: it works now. The others use its name, which keeps working when the PC’s address changes, if the phone’s network can find that name. If a name opens on the phone, pair with that one.') : null,
			tailnet ? h('div', { class: 'sub mb-3 pair-tailnet' }, 'The Tailscale code works from anywhere, on a phone with the Tailscale app signed in to your tailnet. Pair with it to keep using build away from this network.') : null,
			qrs, codeEl, h('div', { class: 'sub pair-note' }, 'Works once. ', left),
			h('div', { class: 'row mt-3 gap-2 ai-c' }, other, h('button', { class: 'btn sm', type: 'button', onclick: showOther }, 'Show QR')),
			status,
			// first-visit notes from a real Android test (2026-12-17): the warning comes before the page can offer the certificate
			c.ca ? h('div', { class: 'sub mt-3 pair-ca' }, 'The first time, the phone’s browser warns that the connection is not private: choose to continue (Advanced, then Proceed or Visit this website). The pairing page then offers this PC’s certificate. Before trusting it, check its SHA-256 fingerprint is exactly this: ',
				h('code', { class: 'pair-fp', 'aria-label': 'Certificate fingerprint' }, c.ca.fingerprint)) : null,
			h('div', { class: 'row mt-3' }, h('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(); again(); } }, 'Done')));
		openSheet(node);
		const open = () => node.isConnected && !node.closest('[hidden]');
		const tick = async () => {
			if (!open()) { api('DELETE', '/api/devices/pair-code', { secret: c.secret }).catch(() => {}); return; } // the sheet closed: give this code up (never a newer one)
			const ms = c.expiresAt - Date.now();
			left.textContent = ms > 0 ? `Runs out in ${Math.ceil(ms / 60000)} min.` : 'This code ran out: close this and pair again for a new one.';
			if (ms > 0 && !document.hidden) {
				try {
					const r = await api('GET', '/api/devices'), d = r.devices.find((x) => !known.has(x.id));
					if (d) { status.textContent = `Paired “${d.name}”. It can use build now.`; codeEl.classList.add('used'); left.textContent = 'Used.'; toast(`Paired “${d.name}”.`); return; }
				} catch { /* the next tick tries again */ }
			}
			if (ms > -60_000) setTimeout(tick, 2000);
		};
		tick();
	}
	return { devicesBox };
}
