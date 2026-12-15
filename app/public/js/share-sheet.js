// The chat's public sharing in its settings sheet (Ben, 2026-12-10: "for the chat settings page, let's not group the public link and the
// icon in 'more'; make them discrete concise menu listings to disclose more. public link should also have a share button in ios"). Loaded
// on first use from js/chat-sheets.js (no boot request). Each part is its own row (discloseRow, js/sheets.js: icon, label, one-line state,
// chevron) that opens its details on a tap, click, Enter or Space:
//   Public link        Off / On / On, but Public links are off in Settings  -> the link with Copy and Share, New link, Stop sharing
//   Suggestions        (with a link) Allowed / Off                         -> what it does and its switch
//   Desktops           (with a link) Off / On · N shown                    -> js/chat-sheets' old deskBox: switch, each desktop, Pause
//   Shared replies and files   None / N active                         -> each one-reply or one-file link with Copy, Share, Revoke
// Routes as before (lib/share.mjs, POST /api/sessions/:id/share). shareOut() is the one Share action (also js/item-links.js): the iPhone
// app's own share sheet (UIActivityViewController, when the app says it has one: window.buildNative.share), else the browser's
// (navigator.share: iOS Safari, macOS Safari), else the link is copied.
import { h, api, toast, fail } from '/js/core.js';
import { askConfirm } from '/js/confirm.js';
import { icon } from '/js/icons.js';
import { discloseRow } from '/js/sheets.js';

export async function copyText(text, done = 'Link copied.', { quiet = false } = {}) {
	try { await navigator.clipboard.writeText(text); toast(done); return true; } catch { if (!quiet) toast(text); return false; } // no clipboard (http, an old browser): the toast shows it to copy by hand; quiet: the caller offers its own way
}
// the share sheet for a link: title = what link previews would show (the chat's or the item's title, never its content)
// blocked: answer 'blocked' instead of copying when the browser refuses for want of a tap (the tap was spent on a dialog and a wait)
export async function shareOut({ url, title }, { blocked = false } = {}) {
	const app = window.webkit?.messageHandlers?.build;
	if (app && window.buildNative?.share) { try { app.postMessage({ t: 'share', url, title: title || '' }); return 'app'; } catch {} }
	if (navigator.share) {
		try { await navigator.share({ url, title: title || undefined }); return 'shared'; }
		catch (e) { if (e?.name === 'AbortError') return 'cancelled'; if (blocked && e?.name === 'NotAllowedError') return 'blocked'; } // closed without picking: nothing else to do
	}
	if (blocked) return (await copyText(url, 'Public link made and copied.', { quiet: true })) ? 'copied' : 'blocked';
	await copyText(url); return 'copied';
}
/* No public link yet (Ben, 2026-12-14: "In build, clicking share should prompt to make a public link for a chat"): ask, with the same words
   as the chat's settings, then make it. -> the chat's link ({ url, enabled }) or null (he said no, or it failed). on: the Public links switch */
export async function makeChatLink(chat, { on = true } = {}) {
	if (!(await askConfirm({ title: 'Make a public link for this chat?', body: `Anyone with the link can read this whole chat over the internet, including thinking, commands and their output, and watch it live. Nothing can be sent from it. You can stop sharing any time in the chat\u2019s settings (Public link).${on ? '' : ' Public links are off in App Settings, so the link will not open until you turn them on there.'}`, ok: 'Make public link' }))) return null;
	try { const l = await api('POST', `/api/sessions/${chat}/share`, { on: true }); return l?.url ? l : null; } catch (e) { fail(e); return null; }
}
// what to do with a link just made: share or copy it now if the browser still allows it, else a toast with one tap to do it
export async function afterMade(url, { title = '', share = false } = {}) {
	if (share) { if ((await shareOut({ url, title }, { blocked: true })) === 'blocked') toast('Public link made.', { label: canShare() ? 'Share' : 'Copy link', run: () => shareOut({ url, title }) }); return; }
	if (!(await copyText(url, 'Public link made and copied.', { quiet: true }))) toast('Public link made.', { label: 'Copy link', run: () => copyText(url) });
}
// Share only where a share sheet exists (a phone, Safari, the app); Copy is always there (the desktop fallback)
export const canShare = () => Boolean((window.webkit?.messageHandlers?.build && window.buildNative?.share) || navigator.share);

