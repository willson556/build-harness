// The clock on a chat with wake-ups waiting (task board, 2026-12-11, Ben: "sidebar should mark when a wake is scheduled"). A chat
// that called wake_me (lib/wakes.mjs) and ended its turn looks idle; this says it will come back, and when.
//   wakeBit(list)        the row's mark: a small clock and the time to the soonest ("2h"), last of the row's status words (sidebar.js
//                        sessionRow), muted so it never competes with working / waiting for you; overdue = the --warn tone and "late"
//   wakeAgg(list)        what a folded section or pinned-project header shows: how many of its chats wait, the soonest, any late
//   headWake(el, st)     the chat header's clock after the title (session.js), hidden when nothing waits
//   wakeCards(list, ctx) one card per wake-up: when (local and relative), what it waits for, its message, Cancel; the chat sheet
//                        (chat-sheets.js) and wakeSheet() show them
//   wakeSheet(s, ctx)    the row menu's "Wake-ups" (long-press, right-click, the menu key): the cards plus Open chat
// The list is the server's brief (lib/wakes.mjs brief(): {id, label, kinds, at, deadline, next, created, by, message}, soonest first),
// on the sidebar row (s.wakeList) and the chat status (st.wakeList); it changes through the feed when a wake-up is set, fires or is
// cancelled. Times are judged against this page's clock: one timer (TICK_MS, only while a clock is on the page) moves "2h" to "1h"
// and turns a wake-up past its time into "late" without a repaint. Nothing runs at load.
import { h, api, toast, fail } from '/js/core.js';
import { iconSvg } from '/js/icons.js';
import { askConfirm } from '/js/confirm.js';

export const LATE_MS = 60_000; // past its time by more than this and still waiting: overdue (the server fires within ~20 ms; a chat it cannot reach is retried for minutes)
const TICK_MS = 30_000;
const KIND = { time: 'Time', restart: 'Restart', unit: 'Unit', path: 'File' }; // the trigger's type, ahead of its own words ("in 2 h or when x ends")
const BY = { tool: 'set by the chat (wake_me)', deploy: 'set by a deploy', limit: 'set when a usage limit stopped the chat', restart: 'set when a restart cut the chat short', cli: 'set from the command line', socket: 'set by build' };

