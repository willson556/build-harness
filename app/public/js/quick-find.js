/* The Quick thought box as a search box (Ben, 2026-12-10, task board: "make the quick thought box also a general search box. It
   should have options for opening relevant chats or sending the typed text to them"; design and mockups:
   docs/research/2026-12-10-quick-search-workshop.md on branch quick-search-workshop). His picks on the card: the box on top with the
   results under it, Enter ALWAYS the quick thought unless he moves the highlight himself, "Undo only" (no preview card) for sending
   to a chat, a local guess at where the concierge would send it, and ⌘K to open it (app.js).

   Calm (Ben, 2026-12-13: "while typing in quick thought, the results shouldnt blink in/out. should just update live or pause while
   typing. the box jitters around too much"): the results on screen stay until the next full set is ready. SETTLE_MS after the last
   keystroke every source is asked at once (GET /api/find, files opened, files Claude touched, meetings); when all have answered (or
   WAIT_MS passed) the list is swapped in one go, keyed by row so unchanged rows keep their elements; an answer for an older query is
   dropped. A hairline at the top of the list says it is updating; nothing moves. The geometry is fixed: the sheet's top stays put
   (phone: from below the status bar down to the keyboard; desktop: a window pinned near the top, not centred), the result area has
   one height whatever it holds (rows, "type to find", "nothing found"), rows have fixed heights (snippet and chip lines always there)
   and a row's actions show in the mode line instead of growing the row.

   Preview (Ben, same day: "should also allow for previewing chat, by long pressing in quick thought search"): holding a chat row
   (HOLD_MS, finger or mouse; cancelled by moving), right-clicking it, or Space on the highlighted row opens a card over the results:
   title, project, profile, state, last run, the open question, the kept summary, the last message to it ("not from Ben" when build
   wrote it) and Claude's last reply, with Open, Send here (the usual 5 s Undo), Pin and Close. Like an iOS context menu it stays open
   after the finger lifts; a tap outside it, a swipe down on it, Esc or Space closes it. The typed text, the caret and the list's scroll
   are untouched. Its data comes from GET /api/find/peek/:id (lib/peek.mjs, every text masked), kept per chat while the sheet is open.

   Loaded by thoughtSheet() (js/chat-sheets.js) the first time the sheet opens, so nothing here costs the page's boot.
   Keys (from the box): ↓ ↑ walk the rows, Tab cycles the highlighted row's actions, Enter runs it (on the top row: the quick thought, as
   before), ⌘/Ctrl+Enter does the highlighted row's action AND opens that chat in its own popup window (runInWindow), Space previews it, Esc goes back to the top row. Touch: a tap opens, the
   row's own send button or a swipe right sends here, a swipe left pins, a hold previews; the swipes also with a mouse drag or a
   two-finger trackpad stroke. A send waits 5 s on the server (POST /api/outbox, lib/outbox.mjs) with Undo in the toast. */
import { h, api, ago, trunc, toast, fail } from '/js/core.js';
import { identicon, folderColor, folderIdent } from '/js/marks.js';
import { icon, iconSvg } from '/js/icons.js';
import { refGroups, chipCounts, chipBar, nextChip, chipName, gridMove, refParts, tileEl, refCard } from '/js/quick-find-refs.js';

