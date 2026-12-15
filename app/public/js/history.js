// The history cache and prefetch of the open chat (Ben, 2026-11-17 on): each chat's latest stretch kept on this device (memory and
// IndexedDB `build-history`), drawn at once on a reopen (openCached), written as events arrive (hcNote, hcSoon, hcSave), and fetched ahead
// for the chats he is likely to open next (prefetch, pfObserver, pfTop). Moved verbatim out of app.js (Stage 5 of the architecture
// roadmap, wave 3) like transcript.js: `R` is reached as `app.R`; spRestore comes by value from initScrollMemory, which runs first, and
// connect, which initSession returns after this, comes in as a wrapper.
import { lsGet, lsSet } from '/js/core.js';
export function initHistory(ctx) {
const { app, S, $log, POPOUT, STANDALONE, slimEv, render, revealLog, scrollDown, spRestore, connect } = ctx;
/* ---------- lazy history and a cache of opened chats (Ben, 2026-11-17: "lazy loading so that we don't have to wait when we're
   selecting at all", "can we cache these on the app?"). The server sends the latest stretch (`tail=1`; `older` = where the rest starts) and
   GET …/older gives the stretch before, drawn off screen and put on top as the reader nears it. Each chat's latest stretch (its events,
   at most ~450, cut at a turn start) is kept on this device: in memory and in IndexedDB (`build-history`, 40 chats). Opening a chat
   draws that copy at once and asks the server only for what came after it; if the server rebuilt its log since (a restart, a rewind),
   the fresh copy is built off screen and replaces the cached one when it is complete. ---------- */
const HC = { mem: new Map(), db: null, timer: 0, MAX_MEM: 4, MAX_DB: 56 }; // IndexedDB: 40 opened + room for fetched-ahead copies; in memory only the last few (Ben, 2026-11-19: Safari memory)
function hcDb() {
	if (HC.db) return HC.db;
	HC.db = new Promise((res, rej) => { if (!window.indexedDB) return rej(new Error('no indexedDB')); const r = indexedDB.open('build-history', 1); r.onupgradeneeded = () => r.result.createObjectStore('chats', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
	HC.db.catch(() => { HC.db = null; });
	return HC.db;
}
async function hcGet(id) { const db = await hcDb(); return new Promise((res) => { const q = db.transaction('chats').objectStore('chats').get(id); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); }
async function hcPut(rec) {
	const db = await hcDb(); const st = db.transaction('chats', 'readwrite').objectStore('chats'); st.put(rec);
	let idx = {}; try { idx = JSON.parse(localStorage.getItem('hc-index') || '{}') || {}; } catch {}
	idx[rec.id] = rec.at; const ids = Object.keys(idx).sort((a, b) => idx[b] - idx[a]);
	for (const old of ids.slice(HC.MAX_DB)) { if (old === rec.id) continue; delete idx[old]; st.delete(old); } // never the one just written: a fetched-ahead copy is dated a day back
	lsSet('hc-index', JSON.stringify(idx));
}
function hcNote(ev) {
	if (!S.cacheEv) return; S.cacheEv.push(slimEv(ev)); // tool events without their bulk (slimEv)
	if (S.cacheEv.length > 450) {
		let i = S.cacheEv.length - 300; while (i > 0 && !(S.cacheEv[i].t === 'user' && !S.cacheEv[i].midTurn)) i--;
		let mid = false; if (i <= 0 && S.cacheEv.length > 900) { i = S.cacheEv.length - 450; mid = true; } // one huge turn: cut inside it rather than keep growing
		if (i > 0) { S.cacheOlder = S.cacheEv[i].seq; S.cacheEv = S.cacheEv.slice(i); S.cacheMid = mid; }
	}
	if (!app.R.catching) hcSoon();
}
function hcSoon() { clearTimeout(HC.timer); HC.timer = setTimeout(() => hcSave(), 2000); }
function hcSave() {
	clearTimeout(HC.timer);
	const id = S.current; if (!id || !S.epoch || !S.cacheEv?.length || app.R?.catching) return;
	const rec = { id, epoch: S.epoch, seq: S.seq, older: S.cacheOlder || 0, mid: !!S.cacheMid, events: S.cacheEv.slice(), at: Date.now() };
	HC.mem.delete(id); HC.mem.set(id, rec); while (HC.mem.size > HC.MAX_MEM) HC.mem.delete(HC.mem.keys().next().value);
	hcPut(rec).catch(() => {});
}
/* Prefetch (Ben, 2026-11-17: "preemptive load and caching", "should work on mobile for convos in view in sidebar"): chats he is likely
   to open next get their latest stretch into the cache ahead of time, so a first open is as quick as a reopen. Who: the top PF.TOP rows
   of the list as drawn (1.5 s after a paint), every row at least half in view once the sidebar has rested 1.2 s, and (desktop) a row
   the pointer rests on. Only chats this device has NO copy of: a copy, however old, is continued by the stream from its seq, so nothing
   is fetched twice. Not chats that are working (their stretch changes by the second), not in a pop-out or viewer tab. How: the chat's
   epoch from GET /api/sessions/:id, then GET …/older?before=<max> (the server's turn-aligned latest stretch, gzipped). One at a time,
   only while the page is visible, never with Save-Data; opening a chat cancels its own fetch in flight (it would compete with the open). */
const PF = { TOP: 8, busy: false, queue: [], retry: new Map(), flying: '', ac: null, timer: 0 };
function pfHave(id) { if (HC.mem.has(id)) return true; try { return id in (JSON.parse(localStorage.getItem('hc-index') || '{}') || {}); } catch { return false; } }
function prefetch(id, front) {
	if (!id || id === S.current || id === PF.flying || POPOUT || STANDALONE || lsGet('prefetch') === '0') return; // localStorage prefetch=0 switches it off (tests that count row redraws)
	const at = PF.queue.indexOf(id); if (at >= 0) { if (front) { PF.queue.splice(at, 1); PF.queue.unshift(id); } return; }
	if (pfHave(id) || Date.now() < (PF.retry.get(id) || 0)) return;
	if (S.sessions.find((x) => x.id === id)?.state === 'running') return;
	if (front) PF.queue.unshift(id); else PF.queue.push(id);
	pfRun();
}
function pfCancel(id) { if (PF.flying === id) PF.ac?.abort(); const at = PF.queue.indexOf(id); if (at >= 0) PF.queue.splice(at, 1); }
async function pfRun() {
	if (PF.busy) return; PF.busy = true;
	try {
		while (PF.queue.length) {
			if (document.visibilityState !== 'visible' || navigator.connection?.saveData) { PF.queue = []; break; }
			const id = PF.queue.shift(); if (id === S.current || pfHave(id)) continue;
			PF.flying = id; PF.ac = new AbortController();
			try {
				const get = async (u) => { const r = await fetch(u, { signal: PF.ac.signal }); if (!r.ok) throw Object.assign(new Error('http ' + r.status), { status: r.status }); return r.json(); };
				const st = (await get(`/api/sessions/${id}`)).status, d = await get(`/api/sessions/${id}/older?before=9007199254740991&epoch=${st.epoch}`);
				const evs = (d.events || []).filter((e) => e.seq);
				// nothing to keep, his own copy arrived meanwhile, or one enormous turn (hcNote() would not keep that much either)
				if (!evs.length || evs.length > 900 || id === S.current || pfHave(id)) { PF.retry.set(id, Date.now() + 10 * 60_000); continue; }
				// `at` a day back: in the 40-chat store a copy he made by opening a chat always outlives a fetched-ahead one
				const rec = { id, epoch: st.epoch, seq: evs[evs.length - 1].seq, older: d.older || 0, mid: false, events: evs.map(slimEv), at: Date.now() - 86_400_000 };
				HC.mem.set(id, rec); while (HC.mem.size > HC.MAX_MEM) HC.mem.delete(HC.mem.keys().next().value);
				hcPut(rec).catch(() => {});
			} catch (e) { PF.retry.set(id, Date.now() + (e.status ? 10 * 60_000 : 30_000)); } // refused or gone: later; a network blip or a cancel: soon
			finally { PF.flying = ''; PF.ac = null; }
			await new Promise((r) => setTimeout(r, 150));
		}
	} finally { PF.busy = false; }
}
// rows in view in the sidebar: whatever is on screen once the list has rested 1.2 s is fetched, nearest the top first; rows that only
// scrolled past are not (the observer is rooted on the screen, so a closed phone drawer counts as out of view)
const PF_SEEN = new Set(); let pfSeenT = 0;
const pfObserver = 'IntersectionObserver' in window ? new IntersectionObserver((es) => {
	for (const e of es) { const id = e.target.dataset.id; if (!id) continue; if (e.isIntersecting) PF_SEEN.add(id); else PF_SEEN.delete(id); }
	clearTimeout(pfSeenT); pfSeenT = setTimeout(() => { const order = (S.visible || []).map((r) => r.id).filter((id) => PF_SEEN.has(id)); for (const id of order.reverse()) prefetch(id, true); PF.queue.length = Math.min(PF.queue.length, 16); }, 1200); // in view goes first; a long backlog is dropped
}, { threshold: 0.5 }) : null;
function pfTop() { clearTimeout(PF.timer); PF.timer = setTimeout(() => { for (const r of (S.visible || []).slice(0, PF.TOP)) prefetch(r.id); }, 1500); }
function openCached(id) {
	let done = false;
	const go = (c) => {
		if (done) return; done = true;
		if (S.current !== id || S.es) return;
		if (c && c.epoch && c.events?.length) {
			S.epoch = c.epoch; S.seq = c.seq; S.older = c.older || 0; S.cacheOlder = S.older; S.cacheEv = c.events.map(slimEv); S.cacheMid = !!c.mid; // a copy saved before slimming existed is slimmed here
			app.R.catching = true; app.R.userIdx = S.older ? 1 : 0;
			for (const ev of S.cacheEv) { try { render(ev); } catch (e) { console.warn('cached event', e); } }
			S.shown = true; $log.classList.toggle('has-older', !!S.older); if (!spRestore(false)) { scrollDown(true); revealLog(); }
			// a copy cut inside a turn has steps without their results at the join: show it for speed, but ask the server to start over
			// (no epoch), so its turn-aligned stretch is built off screen and replaces this one
			if (c.mid) { S.epoch = ''; S.seq = 0; S.older = 0; $log.classList.remove('has-older'); }
		}
		connect();
	};
	const m = HC.mem.get(id); if (m) return go(m);
	hcGet(id).then(go, () => go(null)); setTimeout(() => go(null), 400); // a slow or broken IndexedDB never holds the chat up
}
return { HC, hcGet, hcPut, hcNote, hcSoon, hcSave, PF, pfHave, prefetch, pfCancel, pfObserver, pfTop, openCached };
}
