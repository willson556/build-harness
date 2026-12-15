// /btw side chats (Ben, 2026-12-04, then 2026-12-05: "Let a side chat use tools, with the same tool access a normal chat has and respecting
// the chat's permissions. Keep side chats saved ... Add a button on a side chat to open it in a new chat ... Keep the side panel behaviour:
// dismissable, and it doesn't interrupt the running turn"). Server: lib/sidechats.mjs. "/btw <question>" in the message box forks the chat into a
// hidden side chat (its own claude process: the chat's whole context, every tool, the chat's permission level and danger list) and shows it in a
// card above the message box (#btw, the same on a phone and a desktop): the question, its tool steps as they run, approval cards, the answer as it
// streams. Another /btw while the card shows is a follow-up in the same side chat; sent while it still works, it waits behind it (a queued line).
// ✕ only hides the card: the side chat finishes and stays listed under its chat in the files pane ("Side chats", initFilesSides in
// js/chat-sheets.js), where a tap shows it here again. "Open in new chat" starts a fresh chat in the same folder whose first message is the side
// Q&A, and goes there (Ben's pick); "Add to chat" posts the side Q&A into the main chat as Ben's message. A stashed message's fork button
// (js/stash.js) asks it as a side chat. Which side chat each chat shows is kept per browser (localStorage btw-open), so a
// reload or a notification brings the card back. Wired from composer.js, which imports this module the first time /btw is used or a chat with a
// card is opened (not at boot). Nothing runs at load.
import { h, $, toast, hooks, lsGet, lsSet } from '/js/core.js';
import { icon } from '/js/icons.js';
export const OPEN_KEY = 'btw-open';
export function initBtw(ctx) {
const { S, md, sendText, describe, WA, go, sidesChanged } = ctx;
const PROMOTE_MAX = 60_000; // characters posted by Add to chat (the message limit is 200,000)
const shown = () => { try { return JSON.parse(lsGet(OPEN_KEY) || '{}') || {}; } catch { return {}; } };
function remember(chat, side) { const m = shown(); if (side) m[chat] = side; else delete m[chat]; const keys = Object.keys(m); for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete m[k]; lsSet(OPEN_KEY, JSON.stringify(m)); }
// core.js api() with an optional AbortSignal; kept here so the shared helper stays as it is
async function call(method, url, body, signal) {
	let res;
	try { res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal }); }
	catch (e) { if (e.name === 'AbortError') throw e; throw new Error('Cannot reach the server right now. Check the connection and try again.'); }
	const data = await res.json().catch(() => ({}));
	if (res.status === 401 && data.error === 'locked') { hooks.locked(); throw new Error('Locked'); }
	if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
	return data;
}
const unremind = (t) => String(t || '').replace(/^\s*(<system-reminder>[\s\S]*?<\/system-reminder>\s*)+/, '').replace(/(\s*<system-reminder>[\s\S]*?<\/system-reminder>)+\s*$/, '').trim();

// the side chat on show: one at a time, the open chat's
let cur = null; // { chat, side, es, items: [], live: '', state, queued: [], starting, question, err }
const starting = new Map(); // chat -> the question of a side chat being started (a second /btw meanwhile is refused)
function disconnect() { cur?.es?.close(); if (cur) cur.es = null; }
function blank(chat, side) { return { chat, side, es: null, items: [], live: '', state: 'idle', queued: [], steps: new Map(), cards: new Map() }; }

