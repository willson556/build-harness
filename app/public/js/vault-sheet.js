// "Secrets for this chat" (Ben, 2026-12-06: "should be able to control and audit the secrets access per chat in this chat page"), opened
// from the chat's settings sheet and loaded on first use (js/chat-sheets.js vaultMod(): no boot request or bytes). The daemon is the
// vault (workspace/build-vault, lib/vault.mjs); this shows what THIS chat may use: its live grants (with Revoke), the vault's secrets
// (with "Allow for this chat" to pre-approve one) and the audit of this chat's uses. GET /api/sessions/<id>/vault, POST .../vault/grant
// and .../vault/revoke (routes/vault.mjs). Never a value: the vault never sends one. Its few styles are added by initVaultSheet.
import { h, api, ago, trunc, toast, fail } from '/js/core.js';
import { askConfirm } from '/js/confirm.js';
import { signed } from '/js/faceid.js';

const STYLE = `#vault-sheet .vrow { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--line); }
#vault-sheet .vrow .vl { flex: 1; min-width: 0; overflow-wrap: anywhere; } #vault-sheet .vrow .vl b { display: block; font-weight: 600; }
#vault-sheet .vrow .vl span { display: block; font-size: var(--fs-13); color: var(--muted); }
#vault-sheet .vaud { padding: 7px 0; border-bottom: 1px solid var(--line); font-size: var(--fs-13); overflow-wrap: anywhere; }
#vault-sheet .vaud .vt { color: var(--muted); font-variant-numeric: tabular-nums; margin-right: 6px; }
#vault-sheet .vaud code { font-family: var(--mono, monospace); }
#vault-sheet .vaud .vd { margin-left: 6px; padding: 0 6px; border-radius: var(--r-pill); border: 1px solid var(--line); font-size: var(--fs-12); }
#vault-sheet .vaud .vd.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 50%, transparent); }
#vault-sheet .vaud .vc { display: block; color: var(--muted); }
#vault-sheet .vwarn { padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-12); }`;

const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const left = (until) => { const m = Math.max(0, Math.round((until - Date.now()) / 60000)); return m >= 90 ? `${Math.round(m / 60)} h left` : `${m} min left`; };
export const BAD = new Set(['deny', 'denied']);

export function initVaultSheet(ctx) {
const { openSheet } = ctx;
if (!document.getElementById('vault-sheet-css')) document.head.append(h('style', { id: 'vault-sheet-css' }, STYLE));
async function vaultSheet(st) {
	const box = h('div', { id: 'vault-sheet', class: 'setsheet' }, h('h2', null, 'Secrets for this chat'), h('div', { class: 'sub' }, 'Loading…'));
	openSheet(box);
	const base = `/api/sessions/${st.id}/vault`;
	const paint = async () => {
		let d;
		try { d = await api('GET', base); } catch (e) { box.replaceChildren(h('h2', null, 'Secrets for this chat'), h('div', { class: 'vwarn' }, `Could not read it (${e.message}).`)); return; }
		// `grant` is a vault admin change: with stage 2 on the vault wants Face ID over exactly this request (js/faceid.js)
		const act = async (path, body, msg) => { try { await api('POST', `${base}/${path}`, path === 'grant' ? await signed(`${base}/grant-options`, body, body) : body); if (msg) toast(msg); } catch (e) { fail(e); } paint(); };
		const head = [h('h2', null, 'Secrets for this chat'), h('div', { class: 'sub' }, 'Claude never sees a secret’s value: it asks the vault to use one, and you can be asked first. What this chat may use, and what it did:')];
		if (!d.available) { box.replaceChildren(...head, h('div', { class: 'vwarn mt-3' }, `${d.error || 'The vault is not running on this machine'}. Nothing can be used or shown until it is started.`)); return; }
		const granted = new Set(d.grants.map((g) => g.name));
		const grants = d.grants.length
			? d.grants.map((g) => h('div', { class: 'vrow' }, h('div', { class: 'vl' }, h('b', null, (d.secrets.find((s) => s.name === g.name)?.label) || g.name), h('span', null, `${g.name} · until ${when(g.until)} (${left(g.until)})${g.by ? ` · ${g.by}` : ''}`)),
				h('button', { class: 'btn sm', type: 'button', onclick: () => act('revoke', { name: g.name }, 'Revoked.') }, 'Revoke')))
			: [h('div', { class: 'sub' }, 'None. Anything with a policy of asking will ask first.')];
		const secrets = d.secrets.length
			? d.secrets.map((s) => {
				const hrs = s.grant_hours || 8, asks = s.policy === 'ask-each-use', no = s.policy === 'deny-agents';
				return h('div', { class: 'vrow' }, h('div', { class: 'vl' }, h('b', null, s.label || s.name), h('span', null, `${s.name} · ${s.kind}${s.sensitivity === 'high' ? ' · high' : ''} · ${s.policy}${s.last_used ? ` · used ${ago(s.last_used)}` : ''}`)),
					no || asks ? h('span', { class: 'sub' }, no ? 'never for chats' : 'asks every time')
					: granted.has(s.name) ? h('span', { class: 'sub' }, 'allowed')
					: h('button', { class: 'btn sm', type: 'button', onclick: () => act('grant', { name: s.name, hours: hrs }, `Allowed for ${hrs} h.`) }, `Allow for this chat (${hrs} h)`));
			})
			: [h('div', { class: 'sub' }, 'The vault is empty. Ask Claude to save one with request_secret.')];
		const audit = d.audit.length
			? d.audit.map((r) => h('div', { class: 'vaud' }, h('span', { class: 't vt' }, when(r.at)), h('b', null, r.name || ''), ' ', r.mode ? h('span', { class: 'sub' }, r.mode) : r.op !== 'use' ? h('span', { class: 'sub' }, r.op) : null,
				r.decision ? h('span', { class: 'vd' + (BAD.has(r.decision) ? ' bad' : '') }, r.decision) : null, r.exit != null ? h('span', { class: 'vd' + (r.exit ? ' bad' : '') }, `exit ${r.exit}`) : null,
				r.detail ? h('span', { class: 'vc' }, h('code', null, trunc(r.detail, 300))) : null, r.reason ? h('span', { class: 'vc' }, `reason: ${trunc(r.reason, 200)}`) : null))
			: [h('div', { class: 'sub' }, 'Nothing yet.')];
		box.replaceChildren(...head,
			h('h3', null, 'Allowed in this chat', d.grants.length ? h('button', { class: 'linkish ctxcompact', type: 'button', onclick: async () => { if (await askConfirm({ title: 'Revoke every grant for this chat?', body: 'It will have to ask you again for each secret.', ok: 'Revoke all', danger: true })) act('revoke', {}, 'Revoked.'); } }, 'Revoke all') : null),
			...grants, h('h3', null, 'In the vault'), ...secrets, h('h3', null, 'What this chat did'), ...audit);
	};
	paint();
}
return { vaultSheet };
}
