// The weekly recap band on the Projects list (#/projects; lane C, 2026-12-03). Server: lib/recap.mjs, routes/recap.mjs.
// A small band above the project cards: the week, the headline and what waits on Ben; tap to open the full recap (per profile what
// chats did and what was learned, then the waiting items as links), an "Older recaps" fold for earlier weeks. A push opens
// /?recap=<week>#/projects: that week is shown expanded (and the query is dropped from the address).
// Nothing happens at load: memory.js calls load() when the Projects view opens, band() when it paints the list.
import { h, api } from '/js/core.js';
export function initRecap(ctx) {
const { md, acctTag, repaint } = ctx;
const R = { list: null, recs: new Map(), sel: null, open: false, seen: false, err: null };
const day = (w) => new Date(w + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;

function wanted() { // the week a push asked for, once
	if (R.seen) return null; R.seen = true;
	let w = null; try { w = new URLSearchParams(location.search).get('recap'); if (w) { const u = new URL(location.href); u.searchParams.delete('recap'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); } } catch {}
	return w && /^\d{4}-\d{2}-\d{2}$/.test(w) ? w : null;
}
async function fetchWeek(w) {
	if (R.recs.has(w)) return R.recs.get(w);
	const r = await api('GET', `/api/recaps/${encodeURIComponent(w)}`); R.recs.set(w, r); return r;
}
async function load() {
	const ask = wanted();
	try {
		R.list = (await api('GET', '/api/recaps')).list; R.err = null;
		const want = ask && R.list.some((x) => x.week === ask) ? ask : null;
		if (want) { R.sel = want; R.open = true; }
		else if (!R.sel || !R.list.some((x) => x.week === R.sel)) R.sel = R.list[0]?.week || null;
		R.recs.delete(R.list[0]?.week); // the newest may have been replaced by a second post
		if (R.sel) await fetchWeek(R.sel);
	} catch (e) { R.err = e.message; }
	repaint();
}
const waitingLine = (w) => {
	if (w.error) return 'Waiting list unavailable when this was sent';
	const cards = w.need.length + w.review.length, p = [];
	if (cards) p.push(n(cards, 'card', 'cards')); if (w.questions.length) p.push(n(w.questions.length, 'question', 'questions')); if (w.jobs.length) p.push(n(w.jobs.length, 'failing job', 'failing jobs'));
	return p.length ? `Waiting on you: ${p.join(', ')}` : 'Nothing waiting on you';
};
const counts = (c) => [['sessions', 'chats'], ['projects', 'projects'], ['notesChanged', 'notes changed'], ['corrections', 'corrections'], ['skills', 'skills'], ['auditReverts', 'audit reverts']]
	.filter(([k]) => c[k]).map(([k, l]) => `${c[k]} ${l}`).join(' · ');

function waitingBlock(w) {
	const li = (href, text, tag) => h('li', null, h('a', { href }, text), tag ? h('span', { class: 'jb-st' }, ' ' + tag) : null);
	const items = [...w.need.map((c) => li('#/board', c.title, 'needs you')), ...w.review.map((c) => li('#/board', c.title, 'review')),
		...w.questions.map((q) => li(`#/s/${q.sid}`, q.title, 'asking')), ...w.jobs.map((j) => li('#/jobs', j.name, 'failing'))];
	return h('div', { class: 'mm-rc-wait' }, h('h4', null, 'Waiting on you'), items.length ? h('ul', null, items) : h('div', { class: 'bd-m' }, w.error ? 'The waiting list could not be read when this was sent.' : 'Nothing was waiting when this was sent.'));
}
function body(r) {
	return h('div', { class: 'mm-rc-body' },
		...r.profiles.flatMap((p) => [
			h('div', { class: 'mm-rc-prof' }, acctTag ? acctTag(p.name) : h('b', null, p.name)),
			p.chats ? h('div', null, h('h4', null, 'What chats did'), h('div', { class: 'prose' }, md(p.chats))) : null,
			p.learned || counts(p.counts) ? h('div', null, h('h4', null, 'Learned'), counts(p.counts) ? h('div', { class: 'bd-m' }, counts(p.counts)) : null, p.learned ? h('div', { class: 'prose' }, md(p.learned)) : null) : null]),
		waitingBlock(r.waiting));
}
function band() {
	if (!R.list?.length || !R.sel) return null;
	const r = R.recs.get(R.sel); if (!r) return null;
	const older = R.list.filter((x) => x.week !== R.sel);
	const head = h('button', { class: 'mm-rc-h', type: 'button', 'aria-expanded': String(R.open), onclick: () => { R.open = !R.open; repaint(); } },
		h('div', { class: 'jb-h' }, h('b', { class: 'jb-n' }, 'Weekly recap'), h('span', { class: 'jb-st' }, `week of ${day(r.week)}`)),
		h('div', { class: 'mm-rc-line' }, r.headline), h('div', { class: 'bd-m' }, waitingLine(r.waiting)));
	return h('div', { class: 'jb-group mm-recap', id: 'mm-recap', 'data-week': r.week }, h('div', { class: 'jb-card mm-rc' + (R.open ? ' open' : '') }, head, R.open ? body(r) : null),
		older.length ? h('details', { class: 'mm-rc-older' }, h('summary', { class: 'bd-sep' }, `Older recaps · ${older.length}`),
			older.map((x) => h('button', { class: 'mm-gap mm-rc-old', type: 'button', 'data-week': x.week, onclick: async () => { try { await fetchWeek(x.week); R.sel = x.week; R.open = true; } catch {} repaint(); } }, h('b', null, `week of ${day(x.week)}`), h('span', { class: 'jb-st' }, x.headline)))) : null);
}
return { load, band };
}
