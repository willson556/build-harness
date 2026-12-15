// API usage mode (Ben, 2026-12-01: "In API usage mode, show the $ value of usage for each chat, as well as the total usage in the
// sidebar"; the same day, after seeing it: "i don't want to see the cost in sidebar. maybe a cleaner 'using API' note while working",
// "No $ in sidebar at all", "clean up the pill in the chat header"). API usage mode = a profile's own login is at its usage limit and an
// API key, not a spare login, pays for its chats (lib/spares.mjs apiInfo(): GET /api/sessions carries it as `api` = { mode: [profiles],
// today, total }, S.api on the page). A chat's `apiSpent` (list row and status) is what it has cost on API keys, all told, counted per
// turn from the result's total_cost_usd since 2026-12-01 (lib/chat.mjs). The $ shows only in the chat header; the sidebar says
// "using API" on a working row and "Using API · N chats" in its foot. Nothing here runs at load.
import { $, h, api, fail } from '/js/core.js';

// US dollars: cents, and "<$0.01" for a sliver
export const usd = (v) => (!(v > 0) ? '$0.00' : v < 0.005 ? '<$0.01' : '$' + v.toFixed(2));
// show this chat's $: an API key is paying for it now, or it has cost something and its profile is in API usage mode (a chat that never
// ran on a key shows nothing, not "$0.00": that was every row of the profile)
export const onApi = (s, api) => s?.payerKind === 'api' || Boolean(s?.payerKind !== 'oauth' && s?.apiSpent > 0 && s.account && api?.mode?.includes(s.account)); // a spare login paying keeps its ⇄ pill (review)

// the row's pill: a spare login paying ("⇄ spare"). No $ on rows (Ben, 2026-12-01: "i don't want to see the cost in sidebar"): an API key
// paying shows as the status word "using API" beside "working" instead (apiBit)
export const payerMark = (s) => (s.payer && s.payerKind !== 'api' ? h('span', { class: 'payermark', title: `Failover: paid by the spare login "${s.payer}"`, 'aria-label': `failover, spare ${s.payer}` }, '⇄ spare') : null);
export const apiBit = (s) => (s.state === 'running' && s.payerKind === 'api' ? 'using API' : null);

// the chat header: a spare login's pill, or in API usage mode plain text after the context share, " · API $0.14" (Ben, 2026-12-01: "clean
// up the pill in the chat header"; was a bordered "$ API: api · $0.14"), the paying key and the details in its tooltip
// The reason the own login is not paying (status payerWhy, lib/spares.mjs reason(): "5-hour limit until Thu 6:50 PM") follows the $ in
// short ("· 5-hour limit"; 2026-12-10: "a visible indicator in the chat header … when a chat is billed via API with the reason").
export function headPill(st, api) {
	const why = st.payerWhy || '', short = why.replace(/ until .*$/, '');
	if (onApi(st, api)) return h('span', { class: 'apicost', title: `${usd(st.apiSpent)} on API keys so far, billed per token. ${st.payerKind === 'api' ? `This chat's own login is out (${why || 'usage limit'}): the API key "${st.payer}" is paying (same tools and folder)` : `The ${st.account} login is at its usage limit: an API key pays for this chat's next turn`}` }, ` · API ${usd(st.apiSpent)}${st.payerKind === 'api' && short ? ` · ${short}` : ''}`);
	return st.payer ? h('span', { class: 'spare-on', title: `This chat's own login is out (${why || 'usage limit'}): the spare login "${st.payer}" is paying (same tools and folder)` }, `⇄ spare: ${st.payer}`) : null;
}

/* Settings → Spare logins, per profile (Ben, 2026-12-10): "Allow API fallback" (off by default) for the whole login running out and,
   separately, for a model whose own weekly cap is used up (Fable), the model such a chat switches to on the same login, and the spend
   push step (every $10 by default). `v` = GET /api/spares (policy, alerts); `paint` repaints the section with the PUT's answer. */
export function apiPolicy(v, paint) {
	const put = (b) => api('PUT', '/api/spares', b).then(paint, fail);
	const keys = (v.spares || []).some((s) => s.kind === 'api');
	const rows = Object.entries(v.policy || {}).map(([p, pol]) => h('div', { class: 'acct d-block' },
		h('b', null, p),
		h('label', { class: 'row gap-2 ai-c' }, h('input', { type: 'checkbox', checked: pol.apiAll, disabled: !keys, onchange: (e) => put({ policy: { profile: p, apiAll: e.target.checked } }) }), h('span', null, `Allow API fallback when the ${p} login is out (5-hour or weekly limit, every model)`)),
		h('label', { class: 'row gap-2 ai-c' }, h('input', { type: 'checkbox', checked: pol.apiModel, disabled: !keys, onchange: (e) => put({ policy: { profile: p, apiModel: e.target.checked } }) }), h('span', null, `Allow API fallback when only one model's own weekly cap is used up (Fable)`)),
		h('label', { class: 'row gap-2 ai-c' }, h('span', null, 'Then switch that chat to'),
			h('select', { class: 'field w-auto', 'aria-label': `Model a ${p} chat switches to when its model's cap is used up`, onchange: (e) => put({ policy: { profile: p, modelFallback: e.target.value || null } }) },
				[['opus', 'Opus'], ['sonnet', 'Sonnet'], ['', 'nothing: stop and wake at the reset']].map(([val, label]) => h('option', { value: val, selected: (pol.modelFallback || '') === val }, label))),
			h('span', { class: 'sub' }, 'on the same login'))));
	const every = h('input', { class: 'field w-6em', type: 'number', min: '0', step: '1', value: String(v.alerts?.every ?? ''), 'aria-label': 'Push each time API keys spend this many more dollars', onchange: (e) => put({ alerts: { every: Number(e.target.value) } }) });
	return h('div', null, ...rows,
		h('div', { class: 'row gap-2 ai-c fwrap mt-1 mb-2' }, h('span', null, 'Push each time API keys spend another $'), every, h('span', null, '(0 = never)')));
}

// the sidebar foot: how many chats are on failover right now; a tap opens Settings at Spare logins (app.js). No $ here (Ben, 2026-12-01:
// "No $ in sidebar at all"; what keys cost is in Settings → Spare logins and the chat header): chats on an API key read "Using API"
export function paintFailover(S) {
	const box = $('failover'); if (!box) return;
	const on = (S.sessions || []).filter((s) => s.payer);
	box.hidden = !on.length; if (!on.length) return;
	const n = (k) => (k === 1 ? '1 chat' : k + ' chats'), keyed = on.filter((s) => s.payerKind === 'api'), spare = on.filter((s) => s.payerKind !== 'api');
	box.className = 'failover' + (keyed.length ? ' api' : '');
	const who = [...new Set(spare.map((s) => s.payer))].map((w) => `"${w}"`).join(', ');
	const what = [keyed.length ? `Using API · ${n(keyed.length)}` : '', spare.length ? `Failover: ${n(spare.length)} on ${who}` : ''].filter(Boolean).join(' · ');
	box.replaceChildren(h('span', { class: 'fdot' }), h('span', { class: 'ftext' }, what));
	box.title = `${keyed.length ? 'An API key (billed per token) is paying for ' + n(keyed.length) + '. ' : ''}Open Settings, Spare logins`;
}