const DESK_WORD = { live: 'shown now', idle: 'not in use: hidden', hidden: 'hidden until you confirm it', paused: 'paused', off: 'off' };

/* st: the chat's status (id, title). Answers a .mlist with the rows; they fill in once /api/share answers. onState(link) as before. */
export function shareRows(st, { onState = null, title = () => st.title || 'Untitled chat', extraRows = [] } = {}) {
	const id = st.id, list = h('div', { class: 'mlist sharelist' });
	let L = null, loadErr = ''; // L: { shared, enabled, url, suggest, desk, paused, desks }
	const act = (body, msg) => api('POST', `/api/sessions/${id}/share`, body).then((r) => { toast(msg); paint(r); }, fail);
	const linkState = () => !L ? 'Checking…' : !L.shared ? 'Off' : L.enabled ? 'On' : 'On, but switched off in Settings';
	const link = discloseRow({ id: 'share-link', ico: icon('globe', 18), label: 'Public link', state: 'Checking…', title: 'Anyone with the link can read this chat', body: () => {
		if (!L) return h('div', { class: 'sub' }, loadErr ? `Could not check: ${loadErr}` : 'Checking…');
		if (!L.shared) return [h('div', { class: 'sub mnote' }, 'A public link lets anyone who has it read this whole chat over the internet, including thinking, commands and their output, and watch it live. Nothing can be sent from it.'),
			h('div', { class: 'row' }, h('button', { class: 'btn sm go', type: 'button', id: 'share-make', onclick: () => act({ on: true }, L.enabled ? 'Public link made.' : 'Link made. Public links are off in App Settings, so it does not open yet.') }, 'Make a public link'),
				// Share with no link yet: asks first, then makes it and opens the share sheet (Ben, 2026-12-14)
				canShare() ? h('button', { class: 'btn sm', type: 'button', id: 'share-make-share', title: 'Make the public link and share it', onclick: async () => { const l = await makeChatLink(id, { on: Boolean(L.enabled) }); if (!l) return; paint(l); afterMade(l.url, { title: title(), share: true }); } }, icon('share', 16), 'Share\u2026') : null)];
		const field = h('input', { class: 'field', type: 'text', readonly: true, value: L.url, 'aria-label': 'Public link', id: 'share-url', onfocus: (e) => e.target.select() });
		return [h('div', { class: 'namerow' }, field,
				h('button', { class: 'btn sm', type: 'button', id: 'share-copy', title: 'Copy the link', onclick: () => copyText(L.url) }, icon('copy', 16), 'Copy'),
				canShare() ? h('button', { class: 'btn sm', type: 'button', id: 'share-share', title: 'Share the link (Messages, Mail, AirDrop…)', onclick: () => shareOut({ url: L.url, title: title() }) }, icon('share', 16), 'Share') : null),
			h('div', { class: 'sub mnote' }, L.enabled ? 'Live: anyone with this link can read the whole chat, including commands and their output. Link previews show only the chat’s name.' : 'Public links are OFF in App Settings: this link does not open until you turn them on there.'),
			h('div', { class: 'row' },
				h('button', { class: 'btn sm', type: 'button', id: 'share-new', title: 'The current link stops working and a new one replaces it', onclick: () => act({ on: true, fresh: true }, 'New link made. The old one no longer opens.') }, 'New link'),
				h('button', { class: 'btn sm warn', type: 'button', id: 'share-stop', onclick: async () => { if (await askConfirm({ title: 'Stop sharing this chat?', body: 'Anyone with the link loses access. Making the link again gives a new address.', ok: 'Stop sharing', danger: true })) act({ on: false }, 'Stopped sharing this chat. The link no longer opens.'); } }, 'Stop sharing'))];
	} });
	const sug = discloseRow({ id: 'share-sug', ico: icon('suggest', 18), label: 'Suggestions', body: () => [
		h('div', { class: 'sub mnote' }, 'People with the link can suggest a message. Nothing reaches Claude until you tap Send on it here; you get a push when one arrives.'),
		h('button', { type: 'button', class: 'ultra' + (L.suggest ? ' on' : ''), id: 'share-suggest', role: 'switch', 'aria-checked': String(Boolean(L.suggest)), onclick: () => act({ suggest: !L.suggest }, L.suggest ? 'Suggestions are off for this link.' : 'People with the link can now suggest messages. Each waits for you above the message box.') },
			h('span', { class: 'sw' }), h('b', null, 'Allow suggestions'))] });
	const desk = discloseRow({ id: 'share-desks', ico: icon('desktop', 18), label: 'Desktops on the link', body: () => deskBox(L, act) });
	function paint(l) {
		L = l; onState?.(l);
		link.set(linkState()); link.refresh();
		sug.set(L.suggest ? 'Allowed' : 'Off'); sug.refresh();
		const shown = (L.desks || []).filter((d) => d.state === 'live').length;
		desk.set(!L.desk ? 'Off' : L.paused ? 'Paused' : shown ? `On · ${shown} shown` : 'On'); desk.refresh();
		for (const r of [sug, desk]) { r.el.hidden = !L.shared; if (!L.shared && r.isOpen()) r.open(false); }
	}
	sug.el.hidden = desk.el.hidden = true;
	list.append(link.el, sug.el, desk.el, itemLinksRow(st), ...extraRows);
	api('GET', '/api/share').then((r) => paint((r?.links || []).find((x) => x.id === id) || { shared: false, enabled: Boolean(r?.enabled) }), (e) => { onState?.(null); loadErr = e.message; link.set('Could not check'); L = null; link.refresh(); });
	return list;
}