async function connect(chat, side) {
	disconnect(); cur = blank(chat, side); paint(true);
	let info;
	try { info = await call('GET', `/api/sessions/${side}/side`); }
	catch (e) { if (cur?.side !== side) return; if (e.status === 404) { remember(chat, null); cur = null; paint(); return; } cur.err = e.message; paint(); return; }
	if (cur?.side !== side) return;
	cur.question = info.question; cur.state = info.state;
	const es = new EventSource(`/api/sessions/${side}/events?side=1`); // the server finds its own part on every (re)connect
	cur.es = es;
	es.onmessage = (m) => { if (cur?.es !== es) return es.close(); let ev; try { ev = JSON.parse(m.data); } catch { return; } take(ev); };
}
// one event of the side chat's stream into the card's items
function take(ev) {
	const c = cur; let dirty = true;
	switch (ev.t) {
		case 'hello': Object.assign(c, blank(c.chat, c.side), { es: c.es, question: c.question }); if (ev.status) status(ev.status); break; // a (re)connect sends the whole own part again
		case 'status': status(ev.status); break;
		case 'user': if (!ev.hidden) c.items.push({ k: 'q', text: unremind(ev.text) }); break;
		case 'delta': if (ev.kind === 'text' && !ev.parent) c.live += ev.text; else dirty = false; break;
		case 'assistant': if (ev.parent) { dirty = false; break; } // a subagent's inner steps stay inside its one step
			for (const b of ev.blocks || []) {
				if (b.type === 'text' && b.text?.trim()) { c.items.push({ k: 'a', text: b.text }); c.live = ''; }
				else if (b.type === 'tool_use') { const st = { k: 'step', id: b.id, name: b.name, input: b.input || {}, done: false, err: false }; c.steps.set(b.id, st); c.items.push(st); c.live = ''; }
			}
			break;
		case 'tool_result': { const st = c.steps.get(ev.id); if (st) { st.done = true; st.err = Boolean(ev.isError); } else dirty = false; break; }
		case 'permission': case 'plan': case 'question': { const it = { k: 'card', ev }; c.cards.set(ev.reqId, it); c.items.push(it); break; }
		case 'resolved': { const it = c.cards.get(ev.reqId); if (it) it.res = ev; else dirty = false; break; }
		case 'result': c.live = ''; break;
		case 'error': c.items.push({ k: 'err', text: ev.text || 'Something went wrong.' }); break;
		default: dirty = false;
	}
	if (dirty) paintSoon();
}
function status(st) { if (!st || !cur) return; cur.state = st.state; cur.queued = st.queued || []; }
let raf = 0; function paintSoon() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(true); }); }

