/* Files, links and media for the Quick thought search (Ben, 2026-12-15: "relevant files and links and media"; his picks: files he opened,
   files Claude touched, links/paths/pictures written in any chat, and pins; "make sure it isn't noisy and excludes missing files").
   GET /api/find/refs?q=&account=&limit= (routes/search.mjs) → makeFindRefs(deps)(q, {account, limit}):
     { items: [{kind: file|link|media, key, path?, href?, show, name, at, how: [...], chat, media?, score, dir?, upload?}], counts, pending }
   Sources are merged into ONE item per path (files, media) or per href (links): recentFiles (opened), the word index's files (edited / read),
   the word index's refs (linked: lib/search.mjs refs()) and every chat's pins. `how` lists why it is here, strongest first.
   Not noisy: remote paths, paths the viewer hides or may not open, folders (unless opened or pinned), items hidden from the chat's files pane,
   links shown redacted, and every local file is checked to EXIST (async stat, best first, until each kind has `limit`; cached 30 s; slow = missing). */
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import * as FV from './files.mjs';
import { isRemote } from './refs.mjs';
import { redactText } from './secret-scan.mjs';
import { nasStat, nasRealpath, onNas, MAX_PROBES } from './nas.mjs';

export const HOW_ORDER = ['pinned', 'opened', 'edited', 'wrote', 'linked', 'read'];
const BOOST = { pinned: 1.4, opened: 1.3, edited: 1.15, wrote: 1.15 };
const MEDIA_EXT = { image: 'png jpg jpeg gif webp heic svg avif bmp', video: 'mp4 mov webm m4v', audio: 'mp3 m4a wav ogg flac opus' };
const MEDIA_OF = new Map(Object.entries(MEDIA_EXT).flatMap(([k, v]) => v.split(' ').map((e) => [e, k])));
export const mediaOf = (name) => MEDIA_OF.get(path.extname(String(name).split(/[?#]/)[0]).slice(1).toLowerCase()) || null;
const UPLOAD = /^\/(?:uploads|cache)\//;
const STAT_BUDGET = 150, RETRY_MS = 15, POOL = Math.max(1, MAX_PROBES - 1), TTL = 30_000, DAY = 86400_000, CACHE_MAX = 5000, DEADLINE = 1200;
const PRIVATE_HOST = /^(?:[^.:[\]]+|.*\.(?:local|localhost|lan|internal|home\.arpa)|\[?::1\]?|127\.[\d.]+|10\.[\d.]+|192\.168\.[\d.]+|172\.(?:1[6-9]|2\d|3[01])\.[\d.]+|169\.254\.[\d.]+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.[\d.]+)$/i; // a bare name (myserver), *.lan, tailnet 100.64/10 too // links to this machine or the home network: of no use out of context
const isPrivate = (href) => { try { return PRIVATE_HOST.test(new URL(href).hostname); } catch { return true; } };

// every word in the name / link text / path: 3 for a name start, 2 name or link text, 1 path; null when a word is nowhere
export function wordScore(words, name, label, full) {
	const nm = name.toLowerCase(), tx = (label || '').toLowerCase(), lp = full.toLowerCase(); let s = 0;
	for (const w of words) { if (nm.includes(w)) s += nm.startsWith(w) ? 3 : 2; else if (tx.includes(w)) s += 2; else if (lp.includes(w)) s += 1; else return null; }
	return s;
}
// does a word start in the name or link text (not only somewhere in the path)? what a read-only or linked-only item needs to be listed
const nameHit = (words, name, label) => { const nm = name.toLowerCase(), tx = (label || '').toLowerCase(); return words.some((w) => nm.includes(w) || tx.includes(w)); };
const baseOf = (p) => String(p).split(/[?#]/)[0].replace(/[/\\]+$/, '').split(/[/\\]/).pop() || String(p);

export function makeFindRefs({ chat, search, searchRow, recentFiles, shown, HOME, DATA, FILE_ROOTS = null, HIDDEN = null, FILE_RULES = null, DEFAULT_ACCOUNT = null, fs = fsp, nas = { stat: nasStat, realpath: nasRealpath, on: onNas }, now = Date.now, timeoutMs = 1500, budget = STAT_BUDGET, deadlineMs = DEADLINE }) {
	const cache = new Map(); // path -> {at, v: {ok, dir}} (or {p} while asking); never "unknown"
	const hiddenReal = (p) => Boolean(HIDDEN && HIDDEN(p, FILE_RULES));
	const within = (p) => new Promise((res) => { const h = setTimeout(() => res(null), timeoutMs); Promise.resolve(p).then((v) => { clearTimeout(h); res(v); }, () => { clearTimeout(h); res(null); }); });
	// one step: {st} | {gone: true} (does not exist, or too slow) | {busy: true} (lib/nas.mjs refused it: unknown)
	async function step(abs, kind, onNasPath) {
		if (!onNasPath) { try { return { v: await within(fs[kind](abs)) ?? undefined, gone: false }; } catch { return { gone: true }; } }
		const r = await nas[kind](abs, { timeoutMs });
		if (r.ok) return { v: r.value };
		if (r.busy) return { busy: true };
		return { gone: true }; // an error or a stall past the timeout
	}
	// does it exist and may the viewer open it? {ok, dir} | {unknown: true}; a stalled or failing share counts as missing, a refused probe as unknown
	function check(abs, upload) {
		const hit = cache.get(abs); if (hit && (hit.p || now() - hit.at < TTL)) return hit.p || Promise.resolve(hit.v);
		const p = (async () => {
			const onN = !upload && Boolean(nas.on?.(abs));
			const st = await step(abs, 'stat', onN); if (st.busy) return { unknown: true }; if (st.gone || !st.v) return { ok: false };
			const dir = st.v.isDirectory();
			if (!upload) {
				const rp = await step(abs, 'realpath', onN); if (rp.busy) return { unknown: true }; if (rp.gone || !rp.v) return { ok: false };
				if ((FILE_ROOTS && !FV.rootOf(rp.v, FILE_ROOTS)) || hiddenReal(rp.v)) return { ok: false };
			}
			return { ok: true, dir };
		})().catch(() => ({ ok: false })).then((v) => {
			if (v.unknown) cache.delete(abs); else { cache.delete(abs); cache.set(abs, { at: now(), v }); }
			while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
			return v;
		});
		cache.set(abs, { p });
		return p;
	}

	return async function findRefs(q, { account = null, limit = 20 } = {}) {
		const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8), lim = Math.max(1, Math.min(Number(limit) || 20, 50));
		const empty = { items: [], counts: { file: 0, link: 0, media: 0 }, more: { file: false, link: false, media: false }, pending: 0 };
		if (!words.length) return empty;
		const rows = await chat.searchRows(false), byId = new Map(rows.map((r) => [r.id, r]));
		const wrows = rows.map(searchRow), qs = words.join(' ');
		const [rec, touched, refd] = await Promise.all([
			recentFiles.list({ q: qs, limit: 200 }).catch(() => ({ items: [] })),
			search.files(wrows, qs, 300).catch((e) => ({ error: String(e) })),
			search.refs(wrows, qs, 400).catch((e) => ({ error: String(e) })),
		]);
		const err = touched.error || refd.error;
		const cand = new Map(); // key -> item under construction
		const take = (key, base, how, at, id, extra = {}) => {
			let c = cand.get(key);
			if (!c) cand.set(key, c = { ...base, key, how: new Set(), at: 0, chats: new Map(), fuzzy: true });
			c.how.add(how); if (at > c.at) c.at = at;
			if (id) c.chats.set(id, Math.max(at, c.chats.get(id) ?? -1));
			if (extra.label && !c.label) c.label = extra.label;
			if (!extra.fuzzy) c.fuzzy = false;
		};
		const hiddenIn = (id, kind, ref) => Boolean(id && (chat.store?.session?.(id)?.hides || []).some((h) => h.kind === kind && h.ref === ref));
		// a path as written -> {abs, disk, upload} or null (remote, relative without a folder, hidden, outside what the viewer opens)
		const place = (raw, cwd) => {
			let s = String(raw || ''); if (!s || s.includes('\0')) return null;
			if (UPLOAD.test(s)) {
				let u = s.split(/[?#]/)[0]; try { u = decodeURIComponent(u); } catch {}
				const seg = u.split('/').filter(Boolean);
				if (seg.length < 2 || seg.length > 3 || !seg.every((x) => /^[\w.-]+$/.test(x) && !x.includes('..'))) return null;
				return { abs: u, disk: path.join(DATA, ...seg), upload: true };
			}
			if (isRemote(s) || isRemote(FV.splitLine(s).p)) return null;
			const sp = FV.splitLine(s); s = sp.line ? sp.p : s;
			const abs = FV.expand(s, { home: HOME, cwd: cwd || null }); if (!abs || (shown && !shown(abs))) return null;
			return { abs, disk: abs, upload: false };
		};
		const addFile = (raw, cwd, how, at, id, label = '', fuzzy = false) => {
			const pl = place(raw, cwd); if (!pl) return;
			take('f:' + pl.abs, { kind: 'file', path: pl.abs, disk: pl.disk, upload: pl.upload, name: baseOf(pl.abs), full: pl.abs, label: '' }, how, at, id, { fuzzy, ...(label ? { label } : {}) });
		};
		const addLink = (href, text, how, at, id) => {
			if (!/^https?:\/\//i.test(href)) return;
			let name = text; if (!name) { try { const u = new URL(href); name = u.host + (u.pathname === '/' ? '' : u.pathname); } catch { name = href; } }
			take('l:' + href, { kind: 'link', href, name, full: href, label: text || '' }, how, at, id, { label: text || '' });
		};

		for (const f of rec.items || []) { const c = f.session ? byId.get(f.session) : null; addFile(f.path, c?.cwd, 'opened', f.at || 0, c ? c.id : null, '', Boolean(f.fuzzy)); }
		for (const f of touched.files || []) { const c = byId.get(f.id); addFile(f.path, c?.cwd, f.edit ? 'edited' : 'read', f.at || 0, c ? c.id : null, '', Boolean(f.fuzzy)); }
		for (const x of refd.refs || []) {
			const c = byId.get(x.id); if (!c) continue;
			if (hiddenIn(x.id, x.k === 'l' ? 'link' : x.k === 'p' ? 'media' : 'file', x.r)) continue;
			if (x.k === 'l') addLink(x.r, x.t, 'linked', x.at, x.id); else addFile(x.r, c.cwd, 'linked', x.at, x.id, x.k === 'p' && x.t !== baseOf(x.r) ? x.t : '');
		}
		// pins: every chat's meta (in memory), files, links and pictures; a message pin is not a thing to open
		for (const r of rows) {
			const pins = chat.store?.session?.(r.id)?.pins; if (!Array.isArray(pins)) continue;
			for (const p of pins) {
				if (p.kind === 'link') { const nm = p.label || ''; if (/^https?:\/\//i.test(p.ref) && wordScore(words, nm || p.ref, nm, p.ref) != null) addLink(p.ref, p.label || '', 'pinned', p.at || 0, r.id); }
				else if (p.kind === 'file' || p.kind === 'media') {
					const nm = baseOf(p.ref); if (wordScore(words, nm, p.label, p.ref) == null) continue;
					addFile(p.ref, r.cwd, 'pinned', p.at || 0, r.id, p.label || '');
				}
			}
		}

		const t = now(), out = [];
		for (const c of cand.values()) {
			const h = HOW_ORDER.filter((x) => c.how.has(x));
			let s = wordScore(words, c.name, c.label, c.full);
			if (s == null) { if (c.fuzzy) s = words.length * 0.5; else continue; }
			const pinned = h.includes('pinned');
			// read-only or linked-only: a word must be in the name or link text, not only somewhere in a path (typing "test" must not list every /tmp/test-... file)
			if (!h.some((x) => x !== 'read' && x !== 'linked') && !nameHit(words, c.name, c.label)) continue;
			if (c.kind === 'link' && !pinned && isPrivate(c.href)) continue;
			// the chat it came from: the newest of the asked profile's chats; an item only other profiles' chats mention is not this profile's
			let chatId = null, chatAt = -1;
			for (const [id, at] of c.chats) { const r = byId.get(id); if (!r || (account && (r.account || DEFAULT_ACCOUNT) !== account)) continue; if (at > chatAt) { chatId = id; chatAt = at; } }
			if (account && c.chats.size && !chatId) continue;
			if (!chatId) for (const [id, at] of c.chats) if (byId.has(id) && at > chatAt) { chatId = id; chatAt = at; }
			const boost = Math.max(1, ...h.map((x) => BOOST[x] || 1));
			const score = Math.round(s * boost * (1 + 0.25 * Math.pow(0.5, Math.max(0, t - c.at) / (14 * DAY))) * 1000) / 1000;
			const kind = c.kind === 'link' ? 'link' : mediaOf(c.name) ? 'media' : 'file'; // an upload that is not a picture, video or sound is a file (upload: true)
			out.push({ ...c, kind, how: h, score, chat: chatId ? byId.get(chatId) : null });
		}
		out.sort((a, b) => b.score - a.score || b.at - a.at);

		// existence, best first, until each kind has `lim` (at most `budget` checks, all within one overall deadline). lib/nas.mjs lets only
		// MAX_PROBES - 1 ordinary probes run at once and refuses the rest, so POOL checks go at a time and a refused one is asked again after
		// a beat (a NAS stat takes milliseconds: hundreds fit in the deadline). Checks still running at the deadline carry on and fill the
		// cache, so an ask a moment later is complete.
		const have = { file: 0, link: 0, media: 0 }, total = { file: 0, link: 0, media: 0 };
		for (const c of out) total[c.kind]++;
		const verdict = new Map(); let spent = 0, partial = false, late = false;
		for (const c of out) if (c.kind === 'link') { verdict.set(c, { ok: true }); have.link++; }
		const queue = out.filter((c) => c.kind !== 'link'); let qi = 0;
		let dl; const deadline = new Promise((res) => { dl = setTimeout(() => { late = true; res('late'); }, deadlineMs); dl.unref?.(); });
		const nextOne = () => { while (qi < queue.length) { const c = queue[qi++]; if (have[c.kind] < lim) return c; } return null; };
		async function worker() {
			for (let c = nextOne(); c && !late && spent < budget; c = nextOne()) {
				spent++;
				let v;
				for (;;) {
					v = await Promise.race([check(c.disk, c.upload), deadline]);
					if (v === 'late') { partial = true; return; }
					if (!v.unknown) break;
					await Promise.race([new Promise((r) => setTimeout(r, RETRY_MS)), deadline]); // refused by lib/nas.mjs: busy, not missing
					if (late) { partial = true; return; }
				}
				if (v.ok && v.dir && !c.how.includes('opened') && !c.how.includes('pinned')) v = { ok: false, folder: true }; // a folder only when he opened or pinned it
				verdict.set(c, v);
				if (v.ok) have[c.kind]++;
			}
		}
		try { await Promise.all(Array.from({ length: POOL }, worker)); }
		finally { clearTimeout(dl); }
		if (!partial && spent >= budget && queue.slice(qi).some((c) => have[c.kind] < lim)) partial = true; // the budget ran out with kinds still short
		const per = { file: 0, link: 0, media: 0 }, items = [];
		for (const c of out) {
			const v = verdict.get(c); if (!v?.ok || per[c.kind] >= lim) continue; per[c.kind]++;
			const it = { kind: c.kind, key: c.key, show: '', name: '', at: c.at, how: c.how, chat: c.chat ? { id: c.chat.id, title: c.chat.title || null, project: c.chat.project || null, mark: c.chat.mark || null, account: c.chat.account || null } : null, score: c.score };
			if (c.kind === 'link') { it.href = c.href; it.show = redactText(c.href); it.name = redactText(c.name); }
			else {
				it.path = c.path; it.name = c.name; it.show = !c.upload && HOME && (c.path === HOME || c.path.startsWith(HOME + '/')) ? '~' + c.path.slice(HOME.length) : c.path;
				if (c.kind === 'media') it.media = mediaOf(c.name);
				if (c.upload) it.upload = true;
				if (v.dir) it.dir = true;
			}
			items.push(it);
		}
		// counts: only what was verified to exist (links need no check); `more[kind]`: there are further candidates (beyond the limit or not checked yet), shown as "20+"
		const verified = { file: 0, link: total.link, media: 0 };
		for (const [c, v] of verdict) if (c.kind !== 'link' && v.ok) verified[c.kind]++;
		const counts = {}, more = {};
		for (const k of ['file', 'link', 'media']) { counts[k] = verified[k]; more[k] = verified[k] > 0 && (verified[k] > lim || total[k] > [...verdict.keys()].filter((c) => c.kind === k).length); }
		return { items, counts, more, pending: Math.max(touched.pending || 0, refd.pending || 0), ...(partial ? { partial: true } : {}), ...(err ? { error: err } : {}) };
	};
}