/* the chat's desktops on its link (lib/share-desk.mjs; Ben, 2026-12-03): view only, shown while in use; a tunnel machine or RDP/VNC
   session only after he confirms it past a warning; Pause holds every stream. Moved here unchanged from js/chat-sheets.js. */
function deskBox(l, act) {
	const on = l.desk, list = l.desks || [];
	const sw = h('button', { type: 'button', class: 'ultra' + (on ? ' on' : ''), id: 'share-desk', role: 'switch', 'aria-checked': String(Boolean(on)), onclick: async () => {
		if (on) return act({ desk: false }, 'Desktops are no longer on the public link.');
		if (await askConfirm({ title: 'Show this chat’s desktops on the link?', body: 'Anyone with the link can watch them live, view only, while they are in use (you have one open, or Claude used it in the last 10 minutes). Tunnel machines and remote sessions started with remote_connect stay hidden until you confirm each one; anything else on a desktop (a remote client Claude starts by hand included) shows as it is.', ok: 'Show desktops' })) act({ desk: true }, 'Desktops are on the public link while they are in use.');
	} }, h('span', { class: 'sw' }), h('b', null, 'Show desktops'), h('span', { class: 'od' }, 'People with the link can watch this chat’s desktops, view only, while they are in use. You see who is watching on the desktop itself.'));
	if (!on) return sw;
	const rows = list.map((d) => h('div', { class: 'deskrow' }, h('b', null, d.name), h('span', { class: 'sub' }, ` ${d.viewers ? `${d.viewers} watching` : DESK_WORD[d.state] || d.state}`),
		d.needsOk ? h('button', { class: 'btn sm' + (d.ok ? '' : ' warn'), type: 'button', onclick: async () => {
			if (d.ok) return act({ deskOk: d.key, on: false }, `${d.name} is hidden from the link again.`);
			if (await askConfirm({ title: `Show ${d.name} on the public link?`, body: `This shows ${d.name} live to anyone with the link: whatever is on that screen, including sign-in screens, password managers, e-mail, chats and work data. Anyone watching can record it. Work machines may be covered by your employer's rules. Viewers can only watch.`, ok: 'Show it', danger: true })) act({ deskOk: d.key, on: true }, `${d.name} is shown while it is in use.`);
		} }, d.ok ? 'Hide' : 'Show…') : null));
	return h('div', { class: 'deskbox' }, sw, ...rows,
		h('div', { class: 'row' }, h('button', { class: 'btn sm', type: 'button', id: 'share-pause', onclick: () => act({ paused: !l.paused }, l.paused ? 'Desktops are shown again.' : 'Paused: viewers see "Paused" until you resume.') }, l.paused ? 'Resume desktops' : 'Pause desktops')));
}