// /btw from composer.js submit(). false (at once) while this chat's side chat is still being started: composer.js then leaves the text in the box.
// settle (the stash's fork button): a promise of whether the server took it, so a failed start keeps the stashed text
function btwAsk(question, id = S.current, settle = false) { // id: the chat it was typed in (the first /btw waits for this module to load)
	if (!id) return false;
	if (starting.has(id)) { toast('The side chat is still starting. Try again in a moment.'); return false; }
	const side = cur?.chat === id ? cur.side : null;
	if (side) { // a follow-up in the side chat on show; behind its running turn when it works (never cut into it)
		const p = call('POST', `/api/sessions/${side}/messages`, { text: question, when: 'after' }).then((r) => { if (r.queued) toast('Queued: it goes to the side chat after its answer.'); return true; }, (e) => { toast(e.message); return false; });
		return settle ? p : true;
	}
	starting.set(id, question); if (S.current === id) { disconnect(); cur = Object.assign(blank(id, null), { question, starting: true }); paint(true); }
	const p = call('POST', `/api/sessions/${id}/side`, { question })
		.then((r) => { remember(id, r.id); sidesChanged?.(); if (S.current === id) connect(id, r.id); return true; },
			(e) => { if (S.current === id && cur?.chat === id && !cur.side) { cur.starting = false; cur.err = e.message; paint(true); } else toast(e.message); return false; })
		.finally(() => starting.delete(id));
	return settle ? p : true;
}
// a row of the files pane's Side chats section: show that side chat here
function btwOpen(side, chat = S.current) { if (!chat || !side) return; remember(chat, side); if (S.current === chat) connect(chat, side); }
// ✕: the card goes; the side chat itself carries on and stays under its chat in the files pane
function dismiss() {
	const c = cur; if (!c) return;
	if (c.side) remember(c.chat, null);
	disconnect(); cur = null; paint();
	if (c.side && (c.state === 'running' || c.state === 'requires_action')) toast('The side chat carries on. Find it under Side chats in the files pane.');
	document.dispatchEvent(new Event('focus-return'));
}
function pairs() {
	const out = []; for (const it of cur?.items || []) { if (it.k === 'q') out.push({ q: it.text, a: [] }); else if (it.k === 'a' && out.length) out[out.length - 1].a.push(it.text); }
	return out.filter((p) => p.a.length).map((p) => ({ q: p.q, a: p.a.join('\n\n') }));
}
async function promote() {
	const c = cur, list = pairs(); if (!c || !list.length) return;
	let text = list.map((x) => `Side question (/btw): ${x.q}\nSide answer: ${x.a}`).join('\n\n');
	if (text.length > PROMOTE_MAX) text = text.slice(0, PROMOTE_MAX) + '\n[cut: the side answers were longer]';
	const after = S.status && (S.status.state === 'running' || S.status.state === 'requires_action');
	if (!(await sendText(text, after ? 'after' : 'now'))) return; // sendText already said why
	toast(after ? 'Added to the chat after this turn.' : 'Added to the chat.');
}
// a fresh chat in the same folder whose first message is this side chat's questions and answers (Ben's pick, 2026-12-05); the side chat stays
let opening = false;
async function openAsChat() {
	const c = cur; if (!c?.side || opening) return;
	opening = true; paint();
	try { const r = await call('POST', `/api/sessions/${c.side}/side-open`); go('#/s/' + r.id); } catch (e) { toast(e.message); } finally { opening = false; paint(); }
}
async function stopIt() { const c = cur; if (!c?.side) return; try { await call('POST', `/api/sessions/${c.side}/interrupt`, {}); } catch (e) { toast(e.message); } }
async function respond(it, decision, btns) {
	const c = cur, ev = it.ev; for (const b of btns) b.disabled = true;
	try {
		let assertion;
		const s2 = Boolean(ev.danger?.stage2); // a vault / sudo card: Face ID over the vault's own challenge (routes/vault.mjs approve-options)
		if (decision === 'allow' && WA && (s2 || (ev.danger && S.hasPasskeys))) assertion = await WA.startAuthentication({ optionsJSON: s2 ? await call('POST', `/api/sessions/${c.side}/vault/approve-options`, { reqId: ev.reqId }) : await call('POST', '/api/auth/login/options', { purpose: 'approve', reqId: ev.reqId }) });
		await call('POST', `/api/sessions/${c.side}/respond`, ev.t === 'question' ? { reqId: ev.reqId, decline: true, note: 'Asked in a side chat: ask in plain text instead.' } : { reqId: ev.reqId, decision, assertion });
	} catch (e) { if (/needs Face ID/.test(e.message)) S.hasPasskeys = true; toast(e.name === 'NotAllowedError' ? 'Face ID was cancelled. Nothing was approved.' : e.message); for (const b of btns) b.disabled = false; }
}
function stepLine(st) {
	const d = describe ? describe(st.name, st.input) : { done: st.name, run: st.name, obj: '' };
	const obj = typeof d.obj === 'string' ? d.obj : d.obj?.code ? h('code', null, d.obj.code) : '';
	return h('div', { class: 'btw-step' + (st.err ? ' err' : st.done ? '' : ' run') }, h('span', { class: 'btw-dot', 'aria-hidden': 'true' }), st.done ? d.done : d.run, obj ? ' ' : '', obj);
}
function cardEl(it) {
	const ev = it.ev;
	if (it.res) return h('div', { class: 'btw-note' }, it.res.cancelled ? 'Request no longer needed.' : it.res.decision === 'allow' ? 'You approved this.' : it.res.decision === 'deny' ? 'You denied this.' : 'Answered.');
	if (ev.t === 'question') { const b = h('button', { type: 'button', class: 'btn' }, 'Tell it to ask in plain text'); b.onclick = () => respond(it, 'deny', [b]); return h('div', { class: 'btw-card' }, h('div', null, 'Claude asked a question card. Open this side chat in a new chat to answer it, or:'), b); }
	const d = describe ? describe(ev.tool || 'ExitPlanMode', ev.input || {}) : {};
	const what = ev.t === 'plan' ? 'Claude has a plan to approve' : ev.danger ? `On your danger list: ${ev.danger.reason}` : `OK to use ${ev.tool}?`;
	const code = ev.tool === 'Bash' ? ev.input?.command : ev.input?.file_path || (typeof d.obj === 'string' ? d.obj : d.obj?.code) || '';
	const no = h('button', { type: 'button', class: 'btn no' }, 'Deny'), yes = h('button', { type: 'button', class: 'btn go' }, 'Approve');
	no.onclick = () => respond(it, 'deny', [no, yes]); yes.onclick = () => respond(it, 'allow', [no, yes]);
	return h('div', { class: 'btw-card' + (ev.danger ? ' danger' : '') }, h('div', { class: 'btw-ct' }, what), code ? h('pre', { class: 'btw-code' }, String(code).slice(0, 2000)) : null, ev.t === 'plan' && ev.plan ? h('div', { class: 'btw-a' }, md(ev.plan)) : null, h('div', { class: 'btw-row' }, no, yes));
}
function paint(scroll = false) {
	const box = $('btw'); if (!box) return;
	if (!box._esc) { box._esc = true; box.addEventListener('keydown', (e) => { if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.target.closest?.('input, textarea, select, [contenteditable]')) return; e.preventDefault(); dismiss(); if (matchMedia('(hover: hover)').matches) $('input')?.focus(); }); } // Esc inside the card hides it and goes back to the message box (2026-12-14)
	const c = cur?.chat === S.current ? cur : null;
	if (!c) { box.hidden = true; box.replaceChildren(); return; }
	const body = box.querySelector('.btw-body'), atEnd = !body || body.scrollHeight - body.scrollTop - body.clientHeight < 40;
	const working = c.starting || c.state === 'running' || c.state === 'requires_action';
	const answered = pairs().length > 0;
	const items = c.items.length ? c.items : c.question ? [{ k: 'q', text: c.question }] : [];
	const kids = items.map((it) => it.k === 'q' ? h('div', { class: 'btw-q' }, it.text) : it.k === 'a' ? h('div', { class: 'btw-a' }, md(it.text)) : it.k === 'step' ? stepLine(it) : it.k === 'card' ? cardEl(it) : h('div', { class: 'btw-a btw-err' }, it.text));
	if (c.live) kids.push(h('div', { class: 'btw-a' }, md(c.live)));
	else if (working && !c.err) kids.push(h('div', { class: 'btw-a btw-wait', 'aria-live': 'polite' }, c.starting ? 'Starting a side chat…' : c.state === 'requires_action' ? 'Waiting for you' : 'Working…'));
	if (c.err) kids.push(h('div', { class: 'btw-a btw-err', 'aria-live': 'polite' }, c.err));
	for (const q of c.queued) kids.push(h('div', { class: 'btw-queued' }, h('small', null, 'Queued'), ' ', unremind(q.text)));
	box.replaceChildren(
		h('div', { class: 'btw-head' },
			h('b', null, 'Side chat'), h('small', null, working ? 'working beside the chat' : 'not part of the chat'),
			working && c.side ? h('button', { type: 'button', class: 'icon btw-stop', 'aria-label': 'Stop the side chat', title: 'Stop', onclick: stopIt }, icon('stop')) : null,
			h('button', { type: 'button', class: 'btn btw-promote', disabled: !answered, title: 'Post the side questions and answers into this chat', onclick: promote }, 'Add to chat'),
			h('button', { type: 'button', class: 'btn btw-open', disabled: !c.side || !answered || opening, title: 'Start a new chat in this folder with these side questions and answers', onclick: openAsChat }, h('span', { class: 'btw-long' }, 'Open in new chat'), h('span', { class: 'btw-short' }, 'New chat')),
			h('button', { type: 'button', class: 'icon btw-close', 'aria-label': 'Hide side chat', title: 'Hide (it stays under Side chats in the files pane)', onclick: dismiss }, icon('close'))),
		h('div', { class: 'btw-body' }, ...kids));
	box.hidden = false;
	if (scroll && atEnd) { const b = box.querySelector('.btw-body'); if (b) b.scrollTop = b.scrollHeight; }
}
// a chat switch (session.js openSession): show that chat's side chat, or nothing
function btwFollow() {
	const id = S.current, side = id && shown()[id];
	if (cur && cur.chat === id && (cur.side === side || (!cur.side && (starting.has(id) || cur.err)))) return paint(); // the same chat again (a status refresh): a failed start keeps its error
	disconnect(); cur = null;
	if (side) connect(id, side); else if (id && starting.has(id)) { cur = Object.assign(blank(id, null), { question: starting.get(id), starting: true }); paint(true); } else paint();
}
return { btwAsk, btwFollow, btwOpen };
}
