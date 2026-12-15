/* On Ben's own views of a desktop (the Desktop tab, the dock beside a chat, a popped-out window): whether it is on a chat's public
   link (lib/share-desk.mjs; Ben, 2026-12-03). GET /api/desktop gives each desktop `public` = null or { viewers, chats: [{ session,
   state: live | idle | hidden | paused, key, needsOk, viewers }] }.
   - someone watching: a red outline round the picture and a red "Public · N watching" pill;
   - shown on the link but nobody watching: a quiet "Public" pill (anyone with the link would see it now);
   - paused: an amber "Public · paused" pill;
   - a tunnel machine or RDP/VNC session waiting for his confirmation: an amber bar "Hidden from the public link · Show it…" with the warning.
   Every pill opens a sheet: Pause / Resume, Stop showing desktops, Stop sharing this chat. */
const WARN = (name) => `This shows ${name} live to anyone with the chat's public link: whatever is on that screen, including sign-in screens, password managers, e-mail, chats and work data. Anyone watching can record it. Work machines may be covered by your employer's rules. Viewers can only watch: nothing they do reaches the machine.`;

export function paintPublic(d, { $, h, api, sheet, note, reload }) {
	const pill = $('pubpill'), ask = $('pubask'), html = document.documentElement;
	const p = d?.public, chats = p?.chats || [];
	const c = chats.find((x) => x.viewers) || chats.find((x) => x.state === 'live') || chats.find((x) => x.state === 'paused') || null;
	const waiting = chats.find((x) => x.state === 'hidden');
	html.classList.toggle('pubwatched', Boolean(p?.viewers));
	pill.hidden = !c;
	if (c) {
		const n = p.viewers;
		pill.className = 'pill pub' + (n ? ' watched' : c.state === 'paused' ? ' paused' : '');
		pill.replaceChildren(n ? h('span', { class: 'dot', 'aria-hidden': 'true' }) : null, c.state === 'paused' ? 'Public · paused' : n ? `Public · ${n} watching` : 'Public');
		pill.title = n ? `${n} ${n === 1 ? 'person is' : 'people are'} watching this desktop through the chat's public link` : c.state === 'paused' ? 'The chat\'s public link has its desktops paused' : 'Shown on the chat\'s public link: anyone with it can watch right now';
		pill.onclick = () => menu(c, d, { h, api, sheet, note, reload });
	}
	ask.hidden = !waiting;
	if (waiting) {
		const name = d.kind === 'tunnel' ? d.display : d.remote ? `${d.remote.protocol.toUpperCase()} · ${d.remote.host}` : 'this desktop';
		ask.replaceChildren(h('span', null, `Hidden from the chat's public link (${d.kind === 'tunnel' ? 'a tunnel machine' : d.remote ? 'a remote session' : 'docked here from elsewhere'}).`),
			h('button', { type: 'button', class: 'btn quiet', onclick: () => {
				const close = sheet(h('h3', null, `Show ${name} on the public link?`), h('p', { class: 'hint warnline' }, WARN(name)),
					h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => close() }, 'Keep it hidden'),
						h('button', { type: 'button', class: 'btn danger', id: 'pubok', onclick: async () => { close(); try { await api('POST', `/api/sessions/${waiting.session}/share`, { deskOk: waiting.key, on: true }); note(`${name} is now shown on the public link while it is in use.`); reload(); } catch (e) { note(e.message, 5000); } } }, 'Show it')));
			} }, 'Show it…'));
	}
}
function menu(c, d, { h, api, sheet, note, reload }) {
	const post = async (body, msg) => { close(); try { await api('POST', `/api/sessions/${c.session}/share`, body); note(msg); reload(); } catch (e) { note(e.message, 5000); } };
	const n = d.public?.viewers || 0;
	const close = sheet(h('h3', null, 'On the chat\'s public link'),
		h('p', { class: 'hint' }, n ? `${n} ${n === 1 ? 'person is' : 'people are'} watching this desktop right now. They can only watch: nothing they do reaches it.` : c.state === 'paused' ? 'Paused: people with the link see "Paused by the chat\'s owner".' : 'Anyone with the chat\'s public link can watch this desktop while it is in use (you have it open, or Claude used it in the last 10 minutes).'),
		h('div', { class: 'row' },
			c.state === 'paused' ? h('button', { type: 'button', class: 'btn', id: 'pubresume', onclick: () => post({ paused: false }, 'Desktops are shown on the public link again.') }, 'Resume')
				: h('button', { type: 'button', class: 'btn', id: 'pubpause', onclick: () => post({ paused: true }, 'Paused: viewers see "Paused" until you resume.') }, 'Pause public view'),
			c.needsOk ? h('button', { type: 'button', class: 'btn', onclick: () => post({ deskOk: c.key, on: false }, 'This machine is hidden from the public link again.') }, 'Hide this machine') : null,
			h('button', { type: 'button', class: 'btn', id: 'pubdeskoff', onclick: () => post({ desk: false }, 'Desktops are no longer on the public link.') }, 'Stop showing desktops'),
			h('button', { type: 'button', class: 'btn danger', onclick: () => { close(); const c2 = sheet(h('h3', null, 'Stop sharing this chat?'), h('p', { class: 'hint' }, 'Anyone with the link loses access to the whole chat. Making the link again gives a new address.'),
				h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => c2() }, 'Keep sharing'), h('button', { type: 'button', class: 'btn danger', onclick: () => { c2(); post({ on: false }, 'Stopped sharing the chat. The link no longer opens.'); } }, 'Stop sharing'))); } }, 'Stop sharing this chat'),
			h('button', { type: 'button', class: 'btn', onclick: () => close() }, 'Close')));
}
