/* Which part of a conversation-mode reply is spoken and which is only shown (task board, 2026-12-13: "parsing the spoken and hidden
   parts of a response for conversation mode"; design workshop 2026-12-10). Pure: no DOM, nothing at load. Used by the server's
   streaming speech (lib/voice.mjs Sentences, lib/speech-text.mjs) and by the page's transcript view (js/spoken-view.js), so both
   always agree on where the line falls.

   Rules, in order of precedence (docs/features/voice-and-conversation.md "Spoken and shown parts"):
   1. Code fences (``` or ~~~) hide everything inside them from the rules: a "---" or a tag in a code block is just code.
   2. Tags: <display>…</display> is shown only, wherever it stands. <spoken>…</spoken> (also <say>, <speak>, <voice>) is spoken (and
      shown); from the first <spoken> on, untagged text is shown only. An unclosed tag runs to the end of the reply. Tags written in
      inline code are not tags.
   3. The divider: a line holding only "---" (also ***, ___, — — —, ---- and "--- (not spoken)" and the like). Everything after it is
      shown only; everything before it is spoken, lists included. The first divider wins.
   4. The fallback, for a reply with neither: the reply is spoken up to its first heading, HTML block, a line that is only a path or
      link, or a list that is too long to say (more than LIST_MAX items or an item longer than ITEM_MAX characters or
      holding a path, link or code). The rest is shown only, and the listener hears "The rest is in the chat." and any question
      from the last paragraph (a missed question must still be asked).
   Code blocks, tables and pictures are shown where they stand but never spoken, and the speech goes on after them (they do not start
   the fallback: the sentence after a table usually gives its main point).

   SpeechSplit is a streaming scanner: push() text as it arrives, end() when the text block is complete. `onSay(md)` gets the spoken
   part one sentence (or list item) at a time, still in markdown; `segs` collects what is shown where: { kind: 'main' | 'aside', text }.
   splitReply(text) runs the same scanner over a whole reply, so streamed and whole results can never differ. */