/* ---------- a public link to ONE reply or ONE file (lib/share-items.mjs, routes/share-items.mjs; Ben, 2026-12-10) ----------
   req: { kind: 'reply', session, ref } | { kind: 'file', session, path }. The sheet checks it first (the server reads it and scans it for
   secrets into a draft), shows what will be shared and every finding (masked), and makes the link only from that same draft: with
   findings, or content that cannot be checked, only after he ticks "share it anyway" (or picks "Remove them" for a reply or a text file).
   Then the link with Copy, Share and Revoke. sheets: { openSheet, closeSheet } (js/chat-sheets.js hands them in). */
const DAYS = [[0, 'Never'], [1, '1 day'], [7, '7 days'], [30, '30 days']];
const VIEW_WORD = { markdown: 'rendered Markdown', text: 'text with code colours', csv: 'a table', image: 'a picture', audio: 'an audio player', video: 'a video player', pdf: 'its pages', office: 'its pages', model: 'a 3D model you can turn', download: 'a download (no preview)', reply: 'the reply, as in the chat' };
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
export function shareItemFlow(req, { openSheet, closeSheet }) {
	const what = req.kind === 'reply' ? 'reply' : 'file', head = h('h2', null, `Share this ${what} publicly`);
	const box = h('div', { class: 'sishare', id: 'share-item' }, head, h('div', { class: 'sub', role: 'status' }, 'Checking it for secrets…'));
	openSheet(box);
	api('POST', '/api/share-items/check', req.kind === 'reply' ? { session: req.session, ref: req.ref } : { session: req.session || undefined, path: req.path })
		.then(paint, (e) => box.replaceChildren(head, h('div', { class: 'sub err', role: 'alert' }, `Could not share it: ${e.message}`)));
	function paint(d) {
		const st = { days: 0, redact: false, ok: false };
		const title = h('input', { class: 'field', type: 'text', id: 'share-item-title', value: d.title, maxlength: '120', 'aria-label': 'Title for link previews' });
		const days = h('div', { class: 'segrow', role: 'radiogroup', 'aria-label': 'Link works for' }, DAYS.map(([n, w]) => h('button', { type: 'button', class: 'segbtn' + (n === st.days ? ' on' : ''), role: 'radio', 'aria-checked': String(n === st.days), 'data-days': n, onclick: (e) => { st.days = n; for (const b of days.children) { const on = b === e.currentTarget; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } } }, w)));
		const found = d.findings.length, risky = () => (found && !st.redact) || !d.checked || d.partial || st.left;
		const ok = h('input', { type: 'checkbox', id: 'share-item-ok', onchange: () => { st.ok = ok.checked; sync(); } });
		const okRow = h('label', { class: 'sicheck' }, ok, h('span', null, found ? 'I looked at these: share it anyway' : 'Share it anyway'));
		const go = h('button', { class: 'btn go', type: 'button', id: 'share-item-make', onclick: make }, 'Make public link');
		const sync = () => { okRow.hidden = !risky(); go.disabled = risky() && !st.ok; go.classList.toggle('warn', risky()); };
		const redact = d.canRedact ? h('div', { class: 'segrow', role: 'radiogroup', 'aria-label': 'What to do with them' }, [[false, 'Share as it is'], [true, 'Remove them ([redacted])']].map(([v, w]) => h('button', { type: 'button', class: 'segbtn' + (v === st.redact ? ' on' : ''), role: 'radio', 'aria-checked': String(v === st.redact), id: v ? 'share-item-redact' : null, onclick: (e) => { st.redact = v; for (const b of redact.children) { const on = b === e.currentTarget; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } sync(); } }, w))) : null;
		const findings = found ? h('div', { class: 'siwarn', role: 'alert', id: 'share-item-findings' },
			h('b', null, found === 1 ? 'This looks like it holds a secret' : `This looks like it holds ${found} secrets`),
			h('ul', null, d.findings.slice(0, 12).map((f) => h('li', null, h('b', null, f.kind), ` · line ${f.line} · `, h('code', null, f.sample)))),
			found > 12 ? h('div', { class: 'sub' }, `and ${found - 12} more`) : null,
			h('div', { class: 'sub' }, 'Anyone with the link could read them. Remove them first, or share it only if they are not real or not yours to protect.'), redact)
			: !d.checked ? h('div', { class: 'siwarn', id: 'share-item-unchecked' }, h('b', null, 'This file cannot be checked for secrets'), h('div', { class: 'sub' }, 'A picture, recording, video or 3D model can still show one, and so can text that does not read as text. Look at it before you share it.'))
			: d.partial ? h('div', { class: 'siwarn', id: 'share-item-partial' }, h('b', null, 'Only the page text was checked'), h('div', { class: 'sub' }, 'Nothing was found in the text of its pages, but a PDF can also carry attachments, form data and earlier versions that are not checked, and anyone can download it. Share it only if you know what is in it.'))
			: h('div', { class: 'sub siok', id: 'share-item-clean' }, icon('check', 14), ' Checked: nothing that looks like a key, token, password or card number.');
		box.replaceChildren(head,
			h('div', { class: 'siwhat' }, d.kind === 'reply' ? h('div', { class: 'think scroll-short' }, d.preview + (d.size > 600 ? '…' : '')) : h('div', null, h('b', null, d.name), h('span', { class: 'sub' }, ` · ${size(d.size)}`)),
				h('div', { class: 'sub' }, `Shown as ${VIEW_WORD[d.view] || d.view}, as it is now: later changes ${d.kind === 'reply' ? 'to the chat' : 'to the file'} do not reach the link. Nothing else from the chat is on it.`)),
			findings,
			h('h3', null, 'Title'), title, h('div', { class: 'sub mnote' }, 'Link previews (Messages, Slack…) show only this title, never the content.'),
			h('h3', null, 'Link works for'), days,
			d.on ? '' : h('div', { class: 'sub mnote' }, 'Public links are OFF in App Settings: the link will not open until you turn them on there.'), // '' not null: replaceChildren draws null as the text "null"
			okRow, h('div', { class: 'row' }, go));
		sync();
		async function make() {
			go.disabled = true;
			try {
				const l = await api('POST', '/api/share-items', { draft: d.draft, title: title.value, days: st.days, confirm: risky() ? st.ok : false, redact: st.redact });
				done(l);
			} catch (e) {
				toast(e.message);
				if (st.redact && /could not be removed/i.test(e.message)) { st.left = true; okRow.querySelector('span').textContent = 'Some could not be removed: share it anyway'; } // the tick shows (risky), so he is not stuck
				else if (st.redact && /Could not remove/i.test(e.message)) { st.redact = false; for (const b of redact?.children || []) { const on = b.id !== 'share-item-redact'; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } } // removing failed outright: back to "Share as it is" (with its tick)
				sync(); go.disabled = risky() && !st.ok;
			}
		}
	}
	function done(l) {
		const field = h('input', { class: 'field', type: 'text', readonly: true, value: l.url, id: 'share-item-url', 'aria-label': 'Public link', onfocus: (e) => e.target.select() });
		box.replaceChildren(h('h2', null, `Public link to this ${what}`),
			h('div', { class: 'namerow' }, field, h('button', { class: 'btn sm', type: 'button', id: 'share-item-copy', onclick: () => copyText(l.url) }, icon('copy', 16), 'Copy'),
				canShare() ? h('button', { class: 'btn sm', type: 'button', id: 'share-item-share', onclick: () => shareOut({ url: l.url, title: l.title }) }, icon('share', 16), 'Share') : null),
			h('div', { class: 'sub mnote' }, `${l.expires ? `Works until ${new Date(l.expires).toLocaleString()}` : 'Works until you revoke it'}${l.enabled ? '' : ' · Public links are OFF in App Settings, so it does not open yet'}. Listed in this chat’s settings (Share) and in App Settings → Public links.`),
			h('div', { class: 'row' }, h('button', { class: 'btn sm warn', type: 'button', id: 'share-item-revoke', onclick: async () => { if (await revokeItem(l)) closeSheet(); } }, 'Revoke'), h('button', { class: 'btn sm', type: 'button', onclick: closeSheet }, 'Done')));
		requestAnimationFrame(() => field.select());
	}
}
export async function revokeItem(l) {
	if (!(await askConfirm({ title: 'Revoke this public link?', body: `“${l.title}” stops opening at once, for everyone. Its copy is deleted. A new link would have a new address.`, ok: 'Revoke', danger: true }))) return false;
	try { await api('DELETE', `/api/share-items/${l.token}`); toast('Revoked. The link no longer opens.'); return true; } catch (e) { fail(e); return false; }
}
// the active reply and file links: of one chat (session) or all of them; each with Copy, Share, Open (its chat) and Revoke
export function itemLinksList({ session = null, open = null } = {}) {
	const box = h('div', { class: 'silist', id: session ? 'share-items-chat' : 'share-items-all' }, h('div', { class: 'sub' }, 'Checking…'));
	const load = () => api('GET', `/api/share-items${session ? `?session=${session}` : ''}`).then(paint, (e) => box.replaceChildren(h('div', { class: 'sub' }, `Could not check: ${e.message}`)));
	const paint = (r) => {
		const links = r?.links || [];
		box.onCount?.(links.length);
		if (!links.length) return box.replaceChildren(h('div', { class: 'sub' }, session ? 'No reply or file of this chat is shared on its own. Share one from a reply’s ⋯ menu or a file’s header.' : 'No reply or file is shared on its own.'));
		box.replaceChildren(...links.map((l) => h('div', { class: 'opt sirow' },
			h('span', { class: 'ol' }, h('b', null, l.title), h('span', null, [l.kind === 'reply' ? 'Reply' : 'File', l.views ? `${l.views} view${l.views === 1 ? '' : 's'}` : 'not opened yet', l.expires ? `until ${new Date(l.expires).toLocaleDateString()}` : 'no expiry', l.findings ? 'shared despite a warning' : null, l.redacted ? 'secrets removed' : null].filter(Boolean).join(' · '))),
			h('button', { class: 'pill-btn', type: 'button', title: 'Copy the link', onclick: () => copyText(l.url) }, 'Copy'),
			canShare() ? h('button', { class: 'pill-btn', type: 'button', onclick: () => shareOut({ url: l.url, title: l.title }) }, 'Share') : null,
			open && l.session ? h('button', { class: 'pill-btn', type: 'button', onclick: () => open(l) }, 'Open') : null,
			h('button', { class: 'pill-btn warn', type: 'button', onclick: async () => { if (await revokeItem(l)) load(); } }, 'Revoke'))));
	};
	load();
	return box;
}
// the chat sheet's row for them (shareRows extraRows): its state is how many are active
export function itemLinksRow(st) {
	let list = null;
	const r = discloseRow({ id: 'share-items-row', ico: icon('link', 18), label: 'Shared replies and files', state: '…', body: () => (list = itemLinksList({ session: st.id }), list.onCount = (n) => r.set(n ? `${n} active` : 'None'), list) });
	api('GET', `/api/share-items?session=${st.id}`).then((x) => { const n = (x?.links || []).length; r.set(n ? `${n} active` : 'None'); }, () => r.set('?'));
	return r.el;
}