const SETTLE_MS = 180, WAIT_MS = 1200, FIND_MS = 10000, HOLD_MS = 450, EXTRA_N = 3;
const words = (q) => String(q || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
const STATE_WORD = { waiting: 'waiting on you', working: 'working now' };
const WHY_WORD = { title: 'in title', project: 'in project', text: 'in text', typo: 'close spelling', meaning: 'by meaning' };
const looksLikeSearch = (t) => { const n = t.trim().split(/\s+/).length; return n <= 3 && !/\?\s*$/.test(t) && !/^(make|add|fix|check|ask|tell|let'?s|can|could|should|why|how|what|where|when|who|please|change|move|remove|turn|set|write|build|start)\b/i.test(t.trim()); };
const isChat = (r) => r && (r.kind === 'chat' || r.kind === 'continue');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ctx: { S, go, openViewer, togglePin, popTarget, closeSheet, reopen(text), newChatWith({cwd, account, text}), held() -> number of attached files, fine }
   opts: { sheet, inp, tbox, account }. -> { onKey(e) -> true when it took the key, refresh() } */
export function attachFind(ctx, { sheet, inp, tbox, account }) {
	const { S, go, openViewer, togglePin, closeSheet, reopen, newChatWith, continueIn, draftTo, fine } = ctx;
	const mode = h('div', { class: 'qf-mode', 'aria-live': 'polite' });
	const list = h('div', { class: 'qf-list', role: 'listbox', 'aria-label': 'Results' });
	const bar = h('div', { class: 'qf-bar', 'aria-hidden': 'true' });
	const peekEl = h('div', { class: 'qf-peek', role: 'dialog', 'aria-label': 'Chat preview', hidden: true });
	const wrap = h('div', { class: 'qf-wrap' }, bar, list, peekEl);
	// filter chips (Ben, 2026-12-15, layout C): All, Chats, Files, Links, Media; shown with a result set, picked by click, Tab on the top row or ← → on a row
	const chips = chipBar((k) => setChip(k));
	tbox.after(mode, chips.el, wrap);
	sheet.classList.add('qf'); // fixed geometry (app.css .thoughtsheet.qf; thoughtSheet() already sets it, so the sheet opens at its size)
	// iOS: when the page itself is scrolled under the keyboard (visualViewport.offsetTop), the sheet's top follows it so the box stays in view
	const vv = window.visualViewport, host = sheet.closest('.sheet');
	const syncTop = () => { if (!sheet.isConnected) { vv.removeEventListener('resize', syncTop); vv.removeEventListener('scroll', syncTop); return; } host?.style.setProperty('--qf-top', `${vv.scale > 1.02 ? 0 : Math.round(vv.offsetTop)}px`); };
	if (vv) { vv.addEventListener('resize', syncTop); vv.addEventListener('scroll', syncTop); syncTop(); }
	// view: the result set on screen { q, api, extra } (null: nothing typed); it changes only when a whole new set is ready
	const st = { seq: 0, t: 0, rows: [], sel: 0, moved: false, order: null, view: null, more: false, peek: null, chip: 'all', cols: 3 };
	const colsNow = () => (matchMedia('(min-width: 900px) and (pointer: fine)').matches ? 4 : 3); // the media grid's columns (app.css .qf-grid): asked at each build, so a window crossing 900 px follows
	const peeks = new Map(); // chat id -> { at: its row's last, p: Promise of /api/find/peek }
	// nothing typed: the files opened last, asked once per sheet (the chats come from S.sessions, already on the page), and each starter
	// chat's last words, asked once per chat with mask (POST /api/previews: secrets as [redacted], like every other text in this sheet)
	// Both only once the box has been seen empty (a sheet reopened with text goes straight to its search), and never asked twice per
	// sheet: a failure leaves the rows without them rather than asking again on every keystroke.
	const recent = { files: [], snips: new Map(), asked: new Set(), files0: false, muse: null };
	const later = () => { if (!st.view && sheet.isConnected) paint(); };
	function askSnips(ids) {
		if (!recent.files0) {
			recent.files0 = true;
			api('GET', `/api/recent-files?limit=${EXTRA_N}`).then((r) => { recent.files = Array.isArray(r?.items) ? r.items : []; if (recent.files.length) later(); }, () => {});
			api('GET', `/api/find/muse${account ? `?account=${encodeURIComponent(account)}` : ''}`).then((r) => { if (Array.isArray(r?.haiku) && r.haiku.length === 3 && !r.stale) { recent.muse = r; if (!inp.value.trim()) later(); } }, () => {}); // lib/muse.mjs: Haiku's haiku and pick replace the local ones in place (a stale one, for an older state, is not used; once he types, it waits for the box to empty)
		}
		const want = ids.filter((id) => !recent.asked.has(id)); if (!want.length) return;
		for (const id of want) recent.asked.add(id);
		api('POST', '/api/previews', { ids: want, mask: true }).then((r) => { for (const [id, t] of Object.entries(r?.previews || {})) if (t) recent.snips.set(id, String(t).replace(/\s+/g, ' ').trim()); later(); }, () => {});
	}

	// ----- what to show (from the view on screen, never half of a new one)
	function build() {
		const out = [{ key: 'q', kind: 'thought', acts: ['Send to the concierge'], act: 0 }], v = st.view;
		if (!v) return starter(out);
		const a = v.api, groups = [], chip = st.chip, chatsToo = chip === 'all' || chip === 'chats';
		const g = a?.guess, seen = new Set();
		if (chatsToo && a && g && !looksLikeSearch(v.q)) {
			const rows = [];
			if (g.kind === 'continue') { rows.push({ key: 'g:' + g.chat.id, kind: 'continue', chat: g.chat, acts: ['Send here', 'Continue here', 'Open'], act: 0 }); seen.add(g.chat.id); }
			const proj = g.kind === 'continue' ? g.chat.project : g.project, cwd = g.kind === 'continue' ? (a.chats.find((c) => c.id === g.chat.id)?.cwd || null) : g.cwd;
			if (proj && cwd) rows.push({ key: 'g:new', kind: 'newchat', project: proj, cwd, account: g.kind === 'continue' ? g.chat.account : g.account, blocked: g.blocked || null, fresh: g.kind === 'continue', acts: ['New chat with this'], act: 0 });
			if (rows.length) groups.push({ title: 'Where it could go', note: 'a guess: the concierge decides when you send', rows });
		}
		let chats = chatsToo ? (a?.chats || []).filter((c) => !seen.has(c.id)) : [];
		if (st.moved && st.order) { const pos = new Map(st.order.map((id, i) => [id, i])); chats = [...chats].sort((x, y) => (pos.has(x.id) ? pos.get(x.id) : 1e6) - (pos.has(y.id) ? pos.get(y.id) : 1e6)); } // he is in the list: nothing jumps
		const all = chip === 'chats' || st.more, shown = chats.slice(0, all ? 12 : 5);
		if (shown.length) groups.push({ title: 'Chats', note: `${chats.length}${chats.length >= 12 ? '+' : ''} found`, rows: shown.map((c) => ({ key: 'c:' + c.id, kind: 'chat', chat: c, acts: chatActs(c), act: 0 })), more: !all && chats.length > 5 ? chats.length - 5 : 0 });
		if (chatsToo && a?.projects?.length) groups.push({ title: 'Projects', rows: a.projects.map((p) => ({ key: 'p:' + p.account + p.name, kind: 'project', p, acts: ['New chat with this'], act: 0 })) });
		const ex = v.extra || {};
		st.cols = colsNow();
		if (chip !== 'chats') groups.push(...refGroups(ex.refs, chip, st.cols)); // files, links and media (js/quick-find-refs.js): All shows a few of each, a chip all of one kind
		if (chatsToo && ex.meetings?.length) groups.push({ title: 'Meetings', rows: ex.meetings.slice(0, chip === 'chats' ? 6 : EXTRA_N).map((m) => ({ key: 'm:' + m.mid, kind: 'meeting', m, acts: ['Open'], act: 0 })) });
		for (const gr of groups) { gr.start = out.length; if (gr.grid) gr.rows.forEach((r, at) => { r.grid = { g: gr.title, at, n: gr.rows.length }; }); out.push(...gr.rows); }
		out.groups = groups;
		return out;
	}

	const chatActs = (c, typed = true) => (c.concierge ? ['Open', 'Preview'] : ['Open', ...(typed ? ['Send here', ...(c.state === 'working' ? ['Send after it finishes'] : []), 'Continue here'] : []), ...(c.archived ? [] : [c.pinned ? 'Unpin' : 'Pin']), 'Preview']);
	/* Before a search has answered (Ben, 2026-12-14, task board: "the empty Quick thought sheet has a big blank space under the input. Fill
	   it with something interesting and useful when nothing is typed yet, such as recent chats, pending items, or shortcuts"): the chats
	   that need him (a question card, a secret form, an unread reply), the ones working now, the latest others, and the files he opened
	   last. All from S.sessions (a hidden job only when it waits on him, never the open chat or the concierge under Recent),
	   keyed 's:' so a search's own rows never take their place by accident. They behave as search rows: a tap opens, a hold previews, a
	   swipe left pins; with nothing typed there is nothing to send, so Send here and Continue here join once he types. Like any set on
	   screen it stays while he types until the search's set is ready (calm). */
	// a haiku made here at once from the counts (5-7-5), shown until Haiku's own arrives (lib/muse.mjs); asks = open cards, attn = asks + unread
	function localHaiku(asks, attn, busy) {
		if (asks) return [asks === 1 ? 'A question waits here' : 'Some questions wait here', busy ? 'while the busy ones hum on' : 'the others rest, quiet, still', 'tap, and they move on'];
		if (attn) return ['Fresh replies have come', 'work finished while you were out', 'go see what they found'];
		if (busy) return ['Keys click, agents hum', 'nothing waits on you right now', 'sip your tea, then think'];
		return ['All the chats are still', 'a calm desk, an empty box', 'what shall we start next?'];
	}
	function starter(out) {
		const typed = Boolean(inp.value.trim());
		// the sidebar's own rules (js/sidebar.js isAttn / isActive): change them together
		const attn = (s) => s.state === 'requires_action' || s.asks > 0 || (Boolean(s.unread) && s.id !== S.current && s.state !== 'running');
		const busyNow = (s) => s.state === 'running' || s.bg > 0;
		const pool = (S.sessions || []).filter((s) => (!account || s.account === account) && !s.archived && !s.archivedRow && (!s.job || s.pinned || attn(s)));
		const byLast = (a, b) => (b.last || 0) - (a.last || 0);
		const need = pool.filter(attn).sort(byLast), work = pool.filter((s) => !attn(s) && busyNow(s)).sort(byLast);
		const seen = new Set([...need, ...work].map((s) => s.id));
		const rest = pool.filter((s) => !seen.has(s.id) && s.id !== S.current && !s.concierge && !s.job).sort(byLast);
		// the suggestion (Ben, 2026-12-14: "maybe a quick playful haiku suggestion as well as chat selection based on all chats' current
		// state"): Haiku's pick when it has answered (lib/muse.mjs), else the first that needs him, else the newest working, else the newest
		const m = recent.muse, mPick = m?.pick && pool.find((s) => s.id === m.pick);
		const pick = mPick || need[0] || work[0] || rest[0] || null;
		const why = mPick && m.why ? m.why : !pick ? '' : pick.state === 'requires_action' || pick.asks > 0 ? 'It is waiting on you' : attn(pick) ? 'Its reply is not read yet' : busyNow(pick) ? 'Working on it now' : 'Where you left off';
		const verse = !pick ? null : m?.haiku || localHaiku(need.filter((s) => s.state === 'requires_action' || s.asks > 0).length, need.length, work.length);
		const drop = (l) => l.filter((s) => s.id !== pick?.id);
		const need2 = drop(need), work2 = drop(work), rest2 = drop(rest);
		const n1 = need2.slice(0, 4), n2 = work2.slice(0, 3), n3 = rest2.slice(0, Math.max(3, 8 - n1.length - n2.length));
		const row = (s) => {
			const waits = s.state === 'requires_action' || s.asks > 0;
			const c = { id: s.id, title: s.title || 'New chat', project: s.project || null, account: s.account, mark: s.mark, pinned: Boolean(s.pinned), archived: false, job: Boolean(s.job), concierge: Boolean(s.concierge), last: s.last || 0,
				state: waits ? 'waiting' : busyNow(s) ? 'working' : s.state === 'asleep' ? 'asleep' : 'idle', unread: !waits && Boolean(s.unread) && s.id !== S.current && s.state !== 'running',
				snip: recent.snips.has(s.id) ? { text: recent.snips.get(s.id) } : null, why: [] };
			return { key: 's:' + s.id, kind: 'chat', chat: c, acts: chatActs(c, typed), act: 0 };
		};
		if (!typed) askSnips([pick, ...n1, ...n2, ...n3].filter(Boolean).map((s) => s.id));
		const groups = [];
		if (pick) { const r = row(pick); r.key = 'p:' + pick.id; r.chat.snip = { text: why }; groups.push({ title: 'Suggested', verse, rows: [r] }); }
		if (n1.length) groups.push({ title: 'Needs you', note: need2.length > n1.length ? `${need2.length} in all` : null, rows: n1.map(row) });
		if (n2.length) groups.push({ title: 'Working', note: work2.length > n2.length ? `${work2.length} in all` : null, rows: n2.map(row) });
		if (n3.length) groups.push({ title: 'Recent', rows: n3.map(row) });
		const files = recent.files.slice(0, EXTRA_N).map((f) => ({ key: 'sf:' + f.path, kind: 'file', f: { path: f.path, kind: f.kind, at: f.at, edit: false }, acts: ['Open'], act: 0 }));
		if (files.length) groups.push({ title: 'Recent files', rows: files });
		for (const gr of groups) { gr.start = out.length; out.push(...gr.rows); }
		out.groups = groups;
		return out;
	}

	// ----- paint
	function snipEl(sn) {
		const parts = [];
		if (sn?.text) {
			let t = sn.text; if (sn.at > 18) { let a = sn.at - 16; const m = t.lastIndexOf('[redacted]', a); if (m >= 0 && m + 10 > a) a = m; /* never inside a marker */ t = '…' + t.slice(a); sn = { ...sn, at: sn.at - a + 1 }; } // one line: the match stays in view
			const put = (s) => { for (const [i, piece] of s.split('[redacted]').entries()) { if (i) parts.push(h('span', { class: 'qf-secret', title: 'Hidden: it looked like a secret' }, '•••• hidden')); if (piece) parts.push(piece); } };
			if (sn.at >= 0 && sn.len) { put(t.slice(0, sn.at)); parts.push(h('mark', null, t.slice(sn.at, sn.at + sn.len))); put(t.slice(sn.at + sn.len)); } else put(t);
		}
		return h('div', { class: 'qf-snip' }, ...(parts.length ? parts : [' '])); // always one line: a row never grows when its snippet comes
	}
	const chip = (t, cls = '') => h('span', { class: 'qf-tag ' + cls }, t);
	const masked = (t) => String(t || '').split('[redacted]').flatMap((piece, i) => [i ? h('span', { class: 'qf-secret', title: 'Hidden: it looked like a secret' }, '•••• hidden') : null, piece || null]).filter(Boolean); // the server's [redacted] as the same chip
	function rowEl(r, i) {
		if (r.kind === 'tile') { const t = h('div', { class: 'qf-tile' + (i === st.sel ? ' on' : ''), role: 'option', id: `qf-${i}`, 'aria-selected': String(i === st.sel), 'aria-label': r.ref.name, title: r.ref.show || r.ref.name, 'data-i': i, 'data-key': r.key }, ...tileEl(r.ref, S.current)); gestures(t, t, r, i); return t; } // a picture in the media strip or grid
		let lead, name, sub = null, tags = [], side = null, send = null;
		if (r.kind === 'ref') ({ lead, name, sub, side, tags } = refParts(r.ref, { masked })); // a file or link (js/quick-find-refs.js)
		else if (r.kind === 'thought') {
			lead = h('span', { class: 'qf-ic qf-conc' }, icon('bubble', 16)); name = inp.value.trim() ? 'Send as a quick thought' : 'Type a quick thought';
			const v = st.view, g = v?.api && v.q === inp.value.trim() && !looksLikeSearch(v.q) ? v.api.guess : null; // a guess only for the text it was made for
			sub = h('span', { class: 'qf-sub1' }, g ? (g.kind === 'continue' ? `likely continues in “${trunc(g.chat.title, 40)}”` : `likely a new chat in ${g.project || 'a project'}`) : 'to the concierge');
		} else if (isChat(r)) {
			const c = r.chat; lead = folderIdent(identicon(c.id, c.mark), folderColor(c.project)); lead.classList.add('qf-id');
			name = r.kind === 'continue' ? `Continue in “${c.title}”` : c.title; side = c.last ? ago(c.last) : null;
			lead = h('span', { class: 'qf-idw' }, lead, c.state === 'waiting' || c.state === 'working' ? h('span', { class: 'qf-st ' + c.state }) : null);
			sub = r.kind === 'continue' ? h('div', { class: 'qf-snip' }, ' ') : snipEl(c.snip);
			if (r.kind === 'continue') tags = [chip('same topic', 'ok'), chip(c.state === 'asleep' ? 'idle' : c.state), c.project ? chip(c.project) : null];
			else tags = [STATE_WORD[c.state] ? chip(STATE_WORD[c.state], c.state) : null, c.unread ? chip('unread', 'unread') : null, S.accounts?.length > 1 && c.account !== (account || S.defaultAccount) ? chip(c.account, 'qf-acct') : null, c.archived ? chip('archived', 'arch') : null, c.job ? chip('job') : null, c.pinned ? chip('pinned') : null, c.project ? chip(c.project) : null, ...(c.why || []).map((w) => chip(WHY_WORD[w] || w, 'why'))];
			if (r.acts.includes('Send here')) send = h('button', { class: 'qf-send', type: 'button', 'aria-label': `Send to “${c.title}”`, title: `Send what you typed to “${c.title}” (5 s to undo)`, html: iconSvg('up', 18), onclick: (e) => { e.stopPropagation(); sendTo(c, 'now'); } });
		} else if (r.kind === 'newchat') {
			lead = h('span', { class: 'qf-ic' }, icon('plus', 16)); name = `New chat in ${r.project}`;
			sub = h('span', { class: 'qf-sub1' }, r.blocked ? `Not “${trunc(r.blocked.title, 36)}”: ${r.blocked.why}.` : r.fresh ? 'or start fresh, with what you typed in its box' : 'what you typed goes in its box');
		} else if (r.kind === 'project') {
			lead = h('span', { class: 'qf-ic' }, icon('files', 16)); name = r.p.name; sub = h('span', { class: 'qf-sub1' }, `${r.p.chats} chat${r.p.chats === 1 ? '' : 's'} · new chat here with what you typed`);
			if (S.accounts?.length > 1) tags = [chip(r.p.account, 'qf-acct')];
		} else if (r.kind === 'file') {
			lead = h('span', { class: 'qf-ic' }, icon(r.f.kind === 'dir' ? 'files' : 'file', 16)); name = r.f.path.replace(/[/\\]+$/, '').split(/[/\\]/).pop();
			sub = h('span', { class: 'qf-sub1' }, r.f.path.replace(/^\/home\/[^/]+(?=\/|$)/, '~')); side = r.f.at ? ago(r.f.at) : null; if (r.f.edit) tags = [chip('Claude edited', 'why')];
		} else {
			lead = h('span', { class: 'qf-ic' }, icon('meeting', 16)); name = r.m.title || 'Meeting'; side = r.m.start ? ago(r.m.start) : null; sub = h('span', { class: 'qf-sub1' }, r.m.project || ' ');
		}
		const kind = r.kind === 'thought' ? ' qf-top' : isChat(r) || r.kind === 'ref' ? ' qf-chatrow' : ' qf-one';
		const row = h('div', { class: 'qf-row' + kind + (i === st.sel ? ' on' : ''), role: 'option', id: `qf-${i}`, 'aria-selected': String(i === st.sel), 'data-i': i, 'data-key': r.key },
			lead, h('div', { class: 'qf-main' }, h('div', { class: 'qf-l1' }, h('span', { class: 'qf-name' }, name), r.kind === 'thought' ? sub : null, side ? h('span', { class: 'qf-ago' }, side) : null), r.kind === 'thought' ? null : sub, isChat(r) || r.kind === 'ref' ? h('div', { class: 'qf-tags' }, ...tags.filter(Boolean)) : null), send);
		const rw = h('div', { class: 'qf-rw' }, h('div', { class: 'qf-under' }, h('span', { class: 'l' }, r.acts.includes('Send here') ? 'Send here' : ''), h('span', { class: 'r' }, r.acts.find((a) => /Pin/.test(a)) || '')), row);
		gestures(rw, row, r, i);
		return rw;
	}
	// keyed repaint: a row whose content did not change keeps its element (and the drag or hover on it); a drag in progress holds repaints.
	// The highlight is a class on the kept element (paintMode), so moving it never rebuilds a row.
	const made = new Map();
	const sigOf = (r, i) => JSON.stringify([r.key, i, r.acts, r.chat && [r.chat.title, r.chat.state, r.chat.pinned, r.chat.why, r.chat.snip, r.chat.last, r.chat.project, r.chat.archived], r.blocked, r.f, r.m, r.p, r.ref, r.grid?.at, r.kind === 'thought' ? [st.view?.q, st.view?.api?.guess, st.view?.q === inp.value.trim(), !inp.value.trim()] : 0]);
	function paint() {
		if (st.drag) { st.dirty = true; return; }
		const keep = st.rows[st.sel]?.key, oldActs = new Map(st.rows.map((r) => [r.key, r.act]));
		const rows = build(); st.rows = rows;
		for (const r of rows) if (oldActs.has(r.key) && oldActs.get(r.key) < r.acts.length) r.act = oldActs.get(r.key);
		const k = keep ? rows.findIndex((r) => r.key === keep) : -1; st.sel = k >= 0 ? k : 0;
		if (keep && keep !== 'q' && k < 0) st.lost = Date.now(); // the row he had picked is gone: Enter waits a beat (onKey) instead of sending the thought
		if (st.sel === 0) st.moved = false;
		const el = (r, i) => { const sg = sigOf(r, i), m = made.get(r.key); if (m && m.sig === sg) return m.el; const e = rowEl(r, i); made.set(r.key, { sig: sg, el: e }); return e; };
		const kids = [el(rows[0], 0)], inner = [];
		for (const g of rows.groups || []) {
			if (g.verse) { const vk = 'v:' + g.verse.join('|'); if (!made.has(vk)) made.set(vk, { el: h('div', { class: 'qf-verse', role: 'note', 'aria-label': 'A haiku on how your chats stand' }, ...g.verse.map((l) => h('div', null, l))) }); kids.push(made.get(vk).el); }
			const hk = 'h:' + g.title + '|' + (g.note || '') + '|' + (g.chip || '');
			if (!made.has(hk)) made.set(hk, { el: h('div', { class: 'qf-head' }, h('span', null, g.title), g.note ? (g.chip ? h('button', { class: 'qf-note qf-tochip', type: 'button', tabindex: '-1', onclick: () => setChip(g.chip) }, `${g.note} · see all`) : h('span', { class: 'qf-note' }, g.note)) : null) });
			kids.push(made.get(hk).el);
			if (g.grid) { // tiles in a grid: the strip in All, the whole list under Media (kept elements, so a picture never loads twice)
				const gk = 'grid:' + st.chip; if (!made.has(gk)) made.set(gk, { el: h('div', { class: 'qf-grid' + (st.chip === 'all' ? ' strip' : '') }) });
				const box = made.get(gk).el, tiles = g.rows.map((r, j) => el(r, g.start + j)); inner.push(...tiles);
				if (box.children.length !== tiles.length || tiles.some((t, k) => box.children[k] !== t)) box.replaceChildren(...tiles);
				kids.push(box);
			} else g.rows.forEach((r, j) => kids.push(el(r, g.start + j)));
			if (g.more) { const mk = 'more:' + g.more; if (!made.has(mk)) made.set(mk, { el: h('button', { class: 'qf-more', type: 'button', onclick: () => { st.more = true; paint(); } }, `Show ${g.more} more`) }); kids.push(made.get(mk).el); }
		}
		// the same area holds "type to find" and "nothing found": one height for every state
		if (rows.length < 2) { const v = st.view, ek = v ? 'empty:' + (v.api?.unavailable ? 'na:' : 'none:') + st.chip + ':' + v.q : 'empty:start'; if (!made.has(ek)) made.set(ek, { el: h('div', { class: 'qf-empty' }, v?.api?.unavailable ? `Search is not ready (${trunc(v.api.unavailable, 60)}). Enter still sends it as a quick thought.` : v && st.chip !== 'all' && st.chip !== 'chats' && (!v.extra?.refs || v.extra.refs.partial) ? 'Looking…' : v && st.chip !== 'all' ? `No ${chipName(st.chip).toLowerCase()} for “${trunc(v.q, 40)}”. ${fine ? 'Tab for the others; ' : ''}Enter still sends it as a quick thought.` : v ? `Nothing found for “${trunc(v.q, 40)}”. Enter still sends it as a quick thought.` : '') }); kids.push(made.get(ek).el); }
		const live = new Set([...kids, ...inner]); for (const [key, m] of made) if (!live.has(m.el)) made.delete(key);
		const cur = list.children;
		if (cur.length !== kids.length || kids.some((x, i) => cur[i] !== x)) list.replaceChildren(...kids);
		chips.paint(Boolean(st.view), st.chip, chipCounts(st.view)); // in the same frame as the set it counts
		paintMode();
	}
	function paintMode() {
		const r = st.rows[st.sel]; if (!r) return;
		const a = r.acts[r.act], nm = r.chat?.title || r.p?.name || r.f?.path?.split('/').pop() || r.ref?.name || r.m?.title || '';
		const what = r.kind === 'thought' ? 'send to the concierge' : a === 'Send here' ? `send to “${trunc(nm, 40)}” (5 s to undo)` : a === 'Send after it finishes' ? `send to “${trunc(nm, 34)}” after it finishes` : a === 'Continue here' ? `continue in “${trunc(nm, 34)}” (what you typed goes in its box)` : a === 'New chat with this' ? `new chat in ${r.project || r.p?.name}` : a === 'Open its chat' ? `open “${trunc(r.ref.chat?.title || '', 40)}”` : a.startsWith('Copy') ? a.toLowerCase() : `${a.toLowerCase()} “${trunc(nm, 40)}”`;
		// a highlighted row's actions sit in the mode line (Tab walks them), so the row itself never grows
		const tail = st.sel > 0 && r.acts.length > 1 ? h('span', { class: 'qf-acts' }, ...r.acts.map((x, j) => h('button', { class: 'qf-act' + (j === r.act ? ' on' : ''), type: 'button', tabindex: '-1', onclick: (e) => { e.stopPropagation(); r.act = j; run(r); } }, x)))
			: r.kind === 'thought' && (st.rows.length > 1 || (st.view && fine)) ? h('span', { class: 'qf-hint' }, fine ? [st.rows.length > 1 ? (st.view && looksLikeSearch(st.view.q) ? 'a search? ↓ to pick' : '↓ results') : null, st.view ? `Tab: ${chipName(nextChip(st.chip, 1, chipCounts(st.view)))}` : null].filter(Boolean).join(' · ') : st.view && looksLikeSearch(st.view.q) ? 'a search? tap a result' : 'hold to preview') : '';
		mode.replaceChildren(h('span', { class: 'qf-dot' + (r.kind === 'thought' ? '' : a.startsWith('Send') ? ' tosend' : ' open') }), h('span', { class: 'qf-what' }, 'Enter: ', h('b', null, what)), tail);
		// nothing typed: the starter set (starter()) under a dimmed top row and no mode line until he moves into it; with nothing at all to
		// show, the sheet stays as minimal as it was (Ben, 2026-11-17: "minimal and low text")
		const empty = !inp.value.trim(), idle = empty && st.rows.length < 2;
		mode.classList.toggle('quiet', empty && st.sel === 0); wrap.classList.toggle('idle', idle); // hidden, not removed: their space is kept, so nothing moves when typing starts
		list.querySelector('.qf-row.qf-top')?.classList.toggle('blank', empty);
		for (const el of list.querySelectorAll('.qf-row, .qf-tile')) { const on = Number(el.dataset.i) === st.sel; el.classList.toggle('on', on); el.setAttribute('aria-selected', String(on)); }
		inp.setAttribute('aria-activedescendant', `qf-${st.sel}`);
	}
	function select(i, scroll = true) {
		const n = Math.max(0, Math.min(st.rows.length - 1, i));
		if (n !== st.sel) { const was = st.rows[st.sel]; if (was) was.act = 0; st.sel = n; /* a Tab choice holds only while on that row */ if (n > 0 && !st.moved) { st.moved = true; st.order = st.rows.filter((r) => r.kind === 'chat').map((r) => r.chat.id); } paintMode(); }
		if (scroll) list.querySelector(`[data-i="${st.sel}"]`)?.scrollIntoView({ block: 'nearest' });
	}

	// ----- asking: after a pause, every source at once; the set goes on screen whole, and only if it is still the newest
	const busy = (on) => bar.classList.toggle('on', on);
	function query() {
		const text = inp.value.trim(), seq = ++st.seq;
		clearTimeout(st.t); closePeek();
		// new text: the highlight goes back to the top row, so Enter is the quick thought again until he picks a result
		if (st.rows[st.sel]) st.rows[st.sel].act = 0;
		st.sel = 0; st.moved = false; st.order = null;
		if (!text) { busy(false); st.view = null; st.more = false; st.chip = 'all'; paint(); return; } // emptied: the area says what it is for (keyed: a repaint of the same state changes nothing)
		if (!words(text).length) { busy(false); paint(); return; } // one letter is too little to search: what is on screen stays (typing over a selection starts with one)
		paint(); // keyed: only the top row changes (its guess is for the old text)
		st.t = setTimeout(async () => {
			busy(true);
			const q = encodeURIComponent(text), acct = account ? `&account=${encodeURIComponent(account)}` : '';
			// the chats are the point: their answer is waited for (a cold meaning model can take seconds); the other sources get until it
			// answers, at least WAIT_MS, and anything later waits for the next query. Until then the set on screen stays as it is.
			const fP = api('GET', `/api/find?q=${q}${acct}`).then((r) => (Array.isArray(r?.chats) ? r : { error: 'no answer' }), (e) => ({ error: e.message || String(e) }));
			const fDone = Promise.race([fP, sleep(FIND_MS).then(() => ({ error: 'it took too long' }))]);
			const late = Promise.all([fDone, sleep(WAIT_MS)]);
			const extra = (p) => Promise.race([p.then((v) => v, () => null), late.then(() => null)]);
			// files, links and media (lib/find-refs.mjs: opened, touched, written in chats and pinned, one row each, hidden and missing ones left out)
			const refsP = api('GET', `/api/find/refs?q=${q}${acct}`).catch(() => null);
			const [f, refs, meetings] = await Promise.all([fDone, extra(refsP), extra(api('GET', `/api/meetings?q=${q}&limit=6`))]);
			if (seq !== st.seq) return; // a newer query is on its way: this one never reaches the screen
			busy(false);
			const keep = st.view?.q === text ? st.view : null; // only the same text may keep a slow source's rows
			st.view = { q: text, api: f.error ? { chats: [], projects: [], guess: null, unavailable: f.error } : { ...f, projects: f.projects || [] }, extra: { refs: Array.isArray(refs?.items) ? refs : keep?.extra?.refs ?? null, meetings: meetings?.meetings ?? keep?.extra?.meetings ?? [] } };
			st.more = false; paint();
			lateRefs(st.view, seq, refs ? null : refsP, `/api/find/refs?q=${q}${acct}`, refs?.partial ? 1 : 0);
		}, SETTLE_MS);
	}

	/* files, links and media that came after the set went on screen (a slow existence check), or came partial (the server checks files
	   against a deadline, lib/find-refs.mjs): put in when they arrive, only into the same set (same query, nothing newer typed), once
	   more after a beat when partial. Only the files, links and media groups and the chip counts change; the chats stay where they are. */
	function lateRefs(v, seq, p, url, again) {
		const fresh = () => st.seq === seq && st.view === v;
		const put = (r) => { if (!fresh() || !Array.isArray(r?.items)) return; v.extra.refs = r; paint(); if (r.partial && again < 2) lateRefs(v, seq, null, url, again + 1); };
		if (p) p.then(put);
		else if (again) setTimeout(() => { if (fresh()) api('GET', url).then(put, () => {}); }, 1200);
	}
	// a chip picked (click, Tab on the top row, ← → on a row): the same set, another cut of it; the highlight stays in the box or goes to the first row
	function setChip(k) {
		if (!st.view || k === st.chip) return;
		const inList = st.sel > 0; closePeek();
		st.chip = k; st.more = false; st.moved = false; st.order = null;
		if (st.rows[st.sel]) st.rows[st.sel].act = 0;
		st.sel = 0; paint(); list.scrollTop = 0;
		if (inList && st.rows.length > 1) select(1);
	}
	// ----- doing
	// the chat a toast names, as a link to it with its identicon (Ben, 2026-12-11); Undo stays in the toast
	const link = (c) => h('a', { class: 'tlink', href: `#/s/${c.id}`, title: `Open “${c.title}”`, onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(`#/s/${c.id}`); } }, identicon(c.id, c.mark), `“${trunc(c.title, 40)}”`);
	async function sendTo(c, when) {
		const text = inp.value.trim();
		if (st.sending) return; // a double press or a held key sends once
		if (!text) { toast('Type what to send first.'); inp.focus(); return; }
		if (ctx.held?.()) { toast('Attached files go with a quick thought only. Send it as a quick thought, or attach them in that chat.'); return; }
		st.sending = true;
		let r; try { r = await api('POST', '/api/outbox', { to: c.id, text, when }); } catch (e) { st.sending = false; return fail(e); }
		closeSheet();
		const how = when === 'after' ? ', after it finishes' : c.state === 'working' ? ', into its current turn' : c.state === 'waiting' ? ' (its question card stays open)' : '';
		const what = c.archived ? 'archived chat ' : S.accounts?.length > 1 && c.account !== (account || S.defaultAccount) ? `${c.account} chat ` : '';
		let undone = false;
		const hold = Math.max(1000, Number(r.holdMs) || 5000);
		toast(h('span', null, `Sending to ${what}`, link(c), `${how}…`), { label: 'Undo', ms: hold, run: async () => {
			undone = true;
			try { const u = await api('DELETE', `/api/outbox/${r.id}`); reopen(u.text || text); }
			catch (e) { if (/already went/i.test(e.message || '')) toast(h('span', null, 'Too late: it already went to ', link(c), '.')); else toast(`Could not undo: ${e.message || e}. It goes out unless you stop it in that chat.`); }
		} });
		// a send that failed on the way says so, with its text back: asked until it is sent or failed (a cold chat can take a while)
		let tries = 0, gone = 0;
		const look = async () => { if (undone || ++tries > 40) return; let s = null; try { s = await api('GET', `/api/outbox/${r.id}`); } catch {} if (!s && ++gone >= 3) return; /* unknown three times (a restart forgot it): stop asking */ if (s?.state === 'failed') toast(h('span', null, 'Not sent to ', link(c), `: ${s.error}`), { label: 'Edit', run: () => reopen(text) }); else if (s?.state !== 'sent' && s?.state !== 'cancelled') setTimeout(look, 1500); };
		setTimeout(look, hold + 1000);
	}
	function pin(c) {
		const s = (S.sessions || []).find((x) => x.id === c.id);
		if (!s) { toast('Open it to pin it.'); return false; }
		togglePin(s); c.pinned = !c.pinned; return true;
	}
	/* ⌘Enter / ⌃Enter on a highlighted chat (Ben, 2026-12-16: "Cmd+Enter should do the selected action (send here, etc.) and also open
	   that chat in a new window, using the same tabless pop-up window as the pop-out button and cmd-click on file links"): the action the
	   mode line shows (Tab picks it), done without leaving this page, and the chat in its own popup (popTarget → popOut, opened inside the
	   key's user activation, before anything is awaited). Open and Preview are only the window; Continue here puts the text in the chat's
	   draft, which the window opens with; Send here / after go through the outbox with Undo as always. A file or meeting row opens in a
	   window too (the viewer alone, the app); other rows are not chats and keep a toast. */
	function runInWindow(r) {
		const a = r.acts[r.act], text = inp.value.trim();
		if (!isChat(r)) {
			if (r.kind === 'file' && ctx.popTarget) { closeSheet(); ctx.popTarget({ fp: r.f.path }); return; }
			if (r.kind === 'meeting' && ctx.popTarget) { closeSheet(); ctx.popTarget({ route: `#/meetings/${r.m.mid}` }); return; }
			toast('That row is not a chat: ⌘Enter opens a chat in its own window.'); return;
		}
		const c = r.chat, pop = () => ctx.popTarget?.({ route: `#/s/${c.id}` });
		if (a === 'Send here' || a === 'Send after it finishes') {
			if (!text) { toast('Type what to send first.'); return; } // nothing happens, as before: not a window with nothing sent
			if (ctx.held?.()) { sendTo(c, 'now'); return; } // it says why it will not send; no window either
			pop(); sendTo(c, a === 'Send here' ? 'now' : 'after'); return;
		}
		if (a === 'Continue here' && text) { closeSheet(); draftTo(c.id, text); pop(); if (ctx.held?.()) toast('Attached files stay with the quick thought. Attach them again in the chat.'); return; }
		if (a === 'Pin' || a === 'Unpin') run(r); // the pin changes here, the window opens as well
		closeSheet(); pop();
	}
	function run(r) {
		const a = r.acts[r.act], text = inp.value.trim();
		if (r.kind === 'thought') return false;
		if (a === 'Send here') { sendTo(r.chat, 'now'); return true; }
		if (a === 'Send after it finishes') { sendTo(r.chat, 'after'); return true; }
		if (a === 'Preview') { openPeek(r); return true; }
		if (a === 'Pin' || a === 'Unpin') { if (pin(r.chat)) { r.acts = r.acts.map((x) => (x === a ? (a === 'Pin' ? 'Unpin' : 'Pin') : x)); made.delete(r.key); paint(); } return true; }
		// Continue here (Ben, 2026-12-14: "add a option for 'continue here' which opens the quick thought text in that box"): the chat
		// opens with what was typed in its message box, after any draft it had, not sent
		if (a === 'Continue here' && text) { closeSheet(); continueIn(r.chat, text); if (ctx.held?.()) toast('Attached files stay with the quick thought. Attach them again in the chat.'); return true; }
		if (a === 'New chat with this') { closeSheet(); newChatWith({ cwd: r.kind === 'project' ? r.p.cwd : r.cwd, account: r.kind === 'project' ? r.p.account : r.account, text }); return true; }
		if (r.kind === 'ref' || r.kind === 'tile') return openRef(r.ref, a);
		closeSheet();
		if (isChat(r)) { go(`#/s/${r.chat.id}`); if (text) toast(`Opened “${trunc(r.chat.title, 40)}”.`, { label: 'Back to the thought', run: () => reopen(text) }); }
		else if (r.kind === 'file') openViewer(r.f.path);
		else if (r.kind === 'meeting') go(`#/meetings/${r.m.mid}`);
		return true;
	}

	// a file, link or picture: Open shows it in the chat it came from (Ben, 2026-12-15, on the card: "In the chat it came from"): that chat
	// opens and the file opens in its viewer, beside it (a picture on a desktop in the media overlay, as js/viewer.js decides); a link and
	// an attached picture open in a new tab; Open its chat opens the chat alone; Copy keeps the sheet open
	function openRef(x, a) {
		if (a.startsWith('Copy')) { const t = x.href || x.path; navigator.clipboard?.writeText(t).then(() => toast(a === 'Copy link' ? 'Link copied.' : 'Path copied.'), () => toast('Could not copy it.')); return true; }
		if (a === 'Open its chat' && x.chat) { closeSheet(); go(`#/s/${x.chat.id}`); return true; }
		if (x.kind === 'link' || x.upload) { window.open(x.href || x.path, '_blank', 'noopener'); closeSheet(); return true; } // a picture attached to a message is a page URL (/uploads/…), not a path
		closeSheet(); inItsChat(x); return true;
	}
	// the chat first, then the file: a chat switch hands the viewer over to the arriving chat (viewerFollow in js/session.js), so the file
	// opens once that chat is the open one (at most 4 s; else where it is)
	async function inItsChat(x) {
		const id = x.chat?.id;
		if (id && S.current !== id) {
			go(`#/s/${id}`);
			for (let i = 0; i < 100 && S.current !== id; i++) await sleep(40);
			await new Promise((r) => requestAnimationFrame(() => r()));
		}
		openViewer(x.path);
	}
	// ----- the preview card (long press, right-click, Space)
	function peekData(c) {
		const hit = peeks.get(c.id);
		if (hit && hit.at === (c.last || 0)) return hit.p;
		const p = api('GET', `/api/find/peek/${c.id}`).catch((e) => { peeks.delete(c.id); return { error: e.message || String(e) }; }); // a failure is asked again next time
		peeks.set(c.id, { at: c.last || 0, p }); return p;
	}
	const sums = new Map(); // chat id -> { at, p }: the Haiku summary, asked once per chat state
	function peekSummary(c) {
		const hit = sums.get(c.id);
		if (hit && hit.at === (c.last || 0)) return hit.p;
		const p = api('GET', `/api/find/peek/${c.id}/summary`).catch(() => { sums.delete(c.id); return { error: 'Could not summarize it.' }; });
		sums.set(c.id, { at: c.last || 0, p }); return p;
	}
	function closePeek() {
		if (!st.peek) return;
		st.peek = null; peekEl.hidden = true; peekEl.replaceChildren(); wrap.classList.remove('peeking');
		if (document.activeElement !== inp && sheet.isConnected) inp.focus({ preventScroll: true });
	}
	function openPeek(r, { held = false } = {}) {
		if (r.kind === 'ref' || r.kind === 'tile') return openRefPeek(r, held);
		if (!isChat(r)) return;
		const c = r.chat, id = c.id; st.peek = { id, r };
		const say = (t, cls) => h('div', { class: 'qp-' + cls }, t);
		const turn = (who, t, badge) => h('div', { class: 'qp-turn' }, h('div', { class: 'qp-who' }, who, badge ? h('span', { class: 'qf-tag nfb' }, badge) : null), h('div', { class: 'qp-text' }, ...masked(t)));
		const body = h('div', { class: 'qp-body' }, say('Loading…', 'wait'));
		const acts = h('div', { class: 'qp-acts' },
			h('button', { class: 'btn sm', type: 'button', onclick: () => { r.act = 0; closePeek(); run({ ...r, acts: ['Open'], act: 0 }); } }, 'Open'),
			c.concierge ? null : h('button', { class: 'btn sm go', type: 'button', disabled: !inp.value.trim(), title: inp.value.trim() ? 'Send what you typed here (5 s to undo)' : 'Type something to send first', onclick: () => { closePeek(); sendTo(c, 'now'); } }, 'Send here'),
			c.concierge ? null : h('button', { class: 'btn sm', type: 'button', disabled: !inp.value.trim(), title: inp.value.trim() ? 'Open this chat with what you typed in its message box' : 'Type something first', onclick: () => { closePeek(); run({ ...r, acts: ['Continue here'], act: 0 }); } }, 'Continue here'),
			c.archived ? null : h('button', { class: 'btn sm', type: 'button', onclick: (e) => { if (pin(c)) { e.currentTarget.textContent = c.pinned ? 'Unpin' : 'Pin'; r.acts = r.acts.map((x) => (/Pin/.test(x) ? (c.pinned ? 'Unpin' : 'Pin') : x)); paint(); } } }, c.pinned ? 'Unpin' : 'Pin'),
			h('button', { class: 'btn sm qp-close', type: 'button', onclick: closePeek }, 'Close'));
		st.peek.btns = [...acts.querySelectorAll('button')]; st.peek.sel = -1; // Tab walks these, Enter presses the one it is on (none yet: Open)
		const head = h('div', { class: 'qp-head' }, folderIdent(identicon(c.id, c.mark), folderColor(c.project)),
			h('div', { class: 'qp-t' }, h('div', { class: 'qp-title' }, c.title), h('div', { class: 'qp-meta' }, [c.project, S.accounts?.length > 1 ? c.account : null, c.last ? ago(c.last) : null].filter(Boolean).join(' · '))),
			h('span', { class: 'qf-tag ' + (c.state === 'waiting' || c.state === 'working' ? c.state : '') }, STATE_WORD[c.state] || (c.state === 'asleep' ? 'asleep' : 'idle')));
		const top = h('div', { class: 'qp-top' }, h('div', { class: 'qp-grab', 'aria-hidden': 'true' }), head);
		const card = h('div', { class: 'qp-card' }, top, body, acts); // the body scrolls; the actions stay in reach below it
		showCard(card, top, held);
		peekData(c).then((p) => {
			if (st.peek?.id !== id) return;
			if (p.error) { body.replaceChildren(say(`Could not load it: ${p.error}`, 'wait')); return; }
			const kids = [];
			if (p.question) kids.push(h('div', { class: 'qp-ask' }, h('b', null, 'Asking you: '), ...masked(p.question)));
			const sum = h('div', { class: 'qp-sum' + (p.summary ? '' : ' wait') }, p.summary ? masked(p.summary) : 'Summarising…'); kids.push(sum); // the kept summary shows at once, Haiku's replaces it
			peekSummary(c).then((m) => { if (m.error && m.error !== 'Nothing said in it yet.') sums.delete(c.id); /* a failure is asked again next time */ if (st.peek?.id !== id) return; if (m.summary) { sum.classList.remove('wait'); sum.replaceChildren(...masked(m.summary)); } else if (!p.summary) { sum.classList.remove('wait'); sum.hidden = true; } });
			if (p.user) kids.push(turn(p.user.src ? 'Message' : 'You', p.user.text, p.user.src ? 'not from Ben' : null));
			if (p.reply) kids.push(turn('Claude', p.reply.text));
			if (!kids.length) kids.push(say('Nothing said in it yet.', 'wait'));
			body.replaceChildren(...kids);
		});
	}
	// the card for a file, link or picture: what it is, where it came from, a picture large; its actions and Close (Tab walks them)
	function openRefPeek(r, held) {
		const x = r.ref; st.peek = { id: r.key, r };
		const { head, body } = refCard(x, { masked, sid: S.current });
		const acts = h('div', { class: 'qp-acts' }, ...r.acts.map((a, j) => h('button', { class: 'btn sm' + (j ? '' : ' go'), type: 'button', onclick: () => { closePeek(); openRef(x, a); } }, a)), h('button', { class: 'btn sm qp-close', type: 'button', onclick: closePeek }, 'Close'));
		st.peek.btns = [...acts.querySelectorAll('button')]; st.peek.sel = -1;
		const top = h('div', { class: 'qp-top' }, h('div', { class: 'qp-grab', 'aria-hidden': 'true' }), head);
		const card = h('div', { class: 'qp-card' }, top, h('div', { class: 'qp-body' }, ...body), acts);
		showCard(card, top, held);
	}
	// either card on screen: over the results, closed by a tap outside it, a swipe down, Esc or Space
	function showCard(card, top, held) {
		st.peekAt = Date.now();
		peekEl.replaceChildren(h('div', { class: 'qp-scrim', onclick: () => { if (peekEl.classList.contains('armed') || Date.now() - st.peekAt < 600 || Date.now() - (st.liftAt || 0) < 400) return; closePeek(); } }), card); // the click that ends the hold lands here: not a close
		peekEl.hidden = false; wrap.classList.add('peeking');
		if (fine && document.activeElement !== inp) inp.focus({ preventScroll: true }); // a right-click took the focus: the box keeps the keys (Esc, Space, Enter) for the card
		swipeDown(card, top);
		if (held) { peekEl.classList.add('armed'); const go2 = () => { st.liftAt = Date.now(); setTimeout(() => peekEl.classList.remove('armed'), 80); }; addEventListener('pointerup', go2, { once: true, capture: true }); addEventListener('pointercancel', go2, { once: true, capture: true }); } // the lift that ends the hold must not press a button under the finger
	}
	// swipe the card down to close it (finger or mouse), the sheet's own gesture in small
	function swipeDown(card, handle) {
		let y0 = null, dy = 0;
		handle.addEventListener('pointerdown', (e) => { if (e.button || e.target.closest('button, a')) return; y0 = e.clientY; dy = 0; handle.setPointerCapture?.(e.pointerId); });
		handle.addEventListener('pointermove', (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); if (dy > 6) { card.style.transition = 'none'; card.style.transform = `translateY(${dy}px)`; } });
		const end = () => { if (y0 == null) return; y0 = null; card.style.transition = ''; card.style.transform = ''; if (dy > 60) closePeek(); };
		handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
	}

	// ----- touch, mouse and trackpad on a row: a tap opens; a swipe right sends here, a swipe left pins; a hold previews (design guide §11)
	function gestures(rw, row, r0, i) {
		const cur = () => st.rows.find((x) => x.key === r0.key) || r0; // a kept element must act on the newest row data (pins, chats), not the one it was drawn from
		const canR = r0.acts.includes('Send here'), canL = r0.acts.some((a) => /Pin/.test(a)), canPeek = isChat(r0) || Boolean(r0.ref);
		let g = null, swallow = 0, holdT = 0, moved = false;
		const finish = (dx, fast) => {
			row.style.transition = ''; row.style.transform = ''; rw.classList.remove('sw-r', 'sw-l');
			if (Math.abs(dx) > rw.clientWidth * 0.3 || (fast && Math.abs(dx) > 40)) {
				const r = cur();
				if (dx > 0 && canR) { sendTo(r.chat, 'now'); return true; }
				if (dx < 0 && canL) { r.act = r.acts.findIndex((a) => /Pin/.test(a)); run(r); return true; }
			}
			return false;
		};
		const unhold = () => { clearTimeout(holdT); holdT = 0; row.classList.remove('holding'); };
		row.addEventListener('pointerdown', (e) => {
			if (e.button || e.target.closest('button')) return;
			g = { x0: e.clientX, y0: e.clientY, t0: e.timeStamp, on: false, dx: 0, id: e.pointerId }; moved = false;
			if (canPeek) { row.classList.add('holding'); holdT = setTimeout(() => { holdT = 0; row.classList.remove('holding'); if (!g || g.on) return; g = null; swallow = Date.now() + 700; navigator.vibrate?.(10); select(i, false); openPeek(cur(), { held: true }); }, HOLD_MS); }
		});
		const settleDrag = () => { st.drag = false; if (st.dirty) { st.dirty = false; requestAnimationFrame(paint); } };
		row.addEventListener('pointermove', (e) => {
			if (!g || e.pointerId !== g.id) return;
			const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
			if (Math.hypot(dx, dy) > 10) moved = true; // a press that travelled is a scroll or a swipe: never also a click (design guide §11)
			if (holdT && Math.hypot(dx, dy) > 8) unhold(); // moving is a swipe or a scroll, never a hold
			if (!g.on) { if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2 && (dx > 0 ? canR : canL)) { g.on = true; st.drag = true; row.setPointerCapture(e.pointerId); row.style.transition = 'none'; } else if (Math.abs(dy) > 10) { g = null; settleDrag(); return; } else return; }
			g.dx = dx; row.style.transform = `translateX(${dx}px)`; rw.classList.toggle('sw-r', dx > 0); rw.classList.toggle('sw-l', dx < 0);
		});
		const up = (e) => { unhold(); const s = g; g = null; settleDrag(); if (!s?.on) return; swallow = Date.now() + 400; finish(s.dx, Math.abs(s.dx) / Math.max(1, e.timeStamp - s.t0) > 0.5); };
		row.addEventListener('pointerup', up);
		row.addEventListener('lostpointercapture', () => { if (g?.on) { row.style.transform = ''; rw.classList.remove('sw-r', 'sw-l'); g = null; } settleDrag(); });
		row.addEventListener('pointercancel', () => { unhold(); if (g?.on) { row.style.transform = ''; rw.classList.remove('sw-r', 'sw-l'); } g = null; settleDrag(); }); // the list scrolled: no hold, no swipe
		row.addEventListener('contextmenu', (e) => { if (!canPeek) return; e.preventDefault(); unhold(); g = null; if (st.peek?.id === (r0.chat?.id || r0.key)) return; /* Android: the hold already opened it */ select(i, false); openPeek(cur()); });
		row.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') unhold(); }); // a mouse that leaves the row is no hold // right-click (and Android's long press) previews too
		// a two-finger sideways stroke on a trackpad: summed until the fingers lift (160 ms quiet)
		let wx = 0, wt = 0;
		row.addEventListener('wheel', (e) => {
			if (e.ctrlKey || e.shiftKey || e.deltaMode !== 0 || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return; // Shift+wheel is a mouse scrolling sideways, not two fingers
			e.preventDefault(); unhold(); wx -= e.deltaX; row.style.transition = 'none'; row.style.transform = `translateX(${Math.max(-120, Math.min(120, wx))}px)`;
			clearTimeout(wt); wt = setTimeout(() => { const d = wx; wx = 0; finish(Math.abs(d) > 90 ? Math.sign(d) * rw.clientWidth : 0, false); }, 160);
		}, { passive: false });
		row.addEventListener('click', (e) => {
			if (Date.now() < swallow || moved) { moved = false; return; } // a drag, a hold or a press that moved is not also a click
			const r = cur();
			if (e.metaKey && r.kind === 'chat' && ctx.popTarget) { closeSheet(); ctx.popTarget({ route: `#/s/${r.chat.id}` }); return; }
			if (i === 0) { inp.focus(); return; }
			r.act = 0; run(r);
		});
	}
	list.addEventListener('scroll', () => { for (const el of list.querySelectorAll('.qf-row.holding, .qf-tile.holding')) el.dispatchEvent(new PointerEvent('pointercancel')); }, { passive: true });

	// ----- keys, from the box (thoughtSheet's keydown asks first)
	function onKey(e) {
		if (e.isComposing) return false;
		if (st.peek) { // the preview has the keys while it is open
			if (e.key === 'Escape' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); closePeek(); return true; }
			if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { // the card's action Tab is on (none: Send here, or Open with nothing typed), and the chat in a window
				e.preventDefault(); const pk = st.peek, r = pk.r, lbl = pk.sel >= 0 ? pk.btns[pk.sel]?.textContent : null; closePeek();
				if (lbl === 'Close') return true;
				const a = lbl && r.acts.includes(lbl) ? lbl : r.acts.includes('Send here') && inp.value.trim() ? 'Send here' : 'Open';
				runInWindow({ ...r, act: Math.max(0, r.acts.indexOf(a)) }); return true;
			}
			if (e.key === 'Tab') { e.preventDefault(); const pk = st.peek, ok = pk.btns.map((b, i) => (b.disabled ? -1 : i)).filter((i) => i >= 0); if (!ok.length) return true; const at = ok.indexOf(pk.sel), n = at < 0 ? (e.shiftKey ? ok.length - 1 : 0) : (at + (e.shiftKey ? ok.length - 1 : 1)) % ok.length; pk.btns.forEach((b) => b.classList.remove('kf')); pk.sel = ok[n]; pk.btns[pk.sel].classList.add('kf'); return true; } // Tab / Shift+Tab: between the card's actions
			if (e.key === 'Enter' && !e.shiftKey && st.peek.sel >= 0) { e.preventDefault(); st.peek.btns[st.peek.sel].click(); return true; }
			if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const r = st.peek.r; closePeek(); run({ ...r, acts: ['Open'], act: 0 }); return true; }
			if (['Shift', 'Meta', 'Control', 'Alt', 'CapsLock'].includes(e.key)) return false; // a modifier alone (⌘ before Enter) keeps it open
			closePeek(); return false; // typing goes on in the box
		}
		const r = st.rows[st.sel], many = st.rows.length > 1;
		if (e.key === 'Enter' && e.shiftKey) return false; // a new line
		if (e.key === 'Enter' && Date.now() - (st.lost || 0) < 500) { e.preventDefault(); return true; } // the list just changed under his pick
		if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return true; } // a held key never sends twice
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && st.sel > 0) { e.preventDefault(); runInWindow(r); return true; }
		if (e.key === 'Enter' && st.sel > 0) { e.preventDefault(); run(r); return true; } // it does what the mode line says (⌥Enter never gets here: the box makes it a new line)
		if (e.key === ' ' && st.sel > 0 && (isChat(r) || r.ref) && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); openPeek(r); return true; } // Quick Look
		const atEnd = inp.selectionStart === inp.value.length && inp.selectionEnd === inp.value.length;
		if (e.key === 'ArrowDown' && !e.shiftKey && many && (st.sel > 0 || atEnd)) { e.preventDefault(); select(gridMove(st.rows, st.sel, e.key, st.cols)); return true; } // a grid of pictures: down a line of it (js/quick-find-refs.js)
		if (e.key === 'ArrowUp' && !e.shiftKey && st.sel > 0) { e.preventDefault(); select(gridMove(st.rows, st.sel, e.key, st.cols)); return true; }
		const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
		// ← → on a result: along a picture grid, or to the next chip (the caret is not in use while a result is highlighted)
		if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && st.sel > 0 && plain && st.view) { e.preventDefault(); if (r.grid) select(gridMove(st.rows, st.sel, e.key, st.cols)); else setChip(nextChip(st.chip, e.key === 'ArrowLeft' ? -1 : 1, chipCounts(st.view))); return true; }
		// Tab / Shift+Tab on the top row: the next chip (on a result Tab walks its actions, below)
		if (e.key === 'Tab' && st.sel === 0 && st.view && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); setChip(nextChip(st.chip, e.shiftKey ? -1 : 1, chipCounts(st.view))); return true; }
		if (e.key === 'Tab' && st.sel > 0 && r.acts.length > 1) { e.preventDefault(); r.act = (r.act + (e.shiftKey ? r.acts.length - 1 : 1)) % r.acts.length; paintMode(); return true; }
		if (e.key === 'Escape' && st.sel > 0) { e.preventDefault(); e.stopPropagation(); select(0); return true; }
		return false;
	}
	list.addEventListener('mousedown', (e) => { if (e.button === 0 && e.offsetX < list.clientWidth) e.preventDefault(); }); /* not on the scrollbar: clicking a row or Show more keeps the caret in the box */
	mode.addEventListener('mousedown', (e) => { if (e.button === 0) e.preventDefault(); });
	peekEl.addEventListener('mouseup', () => { if (fine && st.peek && getSelection()?.isCollapsed !== false && document.activeElement !== inp) inp.focus({ preventScroll: true }); }); // Esc closes the card, not the sheet
	peekEl.addEventListener('mousedown', (e) => { if (e.button === 0 && !e.target.closest('.qp-body')) e.preventDefault(); }); // the card's buttons keep the caret in the box (Esc closes the card, not the sheet); its text stays selectable
	inp.addEventListener('input', query);
	query();
	return { onKey, refresh: query };
}
