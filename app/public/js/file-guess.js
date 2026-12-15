/* File names Claude writes without their folder (Ben, 2026-12-15, task board: "file names in backticks like
   `2026-12-15-lane-duration-audit.md` and `preview/slide6-ups-integration.png` are not clickable ... because they are bare or relative
   names after a 'Files are in <dir>' line"). viewer.js's linkFiles() asks guess() about every code span of a reply (not a Markdown file
   in the viewer: that has its own folder) in the order they are written:
   - A local absolute path with no extension, or ending in "/", is a folder: it becomes the reply's `near` folder for what follows.
   - A relative path (`preview/x.png`, linked before only against the chat's folder) or a bare name with an extension (`audit.md`,
     never linked before) after such a folder is linked at once to near + name, so pictures still preview, and then checked.
   - A relative path with no folder before it stays linked against the chat's folder, unchecked, as before (no extra request).
   - A bare name with no folder before it is linked only once the check finds it in the chat's folder.
   The check is POST /api/files/check (the viewer's own rules; a realpath and a stat each), one request for every reply drawn in the
   same ~60 ms (a chat opening with history asks once), never while a reply streams (that only uses answers already known). The first
   candidate that exists wins (near + name, then the name in the chat's folder); none: the span is no longer a link, and a preview
   drawn for the guess is removed (when the chat's-folder candidate wins, its picture gets no preview: inlineFiles() is not run again).
   Answers are kept per chat and path (found: for the page's life; not found: 60 s); a path already being asked is not asked again; a
   failed check (a share view, offline) leaves that chat's spans as drawn and asks nothing for 60 s. A "~/" folder joins as "~/…".
   Nothing runs at load: initFileGuess() is called by initViewer(). */
const BARE = /^[\w@+-][\w@+.-]*\.([A-Za-z][A-Za-z0-9]{0,7}|3mf)(?::\d+(?:-\d+)?)?$/; // name.ext, maybe :line; no slash
// a bare name counts only with a file extension people name (else `opts.live`, `chat.view` or `example.com` would each cost a check)
const EXT = new Set(('md markdown txt log csv tsv json jsonl yaml yml toml ini conf cfg env xml html htm css scss pdf png jpg jpeg gif webp avif bmp svg '
	+ 'mp3 wav m4a ogg flac mp4 mov webm m4v doc docx xls xlsx ppt pptx odt ods odp rtf stl step stp obj glb gltf 3mf iges igs dbc kcd sym arxml '
	+ 'js mjs cjs ts tsx jsx py sh bash zsh rs go c h cc cpp hpp java kt swift rb php lua sql ipynb zip tar gz tgz patch diff service timer').split(' '));