export const LIST_MAX = 5, ITEM_MAX = 90;
export const REST_SAY = 'The rest is in the chat.', EMPTY_SAY = 'The details are in the chat.';

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// a divider: three or more of - * _ (spaces between allowed), two or more em or en dashes, with an optional short note in brackets
// or one of a few words ("--- (not spoken)", "--- details", "*** shown only")
const NOTE = String.raw`(?:\s*(?:[(\[][^)\]\n]{0,40}[)\]]|(?:not spoken|unspoken|shown only|display(?: only)?|details|for the screen|on screen|screen only|silent)[:.]?))?`;
const DIVIDER = new RegExp(String.raw`^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:[—–][ \t]*){2,}|(?:[-—–][ \t]*){3,})${NOTE}[ \t]*$`, 'i');
const TAG = /<\s*(\/?)\s*(spoken|speak|say|voice|display|shown?|screen)\s*>/gi;
// the rest of a partial line after a "<": could it still be (or is it) one of the tags? Anything else is prose ("x < 5")
const TAG_START = /^<\s*\/?\s*(?:(?:spoken|speak|say|voice|display|shown?|screen)\s*>|[a-z]{0,7}\s*$)/i;
const SAY_TAGS = new Set(['spoken', 'speak', 'say', 'voice']);
const LIST_ITEM = /^ {0,3}(?:[-*+•]|\d{1,3}[.)])[ \t]+\S/;
const TABLE = /^ {0,3}\|.*\|[ \t]*$|^ {0,3}\|?[ \t]*:?-{3,}:?[ \t]*\|/;
const HEADING = /^ {0,3}#{1,6}[ \t]+\S/;
const HTML_BLOCK = /^ {0,3}<\/?(?:details|summary|table|div|pre|ul|ol|img|br|hr|iframe|video|audio)\b/i;
const PATH_OR_LINK_LINE = /^[ \t]*(?:[-*+]\s+)?(?:`(?:~\/|\/|https?:)[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|<?https?:\/\/\S+>?|(?:~\/|\/(?:mnt|home|tmp|etc|usr|var|opt)\/)\S*)[ \t]*[.:,;]?[ \t]*$/;
const IMAGE_LINE = /^[ \t]*!\[[^\]\n]*\]\([^)\n]*\)[ \t]*$/;
// a partial line that could still turn into one of the above: held until its line is complete
const MAYBE_STRUCT = /^[ \t]*(?:[-*_+•—–|#`~>!<\/[]|\d{1,3}$|\d{1,3}[.)]|h(?:t(?:t(?:p(?:s|s:.*)?)?)?)?$|https?:)/;
// abbreviations whose full stop does not end a sentence
const ABBR = /(?:^|[\s(])(?:e\.g|i\.e|vs|etc|approx|cf|Dr|Mr|Mrs|Ms|St|No|Fig|Inc|Ltd|Jr|Sr|[A-Z])\.$/;

const mask = (s) => s.replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length)); // inline code hides tags
// light markdown strip, only to measure how long a piece is when spoken
export const plain = (s) => String(s).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[`*_#>|~[\]()]/g, '').replace(/\s+/g, ' ').trim();

export class SpeechSplit {
	// fallback: false for reading a reply on request (Read aloud, "read that again"): everything but code, tables, pictures and the shown-only
	// part is read, and build adds no words of its own
	constructor(onSay = () => {}, { fallback = true } = {}) {
		this.onSay = onSay; this.fallback = fallback;
		this.first = true; // the first words of a turn: a long opening sentence may go at its first comma (set by the caller per turn)
		this.reset();
	}
	reset() {
		this.buf = ''; this.mid = false; this.fence = null; this.mode = 'untagged'; this.sawSay = false; this.divider = false;
		this.pending = null; this.list = null; this.para = ''; this.segs = []; this.said = 0; this.tagged = false; this.asked = false;
	}
	push(text) { this.buf += text; this.scan(false); }
	// the text block is complete: say what is left and settle the fallback. Returns the result (see splitReply).
	end() {
		this.scan(true);
		if (this.fence) { this.route(this.fence.text, true); this.fence = null; }
		if (this.list != null) this.decideList();
		this.flushPara(true);
		const how = this.sawSay || this.tagged ? 'tags' : this.divider ? 'divider' : this.pending != null ? 'fallback' : 'plain';
		if (!this.fallback) { if (this.pending != null) { this.main(this.pending); this.pending = null; } }
		else if (this.pending != null) {
			const rest = this.pending; this.pending = null; this.aside(rest);
			if (/[\p{L}\p{N}]/u.test(plain(rest))) { this.say(this.said ? REST_SAY : EMPTY_SAY, true); for (const q of questions(rest)) this.say(q, true); }
		} else if (this.said && !this.asked) {
			// a question written only below the divider (or in a <display>): asked anyway
			for (const q of questions(this.segs.filter((x) => x.kind === 'aside').map((x) => x.text).join('\n\n'))) this.say(q, true);
		} else if (!this.said && this.segs.some((x) => x.kind === 'aside' && /[\p{L}\p{N}]/u.test(plain(x.text)))) {
			// nothing before the divider (or only shown-only tags): say where the answer is, and ask its question
			const rest = this.segs.filter((x) => x.kind === 'aside').map((x) => x.text).join('');
			this.say(EMPTY_SAY, true); for (const q of questions(rest)) this.say(q, true);
		}
		const out = { segs: this.segs, how, said: this.said };
		this.reset();
		return out;
	}
	/* ---------- internals ---------- */
	main(t) { this.add('main', t); }
	aside(t) { this.add('aside', t); }
	add(kind, t) { if (!t) return; const l = this.segs[this.segs.length - 1]; if (l?.kind === kind) l.text += t; else this.segs.push({ kind, text: t }); }
	say(md, rescue) { const p = plain(md); if (!/[\p{L}\p{N}]/u.test(p)) return; this.said++; this.first = false; if (/\?/.test(p.replace(/https?:\/\/\S+/g, ''))) this.asked = true; this.onSay(md, Boolean(rescue)); }
	// where untagged text goes now
	get live() { return this.mode === 'say' || (this.mode === 'untagged' && !this.sawSay && !this.divider && this.pending == null); }
	scan(final) {
		for (;;) {
			const i = this.buf.indexOf('\n');
			if (i < 0) break;
			const line = this.buf.slice(0, i + 1); this.buf = this.buf.slice(i + 1);
			const mid = this.mid; this.mid = false;
			this.line(line, mid);
		}
		if (!this.buf) return;
		if (final) { const line = this.buf; this.buf = ''; const mid = this.mid; this.mid = false; this.line(line, mid); return; }
		this.partial();
	}
	// an incomplete line of prose that is being spoken: its finished sentences can go now (the next words may take a while)
	partial() {
		if (this.fence || !this.live || this.list != null) return;
		if (!this.mid && (MAYBE_STRUCT.test(this.buf) || !this.buf.trim())) return; // could still become a divider, list, table, fence or tag
		const m = mask(this.buf), tick = m.indexOf('`'); // a code span still open, or a tag that may be starting: keep from there
		let lt = -1; for (let i = m.indexOf('<'); i >= 0; i = m.indexOf('<', i + 1)) { if (TAG_START.test(m.slice(i))) { lt = i; break; } }
		const cut = Math.min(lt < 0 ? Infinity : lt, tick < 0 ? Infinity : tick);
		const take = cut === Infinity ? this.buf : this.buf.slice(0, cut);
		if (!take) return;
		this.buf = this.buf.slice(take.length); this.mid = true;
		this.prose(take);
	}
	line(line, mid) {
		if (this.fence) {
			this.fence.text += line;
			const m = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?\n?$/.exec(line);
			if (m && m[1][0] === this.fence.ch && m[1].length >= this.fence.len) { const t = this.fence.text; this.fence = null; this.route(t, true); }
			return;
		}
		if (!mid) { const f = FENCE.exec(line); if (f) { this.flushList(); this.flushPara(true); this.fence = { ch: f[1][0], len: f[1].length, text: line }; return; } }
		TAG.lastIndex = 0;
		if (TAG.test(mask(line))) return this.tagged_(line);
		if (mid) return this.inline(line);
		this.block(line);
	}
	// a line holding tags: the pieces between them, each under the mode in force
	tagged_(line) {
		const m = mask(line); let at = 0, x; TAG.lastIndex = 0; this.tagged = true;
		while ((x = TAG.exec(m))) {
			this.inline(line.slice(at, x.index)); at = x.index + x[0].length;
			this.flushList(); this.flushPara(true);
			const name = x[2].toLowerCase(), close = Boolean(x[1]);
			if (close) this.mode = 'untagged';
			else if (SAY_TAGS.has(name)) { this.mode = 'say'; this.sawSay = true; if (this.pending != null) { this.aside(this.pending); this.pending = null; } }
			else this.mode = 'show';
		}
		this.inline(line.slice(at));
	}
	// text that is part of a line already started: no line-start rules
	inline(t) { if (!t) return; if (this.live) return this.prose(t); this.route(t, false); }
	// a whole line, untagged or inside a tag
	block(line) {
		const b = line.replace(/\r?\n$/, ''), DIV = DIVIDER.test(b), TAB = TABLE.test(b);
		if (this.mode === 'show') return this.aside(line);
		if (this.mode === 'say') { if (LIST_ITEM.test(line)) { this.flushPara(true); this.main(line); return this.say(line); } if (!line.trim()) { this.flushPara(true); return this.main(line); } if (DIV) { this.flushPara(true); return; } if (TAB || IMAGE_LINE.test(b)) { this.flushPara(true); return this.main(line); } return this.prose(line); }
		if (this.sawSay || this.divider) return this.aside(line);
		if (DIV) {
			this.flushList(); this.flushPara(true); this.divider = true;
			if (this.pending != null) { const p = this.pending; this.pending = null; this.main(p); for (const piece of pieces(p)) this.say(piece); }
			return;
		}
		if (this.pending != null) { this.pending += line; return; }
		if (this.list != null) {
			if (LIST_ITEM.test(line) || /^[ \t]+\S/.test(line) || !line.trim()) { this.list += line; return; }
			this.decideList();
			return this.block(line);
		}
		if (LIST_ITEM.test(line)) { this.flushPara(true); this.list = line; return; }
		if (TAB) { this.flushPara(true); return this.main(line); } // a table: shown, never spoken
		if (!this.fallback && (HEADING.test(b) || PATH_OR_LINK_LINE.test(b))) { this.flushPara(true); this.main(line); return this.say(line); }
		if (!this.fallback && HTML_BLOCK.test(b)) { this.flushPara(true); return this.main(line); }
		if (HEADING.test(b) || HTML_BLOCK.test(b) || PATH_OR_LINK_LINE.test(b)) { this.flushPara(true); this.pending = line; return; }
		if (IMAGE_LINE.test(b)) { this.flushPara(true); return this.main(line); }
		if (!line.trim()) { this.flushPara(true); return this.main(line); }
		this.prose(line);
	}
	// a finished code block, or text that is not live: where it goes
	route(t, isFence) {
		if (this.mode === 'show') return this.aside(t);
		if (this.mode === 'say') return this.main(t); // shown, never spoken (a code block)
		if (this.sawSay || this.divider) return this.aside(t);
		if (this.pending != null) { this.pending += t; return; }
		this.main(t); // a code block: shown here, not spoken; speech goes on after it
	}
	flushList() { if (this.list != null) this.decideList(); }
	decideList() {
		const l = this.list; this.list = null;
		const items = l.split('\n').filter((x) => LIST_ITEM.test(x));
		const ok = !this.fallback || items.length <= LIST_MAX && items.every((x) => plain(x).length <= ITEM_MAX && !/`|\]\(|https?:\/\/|(?:^|\s)(?:~\/|\/[a-z]+\/)/.test(x));
		if (ok) { this.main(l); for (const piece of pieces(l)) this.say(piece); } else this.pending = l;
	}
	prose(t) { this.main(t); this.para += t; this.flushPara(false); }
	// say the finished sentences of the paragraph being written (all of it when `all`)
	flushPara(all) {
		for (;;) {
			const end = sentenceEnd(this.para, this.first);
			if (end < 0) break;
			const s = this.para.slice(0, end); this.para = this.para.slice(end);
			this.say(s);
		}
		if (all) { const s = this.para; this.para = ''; this.say(s); }
	}
}

// where the first sentence of `s` ends (index just past its trailing space), or -1. Fragments shorter than 16 spoken characters ride
// along with the next sentence; the first words of a turn may go at a comma or dash (18 characters or more).
export function sentenceEnd(s, first) {
	const re = /[.!?…]+["'”’)\]]*(?:\s+)|\n+/g; let m, end = -1;
	while ((m = re.exec(s))) {
		const head = s.slice(0, m.index + 1);
		if (m[0][0] === '.' && ABBR.test(s.slice(Math.max(0, m.index - 8), m.index + 1))) continue;
		if (plain(head).length >= 16) { end = m.index + m[0].length; break; }
	}
	if (first) { const c = /[,;:—–]\s+/g; let k; while ((k = c.exec(s)) && (end < 0 || k.index < end)) { if (plain(s.slice(0, k.index + 1)).length >= 18) { end = k.index + k[0].length; break; } } }
	return end;
}
// the list items (and any prose) of a confirmed block, one piece each
function pieces(t) {
	const out = []; let cur = '';
	t = t.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*(?:\n|$)|$(?![\s\S]))/gm, '\n'); // code blocks are never spoken
	for (const line of t.split(/(?<=\n)/)) {
		const b = line.replace(/\r?\n$/, '');
		if (LIST_ITEM.test(b) || TABLE.test(b) || HEADING.test(b) || !b.trim()) { if (cur) out.push(cur); cur = b.trim() ? line : ''; if (!b.trim()) continue; if (TABLE.test(b)) { out.push(cur); cur = ''; } }
		else cur += line;
	}
	if (cur) out.push(cur);
	const res = [];
	for (const p of out) { if (LIST_ITEM.test(p) || TABLE.test(p.replace(/\r?\n$/, ''))) { res.push(p); continue; } let rest = p; for (let e; (e = sentenceEnd(rest, false)) >= 0;) { res.push(rest.slice(0, e)); rest = rest.slice(e); } if (rest.trim()) res.push(rest); }
	return res;
}
// questions in a part that is not spoken: they still have to be asked (a missed question must be asked again). The question
// sentences of its prose (the last two), or when its questions are list items, one line saying how many wait in the chat.
export function questions(t) {
	const clean = t.replace(/```[\s\S]*?(```|$)|~~~[\s\S]*?(~~~|$)/g, '\n').replace(/`[^`\n]*`/g, '').replace(/\]\([^)\n]*\)/g, ']').replace(/<?https?:\/\/\S+/g, 'the link');
	const paras = clean.split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean);
	const prose = [], listed = [];
	for (const p of paras) {
		for (const line of p.split('\n')) { if (/^ {0,3}\|/.test(line) || HEADING.test(line)) continue; if (LIST_ITEM.test(line)) { if (/\?/.test(line)) listed.push(line); } else prose.push(line); }
	}
	const qs = prose.join('\n').split(/(?<=[.!?…]["'”’)\]]*)\s+|\n+/).map((q) => q.trim()).filter((q) => /\?["'”’)\]*_]*$/.test(q) && plain(q).length > 3);
	if (qs.length) return qs.slice(-2);
	return listed.length ? [listed.length === 1 ? 'There is a question for you in the chat.' : `There are ${listed.length} questions for you in the chat.`] : [];
}
// a whole reply: { segs, how, said, spoken: [md pieces, in order], rescue: [pieces build added: the fallback's line and questions] }
export function splitReply(text) {
	const spoken = [], rescue = [];
	const s = new SpeechSplit((md, r) => (r ? rescue : spoken).push(md)); s.first = false;
	s.push(String(text || '')); const r = s.end();
	return { ...r, spoken, rescue };
}
// does a reply use the structure at all (a divider line or a tag, outside code)? The page asks for a chat's spoken records only then
export function looksSplit(text) {
	const t = String(text || '').replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|$(?![\s\S]))/gm, '');
	TAG.lastIndex = 0; if (TAG.test(mask(t))) return true;
	return t.split('\n').some((l) => DIVIDER.test(l.replace(/\r$/, '')));
}
// is there anything shown only? (the transcript's "Shown only" fold)
export const hasAside = (r) => r.segs.some((x) => x.kind === 'aside' && x.text.trim());