export const isLate = (w, now = Date.now()) => now - w.next > LATE_MS;
// "in 25 min", "in 2 h", "in 3 days"; past: "5 min late"
export function rel(ms, now = Date.now()) {
	const d = ms - now, a = Math.abs(d) / 1000;
	const t = a < 60 ? (d >= 0 ? 'under a minute' : 'a moment') : a < 5400 ? `${Math.round(a / 60)} min` : a < 172800 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} days`;
	return d >= 0 ? `in ${t}` : `${t} late`;
}
// the row's short form: "now" under a minute, then "25m", "2h", "3d"
export function short(ms, now = Date.now()) {
	const a = (ms - now) / 1000;
	return a < 60 ? 'now' : a < 5400 ? `${Math.round(a / 60)}m` : a < 172800 ? `${Math.round(a / 3600)}h` : `${Math.round(a / 86400)}d`;
}
// local time: "4:05 PM" today, "Fri 4:05 PM" another day
export function clock(ms, now = Date.now()) {
	const d = new Date(ms), same = d.toDateString() === new Date(now).toDateString();
	return same ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
const kinds = (w) => (w.kinds || []).map((k) => KIND[k] || k).join(' or ');
const clip = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
// the tooltip: one paragraph per wake-up
export function wakeTip(list, now = Date.now()) {
	return (list || []).map((w) => `${isLate(w, now) ? `Overdue: was due ${clock(w.next, now)} (${rel(w.next, now)})` : `Wakes ${w.kinds?.includes('time') ? '' : 'at the latest '}${clock(w.next, now)} (${rel(w.next, now)})`}\n${kinds(w)}: ${w.label}\n“${clip(w.message, 140)}”`).join('\n\n');
}
const say = (list, now) => { const w = list[0], late = list.some((x) => isLate(x, now)); return `${list.length === 1 ? 'wake-up' : `${list.length} wake-ups`} ${late ? 'overdue' : `waiting, next ${rel(w.next, now)}`}`; };

/* ----- the ticking: every clock on the page (rows, headers, the chat header) re-reads its own list ----- */
let timer = 0;
function tick() {
	const els = document.querySelectorAll('[data-wake]');
	if (!els.length) { clearInterval(timer); timer = 0; return; }
	const now = Date.now();
	for (const el of els) el._wk?.(now);
}
function arm() { if (!timer) timer = setInterval(tick, TICK_MS); }

// the sidebar row's mark
export function wakeBit(list) {
	if (!list?.length) return null;
	const b = h('b'), el = h('span', { class: 'bit wakebit', 'data-wake': '', role: 'img' }, h('span', { class: 'wico', 'aria-hidden': 'true', html: iconSvg('clock', 12) }), b);
	el._wk = (now = Date.now()) => {
		const late = list.some((w) => isLate(w, now)), t = late ? 'late' : short(list[0].next, now) + (list.length > 1 ? ` +${list.length - 1}` : '');
		if (b.textContent !== t) b.textContent = t;
		el.classList.toggle('late', late);
		const lab = say(list, now); if (el.getAttribute('aria-label') !== lab) el.setAttribute('aria-label', lab);
	};
	el.addEventListener('pointerenter', () => { el.title = wakeTip(list); }); // the times as of now, not as of the paint
	el._wk(); el.title = wakeTip(list); arm();
	return el;
}
// a folded group's header: how many of its chats wait, the soonest, any late
export function wakeAgg(list, now = Date.now()) {
	let n = 0, next = Infinity, late = false; const all = [];
	for (const s of list) if (s.wakeList?.length) { n++; all.push(...s.wakeList); next = Math.min(next, s.wakeList[0].next); if (s.wakeList.some((w) => isLate(w, now))) late = true; }
	return { n, next, late, all };
}
// the header counter (pinned-projects.js, sections.js): a span.stn.wake holding the clock and the count, kept and updated in place
export function wakeStn() { const el = h('span', { class: 'stn wake', hidden: true }, h('span', { class: 'wico', 'aria-hidden': 'true', html: iconSvg('clock', 11) }), h('b')); el._agg = null; el._wk = (now = Date.now()) => paintStn(el, el._agg, now); return el; }
export function paintStn(el, agg, now = Date.now()) {
	el._agg = agg; const on = Boolean(agg?.n);
	if (el.hidden === on) { el.hidden = !on; el.toggleAttribute('data-wake', on); if (on) arm(); } // only a shown one is ticked (the timer stops when none is left)
	if (!on) return;
	const late = agg.all.some((w) => isLate(w, now)), n = String(agg.n);
	if (el.lastChild.textContent !== n) el.lastChild.textContent = n;
	el.classList.toggle('late', late);
	const tip = `${agg.n} chat${agg.n === 1 ? '' : 's'} with wake-ups waiting${late ? ' (one is overdue)' : `, the next ${rel(agg.next, now)} (${clock(agg.next, now)})`}`;
	if (el.title !== tip) el.title = tip;
}
export const wakeWords = (agg) => (agg?.n ? `, ${agg.n} with wake-ups waiting` : ''); // the header's aria-label

// the chat header's clock after the title: el is #twake (index.html)
export function headWake(el, st) {
	if (!el) return;
	const list = st?.wakeList || [];
	el.hidden = !list.length;
	if (!list.length) { el._wk = null; el.removeAttribute('data-wake'); return; }
	el.setAttribute('data-wake', '');
	el._wk = (now = Date.now()) => { el.classList.toggle('late', list.some((w) => isLate(w, now))); el.setAttribute('aria-label', say(list, now)); };
	el.onpointerenter = () => { el.title = wakeTip(list); };
	el._wk(); el.title = wakeTip(list); arm();
}

/* ----- the cards and the sheet ----- */
// what cancelling one costs, said in the question: build's own hooks carry news the chat is waiting for (reviewer, 2026-12-11)
const LOSS = { deploy: ' It was set by a deploy: the chat will not be told how the deploy ended.', limit: ' It was set when a usage limit stopped the chat: the chat will not carry on by itself when the limit resets.', restart: ' It was set when a restart cut the chat short: the chat will not be told to carry on.' };
async function cancel(chatId, w, done) {
	const ok = await askConfirm({ title: 'Cancel this wake-up?', body: `The chat will not be woken for it (${w.label}).${LOSS[w.by] || ' It can set a new one.'}`, ok: 'Cancel wake-up', cancel: 'Keep it', danger: true });
	if (!ok) return false;
	try { await api('DELETE', `/api/sessions/${chatId}/wakes/${w.id}`); }
	catch (e) { if (/No such wake-up|already (fired|ended)/.test(e?.message || '')) { toast('That wake-up had already ended'); done?.(w); return true; } fail(e); return false; } // fired or cancelled elsewhere while the sheet was open: drop the card
	toast('Wake-up cancelled'); done?.(w); return true;
}
// one card per wake-up; onCancelled(w) after a cancel went through
export function wakeCards(chatId, list, { onCancelled } = {}) {
	const now = Date.now();
	return h('div', { class: 'wakecards' }, (list || []).map((w) => {
		const late = isLate(w, now);
		const card = h('div', { class: 'wakecard' + (late ? ' late' : ''), 'data-wid': w.id },
			h('span', { class: 'wc-ico', 'aria-hidden': 'true', html: iconSvg('clock', 18) }),
			h('div', { class: 'wc-body' },
				h('div', { class: 'wc-when' }, late ? `Overdue: was due ${clock(w.next, now)}, ${rel(w.next, now)}` : `${w.kinds?.includes('time') ? 'Wakes' : 'Wakes at the latest'} ${clock(w.next, now)}, ${rel(w.next, now)}`),
				h('div', { class: 'wc-what' }, h('span', { class: 'wc-kind' }, kinds(w)), ` · ${w.label}`),
				h('div', { class: 'wc-msg' }, w.message),
				h('div', { class: 'wc-by' }, `${BY[w.by] || 'set by build'} · ${clock(w.created, now)} · id ${w.id}`)),
			h('button', { class: 'btn sm wc-cancel', type: 'button', title: 'Cancel this wake-up', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; if (await cancel(chatId, w, onCancelled)) { const box = card.parentElement; card.remove(); if (box && !box.children.length) box.closest('.wakesec')?.remove(); } else b.disabled = false; } }, 'Cancel'));
		return card;
	}));
}
// what of the list rebuilds a sidebar row: a wake-up set, fired or cancelled (its ticking does not)
export const wakeSig = (s) => (s.wakeList || []).map((w) => w.id + ':' + w.next).join(',');
// the row menu's item, or null
export function wakeMenuItem(s, ctx) {
	const l = s.wakeList || [];
	return l.length ? { name: l.length === 1 ? 'Wake-up' : `Wake-ups (${l.length})`, desc: `${isLate(l[0]) ? 'overdue' : rel(l[0].next)}: when, what it says, Cancel`, run: () => wakeSheet(s, ctx) } : null;
}
// the row menu's sheet: s = the row ({id, title, wakeList}); ctx = { openSheet, closeSheet, go, current }
export function wakeSheet(s, { openSheet, closeSheet, go, current }) {
	let list = (s.wakeList || []).slice();
	const body = h('div', { class: 'setsheet wakesheet' });
	const paint = () => {
		if (!list.length) { closeSheet(); return; }
		body.replaceChildren(...[h('h2', null, list.length === 1 ? 'Wake-up' : `${list.length} wake-ups`), h('p', { class: 'sub' }, clip(s.title, 80)),
			wakeCards(s.id, list, { onCancelled: (w) => { list = list.filter((x) => x.id !== w.id); paint(); } }),
			s.id !== current ? h('div', { class: 'row' }, h('button', { class: 'btn sm go', type: 'button', onclick: () => { closeSheet(); go(`#/s/${s.id}`); } }, 'Open chat')) : null].filter(Boolean)); // (replaceChildren writes a null as the text "null")
	};
	paint(); openSheet(body);
}
