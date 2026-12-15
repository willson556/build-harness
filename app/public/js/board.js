// Task board view of the page (#/board): the BD state, its painters, the card sheet, the swipe between columns on a phone and the
// keyboard handling. Moved verbatim out of app.js (Stage 5 of the architecture roadmap, 2026-11-26) like jobs.js: the pure helpers
// come from core.js, the app-level pieces it needs are handed in by app.js (ctx), and it hands back what app.js calls.
import { askConfirm } from '/js/confirm.js';
import { tabKeys } from '/js/tabkeys.js';
import { emptyState, h, $, api, toast, fail, ago, base, trunc, lsGet, lsSet, swipeUpSend } from '/js/core.js'; import { letter } from '/js/keys.js';
export function initBoard(ctx) {
const { S, $app, wide, fine, focusBox, loadSessions, openSheet, closeSheet, optBtn, md, go, focusList, syncDrawer, syncViewSel } = ctx;
/* ---------- task board (Ben, 2026-11-17; server: lib/board.mjs, prototype: workspace/pages/build-task-board) ----------
   #/board replaces the chat pane. A quick thought goes in the box; the server's dispatcher picks an open chat it continues or a new
   one and starts it at once (or after a cancel window if BOARD_AUTO_MS is set); every thought gets a conversation, and a risky or
   unclear one's chat asks him first (its question card puts the card in Needs you). Cards follow their chats: Doing, Needs you, Review, Done. Digest items (auto-generated) wait in the Inbox. */
const BD = { on: false, data: { cards: [], accounts: [] }, acct: lsGet('board-acct') || 'all', tab: 'inbox', skew: 0, timer: 0, tick: 0, last: null, sending: new Map(), flash: null };
const BD_COLS = [['inbox', 'Inbox', 'on its way, and digest items'], ['doing', 'Doing', 'a chat is on it'], ['need', 'Needs you', 'blocked on you'], ['review', 'Review', 'finished, for your review'], ['done', 'Done', '']];
function boardSoon() { clearTimeout(BD.timer); BD.timer = setTimeout(loadBoard, 150); }
async function loadBoard() {
	try { const d = await api('GET', '/api/board'); BD.data = d; BD.skew = d.now - Date.now(); } catch { return false; }
	const n = BD.data.cards.filter((c) => c.col === 'need').length, bn = $('board-n'); bn.hidden = !n; bn.textContent = n || '';
	if (BD.on) paintBoard();
	return true;
}
function showBoard(on) {
	if (on === BD.on) return; BD.on = on;
	$('board').hidden = !on; $app.classList.toggle('boarding', on); $('open-board').classList.toggle('on', on); syncViewSel();
	if (on) { BD.sig = ''; BD.last = S.current || BD.last; $app.classList.remove('drawer-open'); loadBoard(); paintBoard(); if (fine) setTimeout(() => $('bd-input').focus(), 30); }
	else { clearInterval(BD.tick); focusBox(); }
}
const boardBack = () => go(BD.last ? `#/s/${BD.last}` : '#/');
const bdAct = (c, action, body = {}) => api('POST', `/api/board/${c.id}/${action}`, body).then(loadBoard, fail);
/* Answering a Needs-you card (Ben, 2026-11-16: "no feedback when an answer is sent"). Before this the request went out
   with nothing on screen: the text box kept focus, and paintBoard() skips repainting while a card's input has focus, so the
   card sat there unchanged; on a phone it then left the Needs-you tab without a word. Now the card shows "Sending" at once
   (controls gone, so no second tap), a toast says what happened and where the card went, the card is lit in its new place
   and says what you answered, and on a phone the tab follows it once nothing else waits on you. */
async function bdAnswer(c, answer) {
	if (BD.sending.has(c.id)) return;
	BD.sending.set(c.id, answer); if (document.activeElement?.closest?.('.bd-card')) document.activeElement.blur();
	paintBoard();
	let r = null;
	try { r = await api('POST', `/api/board/${c.id}/answer`, { answer }); } catch (e) { fail(e); }
	if (r) { BD.flash = { id: c.id, until: Date.now() + 4000, scrolled: false }; setTimeout(() => { if (BD.flash?.id === c.id) { BD.flash = null; if (BD.on) paintBoard(); } }, 4100); }
	const fresh = await loadBoard(); BD.sending.delete(c.id); // only now, so a repaint in between never brings the old buttons back
	if (BD.on) paintBoard();
	// another card's text box has focus, so paintBoard() kept the board as it was: redraw this card where it is (the rest follows on blur)
	const now = fresh ? BD.data.cards.find((x) => x.id === c.id) : null, old = $('bd-cols').querySelector(`.bd-card[data-id="${c.id}"]`);
	if (old && BD.skipped) { if (now) old.replaceWith(bdCard(now)); else old.remove(); }
	if (!r) return;
	const at = now || r, col = BD_COLS.find(([k]) => k === at.col)?.[1] || at.col, open = at.session ? { label: 'Open the chat', run: () => go(`#/s/${at.session}`) } : null;
	if (at.col === 'need') toast(`Got your answer. It still needs one more thing from you (${col}).`);
	else if (at.col === 'doing') toast(`Got it: started. A chat is on it (${col}).`, open);
	else if (at.state === 'dismissed') toast(`Got it: not now. Nothing was started (${col}).`);
	else if (at.col === 'review' || at.col === 'done') toast(`Got it. Its chat already finished (${col}).`, open);
	else if (at.state === 'proposed') toast(`Got your answer. Sorted: it starts by itself (${col}).`);
	else if (at.state === 'sorting') toast(`Got your answer. Sorting it again with it (${col}).`);
	else toast(`Got it. The card is in ${col}.`, open);
	if (BD.tab === 'need' && at.col !== 'need' && !BD.data.cards.some((x) => x.col === 'need' && (BD.acct === 'all' || (x.account || S.defaultAccount) === BD.acct))) { BD.tab = at.col; paintBoard(); }
	// keyboard: focus moves to the card in its new place (desktop; on a phone that would only pop the keyboard state around)
	if (fine && BD.on && (!document.activeElement || document.activeElement === document.body)) $('bd-cols').querySelector(`.bd-card[data-id="${c.id}"]`)?.focus({ preventScroll: true });
}
function bdCard(c) {
	const lit = BD.flash?.id === c.id && Date.now() < BD.flash.until;
	const el = h('div', { class: `bd-card k-${c.col}${c.state === 'digest' ? ' digest' : ''}${lit ? ' lit' : ''}`, tabindex: 0, role: 'button', 'data-id': c.id });
	const stop = (fn) => (e) => { e.stopPropagation(); fn(e); };
	const btn = (label, fn, cls = '') => h('button', { class: 'bd-btn ' + cls, type: 'button', onclick: stop(fn) }, label);
	el.append(h('div', { class: 'bd-t' }, c.title));
	const p = c.proposal;
	if (c.col === 'inbox') {
		if (c.state === 'sorting') el.append(h('div', { class: 'bd-m' }, h('span', { class: 'tspin' }), c.answered ? 'Sorting again with your answer…' : 'Sorting… which project or chat?'));
		else if (c.state === 'digest') { if (c.context) el.append(h('div', { class: 'bd-q dim' }, c.context)); }
		else if (c.state === 'failed') el.append(h('div', { class: 'bd-opts' }, btn('Sort again', () => bdAct(c, 'retry'), 'pri')));
		else if (c.state === 'proposed' && p) {
			const left = c.autoAt ? Math.max(0, Math.ceil((c.autoAt - Date.now() - BD.skew) / 1000)) : 0;
			el.append(h('div', { class: 'bd-prop' }, h('b', null, p.where), h('div', { class: 'why' }, p.reason),
				c.autoAt ? h('div', { class: 'bd-opts' }, btn(`Cancel · starts in ${left}`, () => bdAct(c, 'cancel'))) : null));
		}
		if (c.note) el.append(h('div', { class: 'bd-q dim' }, c.note));
	}
	if (c.col === 'doing') {
		const st = c.chat?.state;
		el.append(h('div', { class: 'bd-m' }, st === 'running' ? h('span', { class: 'tspin' }) : null, c.chat?.progress?.label || c.chat?.activity || (st === 'running' ? 'working' : c.chat?.wakes ? `waiting: ⏰ ${c.chat.wakes.label}${c.chat.wakes.n > 1 ? ` (+${c.chat.wakes.n - 1} more)` : ''}` : 'not started: waiting for a free slot (limit in App Settings)')));
		if (c.chat?.progress?.fraction != null) el.append(h('div', { class: 'bd-bar' }, h('i', { style: `width:${Math.round(c.chat.progress.fraction * 100)}%` })));
	}
	// what he answered last, while the card is still on its way (a second question after it shows what he already said)
	if (c.answered?.text && ['inbox', 'doing', 'need'].includes(c.col) && !BD.sending.has(c.id)) el.append(h('div', { class: 'bd-said' }, h('span', null, 'You answered'), ` “${trunc(c.answered.text, 140)}” · ${ago(c.answered.at)}`));
	if (c.col === 'need' && c.ask && BD.sending.has(c.id)) el.append(h('div', { class: 'bd-q' }, c.ask.q), h('div', { class: 'bd-m bd-sending' }, h('span', { class: 'tspin' }), `Sending your answer “${trunc(BD.sending.get(c.id), 80)}”${BD.sending.get(c.id) === 'Go ahead' ? ', starting its chat…' : '…'}`));
	else if (c.col === 'need' && c.ask) {
		el.append(h('div', { class: 'bd-q' }, c.ask.q));
		if (c.ask.type === 'ok') { if (p) el.append(h('div', { class: 'bd-q dim' }, p.where)); el.append(h('div', { class: 'bd-opts' }, c.ask.opts.map((o, i) => btn(o, () => bdAnswer(c, o), i ? '' : 'pri')))); }
		else if (c.ask.type === 'text') { const inp = h('input', { class: 'field', type: 'text', placeholder: 'Your answer', 'aria-label': 'Your answer', onclick: (e) => e.stopPropagation(), onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter' && inp.value.trim()) bdAnswer(c, inp.value.trim()); } }); el.append(inp, h('div', { class: 'bd-opts' }, btn('Send', () => { if (inp.value.trim()) bdAnswer(c, inp.value.trim()); else inp.focus(); }, 'pri'))); }
		else el.append(h('div', { class: 'bd-opts' }, btn('Open the chat', () => go(`#/s/${c.session}`), 'pri')));
	}
	if ((c.col === 'review' || c.col === 'done') && c.result) el.append(h('div', { class: 'bd-q' + (c.col === 'done' ? '' : ' dim') }, c.result));
	if (c.col === 'review') el.append(h('div', { class: 'bd-opts' }, btn('Open the chat', () => go(`#/s/${c.session}`), 'pri'), btn('Done', () => bdAct(c, 'done'))));
	el.append(h('div', { class: 'bd-m' }, c.state === 'digest' || c.source !== 'thought' ? h('span', { class: 'bd-dg' }, c.from || c.source) : null, c.account ? h('span', { class: 'bd-tag a-' + (c.account === S.defaultAccount ? 'p' : 'w') }, c.account) : null, c.project ? h('span', { class: 'bd-tag' }, base(c.project)) : null, h('span', null, ago(c.updated))));
	const open = () => { if (!BD.sending.has(c.id)) bdSheet(c); }; // not while its answer is on the way
	el.addEventListener('click', open); el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === el) open(); });
	return el;
}
function bdSheet(c) {
	const rows = [], opt = (label, desc, run) => rows.push(optBtn(false, label, desc, () => { closeSheet(); run(); }));
	if (c.session) opt('Open the chat', c.chat?.title || '', () => go(`#/s/${c.session}`));
	if (c.col === 'inbox' && c.state === 'proposed' && c.proposal) opt('Start now', c.proposal.where, () => bdAct(c, 'dispatch'));
	if (c.col === 'inbox' && c.state === 'digest') {
		const inp = h('input', { class: 'field', type: 'text', placeholder: 'Add detail for Claude, e.g. which project (optional)', 'aria-label': 'Extra detail' });
		rows.push(h('p', { class: 'sub' }, 'This came in by itself, so nothing starts until you say so. Sorting it works like a quick thought you typed, and starts it if it is safe.'), inp); opt('Sort and start it', 'Sorts it with your detail added and starts it if it is safe.', () => bdAct(c, 'task', { text: inp.value }));
	}
	// where it goes (Ben, 2026-11-17): a new chat, or one of his chats as its next message; the dispatcher's pick is only a proposal
	const where = c.proposal && !c.session && (c.col === 'inbox' && c.state === 'proposed' || c.col === 'need' && c.ask?.type === 'ok');
	if (where && c.proposal.target && c.proposal.target !== 'new') opt('Start in a new chat instead', `Not "${trunc(c.proposal.targetTitle || 'that chat', 40)}"`, () => bdAct(c, 'target', { target: 'new' }));
	if (where) opt('Send it to a chat…', 'Pick an open chat that gets it as its next message', () => bdChatPick(c));
	if (c.col === 'inbox' && c.state !== 'sorting' && c.state !== 'digest') opt('Sort again', 'Have the dispatcher pick the project once more', () => bdAct(c, 'retry'));
	for (const a of BD.data.accounts) if (c.col === 'inbox' && a !== c.account) opt(`Run it on the ${a} account`, `Instead of ${c.account || S.defaultAccount}: that account's sign-in, usage and chat list`, () => bdAct(c, 'account', { account: a }));
	if (c.col === 'review' || c.col === 'doing' || c.col === 'need') opt('Mark done', '', () => bdAct(c, 'done'));
	if (c.col === 'done') opt('Reopen', '', () => bdAct(c, 'reopen'));
	opt('Remove the card', c.session ? 'The chat itself stays.' : '', async () => { if (await askConfirm({ title: 'Remove this card?', body: `“${trunc(c.title, 80)}” is taken off the board for good.${c.session ? ' The chat itself stays.' : ''}`, ok: 'Remove', danger: true })) bdAct(c, 'drop'); });
	openSheet(h('div', null, h('h2', null, c.title), h('p', { class: 'sub ws-pre' }, c.text !== c.title ? c.text : ''), c.context ? h('p', { class: 'sub' }, c.context) : null, c.link ? h('p', { class: 'sub' }, h('a', { href: c.link, target: '_blank', rel: 'noopener noreferrer' }, /mail\.google\./.test(c.link) ? 'Open the email' : 'Open the source')) : null, c.result ? h('div', { class: 'bd-result' }, md(c.result)) : null, rows));
}
// the chats a card can be handed to: the sidebar's main list, most recent first (the account filter of the card is not applied:
// picking a chat on the other account moves the card to it)
function bdChatPick(c) {
	const cur = c.proposal?.target, list = [...S.sessions].filter((s) => s.id !== cur).sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 20);
	const rows = list.map((s) => optBtn(false, s.title || 'New chat', `${s.project || 'Home'} · ${s.account} · ${ago(s.last)}${s.state === 'running' ? ' · working' : ''}`, () => { closeSheet(); bdAct(c, 'target', { target: s.id }); }));
	openSheet(h('div', null, h('h2', null, 'Send it to which chat?'), h('p', { class: 'sub' }, `“${trunc(c.title, 80)}” goes to that chat as its next message, after anything it is doing.`), list.length ? rows : h('p', { class: 'sub' }, 'No open chats.')));
}
const BD_EMPTY = { inbox: ['The inbox is empty.', 'Type a thought above to start.'], doing: ['No chat is working on a card.', 'A thought you add starts one.'], need: ['Nothing is waiting on you.'], review: ['Nothing to review.'], done: ['Nothing finished yet.'] };
function paintBoard() {
	const D = BD.data, accts = ['all', ...D.accounts];
	if (!accts.includes(BD.acct)) BD.acct = 'all';
	$('bd-acct').replaceChildren(...(D.accounts.length > 1 ? accts.map((a) => h('button', { type: 'button', class: a === BD.acct ? 'on' : '', role: 'radio', 'aria-checked': String(a === BD.acct), onclick: () => { BD.acct = a; lsSet('board-acct', a === 'all' ? '' : a); paintBoard(); } }, a === 'all' ? 'All' : a)) : []));
	const vis = D.cards.filter((c) => BD.acct === 'all' || (c.account || S.defaultAccount) === BD.acct);
	const keep = document.activeElement?.closest?.('.bd-card input') ? document.activeElement : null; // an answer being typed survives a repaint
	BD.skipped = Boolean(keep); if (keep) return;
	// nothing drawn has changed (a feed event for another chat, a repeat tick): leave the elements alone, so a scrolled column stays put and a press in progress is not lost (architecture review, 2026-11-25)
	const sig = JSON.stringify([vis, BD.tab, BD.acct, D.accounts, wide.matches, S.defaultAccount, [...BD.sending], BD.flash && Date.now() < BD.flash.until ? BD.flash.id : null, vis.map((c) => (c.autoAt ? Math.ceil((c.autoAt - Date.now() - BD.skew) / 1000) : 0)), Math.floor(Date.now() / 60000)]);
	if (sig === BD.sig && $('bd-cols').firstChild) return;
	BD.sig = sig;
	const scr = new Map([...$('bd-cols').querySelectorAll('.bd-col')].map((col) => [col.dataset.c, col.querySelector('.bd-list')?.scrollTop || 0]));
	// a card with keyboard focus keeps it through the repaint (countdowns repaint every second, the feed on every change)
	// (a button inside it too, so Cancel during a countdown stays reachable); on a phone the tab follows a card that moved column
	const fc = document.activeElement?.closest?.('#bd-cols .bd-card'), fCol = fc?.closest('.bd-col')?.dataset.c, fIdx = fc ? [...fc.parentNode.querySelectorAll('.bd-card')].indexOf(fc) : -1;
	const fBtn = fc && document.activeElement !== fc ? [...fc.querySelectorAll('button')].indexOf(document.activeElement) : -1;
	if (fc && !wide.matches) { const moved = vis.find((c) => c.id === fc.dataset.id); if (moved && moved.col !== fCol) BD.tab = moved.col; }
	$('bd-tabs').replaceChildren(...BD_COLS.map(([k, name]) => { const n = vis.filter((c) => c.col === k).length; return h('button', { type: 'button', class: k === BD.tab ? 'on' : '', role: 'tab', 'aria-selected': String(k === BD.tab), tabindex: k === BD.tab ? '0' : '-1', onclick: () => { BD.tab = k; paintBoard(); } }, name, h('span', { class: 'n' + (k === 'need' && n ? ' hot' : '') }, String(n))); }));
	$('bd-cols').replaceChildren(...BD_COLS.map(([k, name, hint]) => {
		const list = vis.filter((c) => c.col === k).sort((a, b) => b.updated - a.updated).slice(0, k === 'done' ? 30 : 200);
		const box = h('div', { class: 'bd-list' });
		if (k === 'inbox') { const mine = list.filter((c) => c.state !== 'digest'), dg = list.filter((c) => c.state === 'digest'); box.append(...mine.map(bdCard)); if (dg.length) box.append(h('div', { class: 'bd-sep' }, `From digests · ${dg.length}`, h('span', null, 'wait for you, never auto-start')), ...dg.map(bdCard)); }
		else box.append(...list.map(bdCard));
		if (!list.length) box.append(BD_EMPTY[k] ? emptyState(...BD_EMPTY[k]) : emptyState('Nothing here.'));
		return h('div', { class: 'bd-col' + (k === BD.tab ? ' cur' : ''), 'data-c': k }, h('div', { class: 'bd-head' }, name, h('span', { class: 'n' + (k === 'need' && list.length ? ' hot' : '') }, String(list.length)), h('span', { class: 'hint' }, hint)), box);
	}));
	for (const col of $('bd-cols').querySelectorAll('.bd-col')) { const y = scr.get(col.dataset.c); if (y) col.querySelector('.bd-list').scrollTop = y; }
	if (fc) {
		const same = $('bd-cols').querySelector(`.bd-card[data-id="${CSS.escape(fc.dataset.id)}"]`), col = [...$('bd-cols').querySelectorAll(`.bd-col[data-c="${fCol}"] .bd-card`)];
		if (same) (same.querySelectorAll('button')[fBtn] || same).focus({ preventScroll: true }); // no scrolling back to it every countdown tick
		else (col[Math.min(fIdx, col.length - 1)] || $('bd-input')).focus();
	}
	if (BD.flash && Date.now() < BD.flash.until && !BD.flash.scrolled) { const el = $('bd-cols').querySelector(`.bd-card[data-id="${BD.flash.id}"]`); if (el) { el.scrollIntoView({ block: 'nearest' }); BD.flash.scrolled = true; } }
	clearInterval(BD.tick); if (BD.on && D.cards.some((c) => c.autoAt)) BD.tick = setInterval(paintBoard, 1000);
}
/* the board by keyboard (Ben, 2026-11-17): ↑↓ within a column (↑ from the top card to the thought box, ↓ from the box into the cards),
   ←→ between columns (tabs on a phone), ← from the first column or from the start of the thought box into the sidebar's list
   (→ or Esc there comes back), Home/End, Enter opens a card, Esc back to the thought box. Empty columns are skipped. */