const LOCAL_ABS = /^(?:~|\/(?:home|mnt|tmp))\//;
const isRel = (p) => !/^[/~]/.test(p) && !/^(?:[A-Za-z0-9._@-]{2,}:|[A-Za-z]:[\\/])/.test(p);
export function initFileGuess({ api, sid, joinPath }) {
	// a folder this path names, or null: local, absolute, and its last part has no extension (or it ends in "/")
	function folder(p) {
		if (!p || !LOCAL_ABS.test(p) || /:\d+(?:-\d+)?$/.test(p)) return null;
		if (p.endsWith('/')) return p.replace(/\/+$/, '') || null;
		return /\.[A-Za-z0-9]{1,8}$/.test(p.split('/').pop()) ? null : p;
	}
	const join = (d, rel) => (d === '~' || d.startsWith('~/') ? '~' + joinPath(d.slice(1) || '/', rel) : joinPath(d, rel)); // joinPath knows only "/" roots
	// what a code span's text `s` (localRef's answer `p`) should link to, given the folder named before it
	function guess(s, p, near) {
		const rel = p ? (isRel(p) ? p : null) : (EXT.has(BARE.exec(s)?.[1]?.toLowerCase()) ? s : null);
		if (!rel || (p && !near)) return null; // a relative path with no folder before it links against the chat's folder as it always did, unchecked
		const cands = near ? [join(near, rel), rel] : [rel];
		return { p: near || p ? cands[0] : null, cands };
	}
	const known = new Map(), NO_TTL = 60_000; // sid|path -> {ok, at}
	const state = (k, now) => { const c = known.get(k); return !c ? undefined : c.ok || now - c.at < NO_TTL ? c.ok : undefined; };
	let timer = 0;
	function settle(el, cands, s, now) { // true: decided (linked to the first that exists, or unlinked)
		let all = true;
		for (const c of cands) { const ok = state(s + '|' + c, now); if (ok) { mark(el, c); return true; } if (ok === undefined) all = false; }
		if (all) unmark(el);
		return all;
	}
	function mark(el, p) {
		if (el.dataset.fp === p) return;
		const was = el.dataset.fp; if (was) dropPreview(el, was);
		el.classList.add('fileref'); el.dataset.fp = p; el.tabIndex = 0; el.setAttribute('role', 'link');
	}
	function unmark(el) {
		const was = el.dataset.fp; if (!was) return;
		dropPreview(el, was);
		el.classList.remove('fileref'); delete el.dataset.fp; el.removeAttribute('tabindex'); el.removeAttribute('role');
	}
	function dropPreview(el, fp) { // a preview inlineFiles() drew for the guess
		const reply = el.closest('.prose'); const bare = fp.replace(/(?::\d+(?:-\d+)?|#L\d+)$/, '');
		for (const x of reply?.querySelectorAll('.inl') || []) if (x._fp === fp || x._fp === bare) x.remove();
	}
	// waiting: spans not decided yet; asked: sid|path in flight (a reply drawn again meanwhile does not ask twice); down: sid -> when a check
	// failed (a share view, offline): its spans stay as drawn and are not asked again for NO_TTL
	let waiting = []; const asked = new Set(), down = new Map();
	async function flush() {
		timer = 0; waiting = waiting.filter((it) => it.el.isConnected || it.fresh); for (const it of waiting) it.fresh = false;
		const now = Date.now(), need = new Map();
		for (const it of waiting) for (const c of it.cands) { const k = it.sid + '|' + c; if (state(k, now) === undefined && !asked.has(k)) { let n = need.get(it.sid); if (!n) need.set(it.sid, n = new Set()); n.add(c); } }
		if (known.size > 3000) known.clear();
		await Promise.all([...need].map(async ([s, set]) => {
			const paths = [...set].slice(0, 200); for (const p of paths) asked.add(s + '|' + p);
			let r; try { r = await api('POST', '/api/files/check', { session: s, paths }); } catch { r = null; } finally { for (const p of paths) asked.delete(s + '|' + p); } if (!r) down.set(s, Date.now());
			if (r) { const t = Date.now(); for (const p of paths) known.set(s + '|' + p, { ok: Boolean(r.states?.[p]?.ok && !r.states[p].dir), at: t }); }
		}));
		const t = Date.now(); waiting = waiting.filter((it) => !settle(it.el, it.cands, it.sid, t) && !down.has(it.sid));
		if (waiting.length && !timer && [...need.values()].some((n) => n.size > 200)) timer = setTimeout(flush, 60); // more than one request's worth
	}
	// the spans linkFiles() guessed for one reply: [[el, cands], ...]; live: still streaming (answers already known only)
	function check(asks, live) {
		const s = sid() || '', now = Date.now();
		if (down.has(s) && now - down.get(s) >= NO_TTL) down.delete(s);
		for (const [el, cands] of asks) if (!settle(el, cands, s, now) && !live && !down.has(s)) waiting.push({ el, cands, sid: s, fresh: true });
		if (waiting.length && !timer) timer = setTimeout(flush, 60);
	}
	return { folder, guess, check };
}
