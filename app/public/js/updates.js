// Updates (stage B of the packaged build's continuous deployment; lib/updates.mjs, routes/updates.mjs, docs/features/packaging.md "Updates").
// Settings → This device → Address and version shows one summary line and opens this sheet: version, channel (stable/edge), last check,
// the next update window, "Update now", "Pause updates", what's new after an update, a persistent notice when a host-mode runner changed,
// in host mode the host's Claude Code version (a warning when it is older than the SDK's, lib/claude-version.mjs),
// and the history (updated / rolled back and why). Only where the install has an updater sidecar: elsewhere GET /api/updates says
// `supported: false` and the summary stays empty. Loaded when App Settings opens (settings.js updMod()); nothing runs at load.
import { h, api, ago, toast, fail } from '/js/core.js';

const when = (t) => (t ? `${ago(t)}${/^(now)$/.test(ago(t)) ? '' : ' ago'}` : 'never');
const clock = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const PHASE = { preparing: 'Downloading the update…', waiting: 'Waiting until no chat or job is busy…', applying: 'Installing; this page reloads when it is done…' };

export function initUpdates(ctx) {
const { openSheet } = ctx;
const line = (v) => {
	if (!v.supported) return null;
	if (PHASE[v.phase]) return `${PHASE[v.phase]}${v.target ? ` (${v.target})` : ''}`;
	if (v.available) return `Update ${v.available.version} available`;
	return v.paused ? 'Updates paused' : v.lastCheck ? 'Up to date' : 'Not checked yet';
};
// the speech service's version beside the app's: it updates with the app (same release, same updater run), so a difference means it did not
function voiceRow(v) {
	const s = v.voice;
	if (!s) return [h('div', { class: 'sub', id: 'updates-voice' }, 'Voice service: not running (voice is off, or still starting)')];
	if (s.state === 'differs') return [h('div', { class: 'sub note bad mt-3', id: 'updates-voice' }, `The voice service runs ${s.version}, the app ${v.version}. It normally updates with the app: check the voice container (docker compose ps) or update again.`)];
	return [h('div', { class: 'sub', id: 'updates-voice' }, `Voice service ${s.version || 'dev'}${s.stt ? ` · ${s.stt}` : ''}${s.turn ? ' · Smart Turn' : ''}`)];
}

/* The summary row inside Address and version: empty (nothing at all) without an updater. */
function updatesSummary(box) {
	api('GET', '/api/updates').then((v) => {
		if (!v.supported) return;
		box.replaceChildren(h('div', { class: 'sub' }, `Updates: ${line(v)} · ${v.channel}${v.mode !== 'auto' ? ` · ${v.mode}` : ''}`),
			v.runnerNotice ? h('div', { class: 'sub note bad' }, v.runnerNotice.text) : null,
			v.claude?.state === 'older' ? h('div', { class: 'sub note bad', id: 'updates-claude-old' }, v.claude.text) : null,
			h('button', { class: 'pill-btn mt-2', id: 'updates-open', type: 'button', onclick: () => updatesSheet() }, v.whatsNew ? 'Updates · what is new' : 'Updates'));
	}, () => {});
	return box;
}
async function post(path, body) { try { return await api('POST', path, body || {}); } catch (e) { fail(e); return null; } }

function updatesSheet() {
	const root = h('div', { id: 'updates-sheet' }), body = h('div', null, h('div', { class: 'sub' }, 'Loading…'));
	root.append(h('h2', null, 'Updates'), body);
	openSheet(root);
	let timer = null;
	const stop = () => clearTimeout(timer);
	const paint = (v) => {
		if (!root.isConnected) return stop();
		if (!v.supported) { body.replaceChildren(h('div', { class: 'sub' }, `Version ${v.version || 'dev'}. Nothing updates this install from here (${v.reason || 'no updater'}).`), ...voiceRow(v)); return; }
		const busy = Boolean(PHASE[v.phase]) || v.updaterOk === false;
		const rows = [];
		if (v.updaterOk === false) rows.push(h('div', { class: 'sub note bad', id: 'updates-setup' }, 'The updater is not set up for this folder yet: run install.sh (install.ps1 on Windows) once, then reload.'));
		rows.push(h('div', { class: 'sub' }, `Version ${v.version}${v.mode !== 'auto' ? ` · updates: ${v.mode === 'notify' ? 'tell only' : 'off'} (UPDATE_MODE in .env)` : ''}`));
		rows.push(...voiceRow(v));
		if (v.runnerNotice) rows.push(h('div', { class: 'sub note bad mt-3', id: 'updates-runner' }, v.runnerNotice.text), h('button', { class: 'pill-btn mt-2', type: 'button', onclick: async () => { const r = await post('/api/updates/dismiss', { what: 'runner' }); if (r) paint(r); } }, 'Done, hide this'));
		if (v.claude?.have) rows.push(h('div', { class: v.claude.state === 'older' ? 'sub note bad mt-3' : 'sub', id: 'updates-claude' }, v.claude.state === 'older' ? v.claude.text : `Claude Code ${v.claude.have} on this computer${v.claude.expect && v.claude.state !== 'same' ? ` (this build ships ${v.claude.expect}; newer is fine)` : ''}`));
		if (v.whatsNew) rows.push(h('h3', { class: 'mt-3' }, `What's new in ${v.whatsNew.version}`), h('ul', { id: 'updates-new' }, ...v.whatsNew.changes.map((c) => h('li', null, c))),
			h('button', { class: 'pill-btn mt-2', type: 'button', onclick: async () => { const r = await post('/api/updates/dismiss', { what: 'whatsnew' }); if (r) paint(r); } }, 'Got it'));
		rows.push(h('h3', { class: 'mt-3' }, 'Channel'),
			h('div', { class: 'cpick' }, h('div', { class: 'cpick-chips', role: 'radiogroup', 'aria-label': 'Update channel' }, ['stable', 'edge'].map((c) => h('button', { type: 'button', class: 'btn-chip' + (v.channel === c ? ' on' : ''), role: 'radio', 'aria-checked': String(v.channel === c), disabled: busy,
				title: c === 'stable' ? 'Releases that ran a day on the maker\'s own install first' : 'Every release that passes the checks, as soon as it is out',
				onclick: async () => { if (v.channel === c) return; const r = await post('/api/updates/channel', { channel: c }); if (r) { toast(`Following ${c}.`); paint(r); } } }, c)))));
		rows.push(h('h3', { class: 'mt-3' }, 'Status'), h('div', { class: 'sub', id: 'updates-status' }, line(v)),
			h('div', { class: 'sub' }, `Last check ${when(v.lastCheck)}${v.lastCheckError ? ` (failed: ${v.lastCheckError})` : ''}`),
			h('div', { class: 'sub' }, v.window ? `Updates install ${v.window} local time${v.inWindow ? ' (now)' : v.nextWindow ? `, next ${clock(v.nextWindow)}` : ''}, or at once when nothing has been busy for ${v.idleMin} minutes.` : `Updates install when nothing has been busy for ${v.idleMin} minutes.`),
			h('div', { class: 'sub' }, 'An update never cuts a working chat short: new messages wait until the work is done (at most 45 minutes, then it tries again later).'));
		rows.push(h('div', { class: 'row gap-2 mt-3' },
			h('button', { class: 'pill-btn', id: 'updates-now', type: 'button', disabled: busy, onclick: async () => { const r = await post('/api/updates/now'); if (r) { toast(r.upToDate ? 'Already up to date.' : 'Updating when no chat is busy.'); paint(r); poll(); } } }, v.available ? `Update to ${v.available.version} now` : 'Check and update now'),
			h('button', { class: 'pill-btn', id: 'updates-pause', type: 'button', disabled: busy, onclick: async () => { const r = await post('/api/updates/pause', { paused: !v.paused }); if (r) paint(r); } }, v.paused ? 'Resume updates' : 'Pause updates'),
			h('button', { class: 'pill-btn', type: 'button', disabled: busy, onclick: async () => { const r = await post('/api/updates/check'); if (r) paint(r); } }, 'Check now'),
			v.phase === 'waiting' ? h('button', { class: 'pill-btn', type: 'button', onclick: async () => { await post('/api/updates/cancel'); toast('Cancelled; it will try again later.'); } }, 'Cancel') : null));
		if (v.available) rows.push(h('h3', { class: 'mt-3' }, `Update ${v.available.version}`), h('ul', null, ...(v.available.changes.length ? v.available.changes : ['No notes for this release.']).map((c) => h('li', null, c))));
		rows.push(h('h3', { class: 'mt-3' }, 'History'));
		rows.push(v.history.length ? h('div', { id: 'updates-history' }, v.history.map((e) => h('div', { class: 'sub' }, `${ago(e.at) === 'now' ? 'Just now' : `${ago(e.at)} ago`} · ${e.type}${e.to ? ` ${e.to}` : ''}${e.from && e.type === 'updated' ? ` (from ${e.from})` : ''}${e.reason ? `: ${e.reason}` : ''}`))) : h('div', { class: 'sub' }, 'Nothing yet.'));
		if (v.bad?.length) rows.push(h('div', { class: 'sub mt-2' }, `Skipped until a newer release: ${v.bad.join(', ')}`));
		body.replaceChildren(...rows.filter(Boolean));
	};
	const poll = () => { stop(); timer = setTimeout(async () => { if (!root.isConnected) return; try { const v = await api('GET', '/api/updates'); paint(v); if (PHASE[v.phase]) poll(); } catch { poll(); } }, 3000); };
	api('GET', '/api/updates').then((v) => { paint(v); if (PHASE[v.phase]) poll(); }, (e) => body.replaceChildren(h('div', { class: 'sub' }, `Could not read it (${e.message}).`)));
}
return { updatesSummary, updatesSheet };
}