const bdCols = () => [...$('bd-cols').querySelectorAll('.bd-col')].map((col) => ({ k: col.dataset.c, cards: [...col.querySelectorAll('.bd-card')] }));
function bdFocus(card) { if (!card) return false; card.focus(); card.scrollIntoView({ block: 'nearest', inline: 'nearest' }); BD.focusId = card.dataset.id; return true; }
function bdGoCol(k, i) { // a column by key: on a phone only the current tab is drawn, so switch to it first
	if (!wide.matches && BD.tab !== k) { BD.tab = k; paintBoard(); }
	const col = bdCols().find((c) => c.k === k); return bdFocus(col?.cards[Math.min(i, col.cards.length - 1)]);
}
function bdFirst() { const cols = bdCols(), cur = cols.find((c) => c.k === BD.tab && c.cards.length) || cols.find((c) => c.cards.length); return cur ? bdGoCol(cur.k, 0) : false; }
function bdFocusBack() { // back from the sidebar: the card that had focus, else the thought box
	requestAnimationFrame(() => { const c = BD.focusId && $('bd-cols').querySelector(`.bd-card[data-id="${CSS.escape(BD.focusId)}"]`); if (c && c.offsetParent) bdFocus(c); else $('bd-input').focus(); });
}
$('bd-cols').addEventListener('keydown', (e) => {
	if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing || e.target.closest('input, textarea')) return;
	const card = e.target.closest('.bd-card'); if (!card) return;
	const k = card.closest('.bd-col').dataset.c, cols = bdCols(), ci = cols.findIndex((c) => c.k === k), list = cols[ci].cards, i = list.indexOf(card);
	const keys = { ArrowDown: 1, ArrowUp: 1, ArrowLeft: 1, ArrowRight: 1, Home: 1, End: 1, Escape: 1 }; if (!keys[e.key]) return;
	e.preventDefault(); e.stopPropagation();
	if (e.key === 'ArrowDown') bdFocus(list[i + 1]);
	else if (e.key === 'ArrowUp') { if (!bdFocus(list[i - 1])) $('bd-input').focus(); }
	else if (e.key === 'Home') bdFocus(list[0]);
	else if (e.key === 'End') bdFocus(list.at(-1));
	else if (e.key === 'Escape') $('bd-input').focus();
	else { // ← →: the nearest column with cards that way, at the same height; nothing left of here means the sidebar
		const d = e.key === 'ArrowRight' ? 1 : -1;
		let j = ci + d; while (j >= 0 && j < cols.length && !cols[j].cards.length) j += d;
		if (j >= 0 && j < cols.length) bdGoCol(cols[j].k, i);
		else if (d < 0) { BD.focusId = card.dataset.id; focusList(); }
	}
});
tabKeys($('bd-tabs'), 'button'); // ←/→ between the column tabs, only when focus is on a tab (2026-12-14)
$('bd-cols').addEventListener('focusin', (e) => { const c = e.target.closest?.('.bd-card'); if (c) BD.focusId = c.dataset.id; });
$('open-board').addEventListener('click', () => (BD.on ? boardBack() : go('#/board')));
$('bd-close').addEventListener('click', boardBack);
// a repaint skipped while a card's text box had focus happens when focus leaves it
$('bd-cols').addEventListener('focusout', (e) => { if (BD.skipped && e.target.matches?.('.bd-card input')) setTimeout(() => { if (BD.on && BD.skipped && !document.activeElement?.closest?.('.bd-card input')) paintBoard(); }, 0); });
$('bd-menu').addEventListener('click', () => { $app.classList.add('drawer-open'); loadSessions(); });
/* Swiping between the board's columns on a phone (Ben, 2026-11-17): left = the next column, right = the previous one. The column
   follows the finger and the next one slides in past 60 px (or a quick flick); at either end it only gives a little. A rightward
   swipe on the first column (Inbox) is left to the sidebar's swipe, as anywhere else in the app. Not from a text box or from
   something scrolled sideways; vertical scrolling of the list is untouched until the finger is clearly moving sideways. */
(() => {
	const cols = $('bd-cols'), FLIP = 60; let x0 = null, y0 = 0, dx = 0, on = false, cur = null, trail = [];
	const idx = () => BD_COLS.findIndex(([k]) => k === BD.tab);
	const sideScrolled = (el) => { for (; el && el !== cols; el = el.parentElement) if (el.scrollLeft > 0) return true; return false; };
	const reset = () => { if (cur) { cur.style.transition = ''; cur.style.transform = ''; cur.style.opacity = ''; } cur = null; on = false; x0 = null; };
	cols.addEventListener('touchstart', (e) => {
		reset(); if (wide.matches || !BD.on || e.touches.length !== 1 || e.target.closest?.('input, textarea, select') || sideScrolled(e.target)) return;
		const t = e.touches[0]; if (t.clientX <= 28) return; // the screen edge opens the sidebar
		x0 = t.clientX; y0 = t.clientY; dx = 0; trail = [];
	}, { passive: true });
	// moves and the lift are taken on the document: a repaint (feed, countdown) replaces the touched card mid-stroke, and the
	// events of a removed target no longer bubble up to the columns
	document.addEventListener('touchmove', (e) => {
		if (x0 == null) return;
		const t = e.touches[0]; dx = t.clientX - x0; const dy = Math.abs(t.clientY - y0);
		if (!on) {
			if (dy > 10 && dy > Math.abs(dx)) { x0 = null; return; } // a scroll
			if (dx > 10 && idx() === 0) { x0 = null; return; } // the sidebar's swipe
			if (Math.abs(dx) < 14 || Math.abs(dx) < dy * 1.5 || !e.cancelable) return;
			on = true; cur = cols.querySelector('.bd-col.cur'); x0 = t.clientX - Math.sign(dx) * 14; dx = t.clientX - x0;
		}
		e.preventDefault(); const ms = performance.now(); trail.push([ms, t.clientX]); while (trail.length > 2 && ms - trail[0][0] > 100) trail.shift();
		const i = idx(), end = (dx > 0 && i === 0) || (dx < 0 && i === BD_COLS.length - 1), px = end ? dx / 4 : dx;
		cur = cols.querySelector('.bd-col.cur'); // a countdown repaints every second, so take the column drawn now
		if (cur) { cur.style.transition = 'none'; cur.style.transform = `translateX(${px}px)`; cur.style.opacity = end ? '' : String(Math.max(0.35, 1 - Math.abs(dx) / (cols.clientWidth || 360))); }
	}, { passive: false });
	const end = () => {
		if (x0 == null) return; const was = on, d = dx, v = trail.length > 1 && performance.now() - trail.at(-1)[0] < 60 ? (trail.at(-1)[1] - trail[0][1]) / Math.max(1, trail.at(-1)[0] - trail[0][0]) : 0, quick = Math.abs(d) > 30 && Math.abs(v) > 0.3 && Math.sign(v) === Math.sign(d), from = cur; // px/ms over the last 0.1 s, finger lifted while moving
		x0 = null; if (!was) return reset();
		const i = idx(), j = i + (d < 0 ? 1 : -1);
		if ((Math.abs(d) > FLIP || quick) && j >= 0 && j < BD_COLS.length) { cur = null; on = false; bdSwipeTo(BD_COLS[j][0], d < 0 ? 1 : -1); return; }
		if (from) { from.style.transition = 'transform .18s ease-out, opacity .18s'; from.style.transform = ''; from.style.opacity = ''; setTimeout(() => { if (from.style.transform === '') from.style.transition = ''; }, 200); }
		cur = null; on = false;
	};
	document.addEventListener('touchend', end); document.addEventListener('touchcancel', end);
})();
function bdSwipeTo(k, dir) { // dir 1: the new column comes in from the right
	BD.tab = k; paintBoard();
	$('bd-tabs').querySelector('button.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	const el = $('bd-cols').querySelector('.bd-col.cur'); if (!el) return;
	el.style.transition = 'none'; el.style.transform = `translateX(${dir * 40}%)`; el.style.opacity = '0.4';
	requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = 'transform .2s ease-out, opacity .2s'; el.style.transform = ''; el.style.opacity = ''; setTimeout(() => { el.style.transition = ''; }, 240); }));
}
$('bd-capture').addEventListener('submit', async (e) => {
	e.preventDefault(); const inp = $('bd-input'), text = inp.value.trim(); if (!text) return;
	inp.value = ''; BD.tab = 'inbox'; bdCapSync();
	try { await api('POST', '/api/board', { text, account: BD.acct === 'all' ? undefined : BD.acct }); loadBoard(); } catch (err) { inp.value = text; fail(err); }
	bdCapSync();
});
const bdCapSync = () => { $('bd-capture').querySelector('.send').disabled = !$('bd-input').value.trim(); };
$('bd-input').addEventListener('input', bdCapSync); bdCapSync();
swipeUpSend($('bd-capture'), $('bd-input'), $('bd-capture').querySelector('.send'), () => $('bd-capture').requestSubmit());
$('bd-input').addEventListener('keydown', (e) => {
	if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); boardBack(); return; }
	if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
	const inp = e.target, atStart = inp.selectionStart === 0 && inp.selectionEnd === 0;
	if (e.key === 'ArrowDown') { if (bdFirst()) e.preventDefault(); }
	else if (e.key === 'ArrowLeft' && atStart) { e.preventDefault(); BD.focusId = null; focusList(); }
});
// ⌃B: the board and back (a thought is ⌃B, type, Enter, ⌃B)
addEventListener('keydown', (e) => { if (letter(e, 'B') && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && $('sheet').hidden) { e.preventDefault(); if (!e.repeat) BD.on ? boardBack() : go('#/board'); } }, true);
setTimeout(loadBoard, 1200);
return { BD, BD_COLS, showBoard, boardBack, loadBoard, boardSoon, bdFocusBack };
}
