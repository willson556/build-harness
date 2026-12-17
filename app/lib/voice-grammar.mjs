// Spoken-command grammar and chat-name matching, moved out of lib/voice.mjs (voice intents stage 1, 2026-12-08): the regex table, norm(),
// matchCommand(), the fuzzy title matcher and resolveChat/resolveProject. Pure functions, no IO. lib/voice.mjs re-exports them.
/* ---------- spoken commands that control build (Ben, 2026-11-16) ----------
   "Can we introduce commands to control build?" A command is only ever the WHOLE utterance (like STOP), so a sentence that
   merely contains the words goes to Claude as before. Anything that does not match clearly goes to Claude. A false positive
   swallows something he meant for Claude, so: no loose matching, and "tell Claude ..." always goes through (prefix removed).
   Each row: name, a regexp over the NORMALISED utterance (norm(): lower case, punctuation gone, lead words such as "hey build",
   "okay", "please" and a trailing "please"/"thanks" removed), and `soft` when the grammar alone is too ordinary to be sure
   ("open the file and check"): a soft command acts only when it resolves to something real, else it goes to Claude. */
const NOUN = '(?:chat|chats|conversation|session)';
const NOUNS = '(?:chats|conversations|sessions)';
const MY = '(?:the |my |our |this )?';
export const COMMANDS = [
	{ name: 'next', re: new RegExp(`^(?:(?:go|switch|skip|jump|move)(?: over)? to )?${MY}next ${NOUN}$`), doc: 'next chat' },
	{ name: 'previous', re: new RegExp(`^(?:(?:go|switch|jump|move)(?: over)? to )?${MY}(?:previous|prev|last|earlier) ${NOUN}$|^(?:go|switch|jump) to ${MY}${NOUN} before (?:this|that)(?: one)?$`), doc: 'previous chat' },
	{ name: 'back', re: new RegExp(`^(?:(?:go|take me|bring me|get me) )?back(?: to (?:the |my )?(?:last|previous|other|earlier) ${NOUN})?$|^(?:go|switch|take me) back to where i was$`), doc: 'back (to the chat you were in before the last switch)' },
	{ name: 'new', re: new RegExp(`^(?:start |create |open |make )?(?:a |another )?new ${NOUN}(?: (?:in|for) (?:the )?(.+?)(?: project| folder)?)?(?: (?:about|saying) (.+?))?(?: and (?:switch|go|take me|move) (?:over )?to it)?$`), doc: 'new chat, new chat in <project>, new chat about <first words>' },
	{ name: 'status', re: /^(?:what'?s|what is) (?:currently |still )?(?:running|going on|happening|working)(?: now| right now)?$|^(?:status|status (?:report|update)|give me (?:a |the )?status)$|^(?:is )?anything (?:running|working)$/, doc: "what's running, status" },
	{ name: 'list', re: new RegExp(`^(?:list|show|read|tell)(?: me)?(?: my| the| all)?(?: recent| latest| open)? ${NOUNS}$|^what ${NOUNS} do i have(?: open)?$|^what are my (?:recent )?${NOUNS}$|^which ${NOUNS} do i have$`), doc: 'list chats' },
	{ name: 'pin', re: new RegExp(`^(pin|unpin) (?:this|it|that|this one|this ${NOUN}|the current ${NOUN}|the ${NOUN}|my ${NOUN})$`), doc: 'pin this, unpin this (asks: say pin it)' },
	{ name: 'pin', re: new RegExp(`^(pin|unpin) ${MY}(.+?) ${NOUN}$`), named: true, doc: 'pin the <name> chat' },
	{ name: 'archive', re: new RegExp(`^archive (?:this|it|that|this one|this ${NOUN}|the current ${NOUN}|the ${NOUN}|my ${NOUN})$`), doc: 'archive this (asks: say archive it)' },
	// his sidebar sections (lib/sections.mjs; 2026-12-10): always with the word "section", so a plain "move to X" stays a switch
	{ name: 'section', re: new RegExp(`^(?:take|move|get|remove) (?:this|it|this one|this ${NOUN}|the current ${NOUN}) (?:out of|from) (?:the |its |this |my |that )?(?:[a-z0-9' ]+ )?section$`), args: ['\u0000out'], doc: 'take this chat out of its section (asks: say remove it)' },
	{ name: 'section', re: new RegExp(`^(?:move|put|file|add) (?:this|it|this one|this ${NOUN}|the current ${NOUN}) (?:in|into|in to|to|under) (?:the |my )?(.+?) section$|^(?:move|file) (?:this ${NOUN} )?to (?:the |my )?(.+?) section$`), doc: 'move this chat to the <name> section (asks: say move it)' },
	{ name: 'archive', re: new RegExp(`^archive ${MY}(.+?) ${NOUN}$`), named: true, doc: 'archive the <name> chat' },
	{ name: 'reread', re: new RegExp(`^(?:(?:read|say|repeat) (?:that|it|the last (?:message|reply|answer|response)) again|(?:say|read) (?:that|it) (?:one more time|once more)|say (?:that|it) again|what did you (?:just )?say|repeat that|repeat the last (?:message|reply|answer|response)|read (?:me )?the last (?:message|reply|answer|response)|read (?:that|it) (?:to me )?(?:out loud|aloud))$`), doc: 'read that again, repeat that, read the last message' },
	// conversation mode's spoken and shown parts (2026-12-13): the part of the last reply he did not hear, and its shown-only details
	{ name: 'rest', re: /^(?:what did i miss|what didn'?t i hear|what did i not hear|(?:say|read|tell me) the rest(?: of (?:that|it|your (?:reply|answer|message)))?|finish what you were saying|(?:say|read) (?:the part |what )i missed)$/, doc: 'what did I miss, say the rest' },
	{ name: 'details', re: /^(?:read (?:me )?(?:the |those )?details(?: out| aloud| out loud)?|read out the details|read (?:that|it) out|read (?:me )?what'?s on (?:the )?screen|read (?:me )?the (?:rest|part) (?:on|in) the (?:screen|chat))$/, doc: 'read me the details, read that out' },
	{ name: 'reread2', re: /^read (?:me )?(?:the|that) (?:one|message|reply|answer|response) before(?: that| the last)?$|^read the previous (?:message|reply|answer|response)$/, doc: 'read the one before' },
	{ name: 'help', re: /^help$|^what can i say$|^what can you do$|^(?:list|what are the|what are my) (?:voice )?commands$|^voice commands$/, doc: 'help, what can I say' },
	// voice intents stage 3 (2026-12-08): risky actions, each asks first and waits for its own confirm word (lib/voice-commands.mjs confirm)
	{ name: 'send', re: new RegExp(`^(?:tell|ask|message) ${MY}(.+?) ${NOUN}(?: to| that|,)? (.+)$|^send (?:a message )?to ${MY}(.+?) ${NOUN}(?: saying| that|,)? (.+)$`), doc: 'tell the <name> chat to ... (asks: say send it)' },
	{ name: 'stop_chat', re: new RegExp(`^stop ${MY}(.+?) ${NOUN}$`), doc: 'stop the <name> chat (asks: say stop it)' },
	{ name: 'card', re: /^(approve|allow|deny|reject|decline)(?: it| that| this| the request)?$/, doc: 'approve, deny (a waiting permission card)' },
	{ name: 'card', re: /^(?:option|choose option|pick option|answer) (one|two|three|four|five|1|2|3|4|5)$/, option: true, doc: 'option two (a waiting question card)' },
	{ name: 'card', re: /^(?:read (?:me )?the (?:card|question|request)|what does it (?:want|need|ask)|what'?s the (?:card|question))$/, read: true, doc: 'read the card' },
	// voice intents stage 2 (2026-12-08): waiting chats, catch-up, screen actions, search, quick thought, mute, corrections
	{ name: 'status', re: /^(?:what'?s|what is|which chats are|is anything|are any chats|anything) (?:still )?waiting(?: for me| on me)?$|^(?:what|which chats) (?:needs?|need) me$/, args: ['waiting'], doc: "what's waiting for me" },
	{ name: 'catch_up', re: new RegExp(`^(?:catch me up|update me|fill me in|give me (?:an |a quick )?(?:update|recap)|recap) on (?:the |my |our )?(.+?)$|^what(?:'s| is| was| has) ${MY}(.+?) ${NOUN} (?:doing|up to|been doing|been up to)(?: right now| now| lately| last)?$|^how(?:'s| is) ${MY}(.+?) ${NOUN} (?:doing|going)$|^what did ${MY}(.+?) ${NOUN} (?:say|do|find)$`), doc: 'catch me up (on <chat>), what is the <name> chat doing' },
	{ name: 'show', re: /^(?:show|open|pull up|bring up|go to)(?: me)? (?:the |my )?(files|file list|files pane|desktop|board|task board|chat list|chats list|sidebar)$/, doc: 'show the files, the desktop, the board, the chat list' },
	{ name: 'show', re: /^(?:close|hide) (?:the )?(viewer|file|preview|files|files pane|desktop|board)$/, close: true, doc: 'close the viewer' },
	{ name: 'search', re: /^search (?:my chats|the chats|all (?:my )?chats|everything|build) for (.+)$|^search for (.+?) in (?:my |the )?chats$/, doc: 'search my chats for <words>' },
	{ name: 'quick_thought', re: /^(?:quick thought|note to self|add to (?:the |my )?board)\s+(.+)$/, doc: 'quick thought <words> (to the concierge)' },
	{ name: 'mute', re: /^(?:mute|mute (?:the )?(?:mic|microphone|yourself)|stop listening(?: for (?:a bit|a moment|a while|now))?)$/, doc: 'mute (tap the mic to unmute)' },
	{ name: 'undo', re: /^undo(?: that)?$/, correction: true, doc: 'undo (just after a voice action)' },
	{ name: 'for_claude', re: /^(?:that was for claude|that was a message|that wasn'?t a command|that was not a command|send (?:that|it) to claude|send (?:that|it) as a message)$/, correction: true, doc: 'that was for Claude' },
	{ name: 'correct', re: /^(?:i meant|i said|i wanted)(?: the)? (.+)$|^(not that one|the other one|wrong (?:one|chat))$/, correction: true, doc: 'no, I meant <name>' },
	// "that chat" (the one just linked or started), also asked politely: switch, show, pull up, take me to (2026-12-08 incident)
	{ name: 'switch', re: /^(?:(?:can|could|would) (?:we|you) |can you please |please )?(?:switch|go|jump|move|change)(?: me)?(?: us)?(?: over)? to (?:that|the new|this new|the other) (?:chat|conversation)$|^(?:(?:can|could|would) (?:we|you) |please )?(?:show me|pull up|bring up|take me to|open|go to|show) (?:that|the new|this new|the other) (?:chat|conversation)$/, args: ['that chat'], doc: 'switch to that chat (the one just linked or started)' },
	// the name rows come last: "switch to next chat" is a next-chat, not a chat called "next chat"
	{ name: 'switch', re: /^switch (?:me )?(?:over )?to (?:the |my )?(?:(?:chat|conversation|session) )?(?:called |named )?(.+)$/, doc: 'switch to <name>' },
	{ name: 'switch', re: new RegExp(`^(?:go|jump|change|move)(?: over)? to (?:the |my )?${NOUN} (?:called |named )?(.+)$|^(?:open|pull up|bring up) (?:the |my )?${NOUN} (?:called |named )?(.+)$`), doc: 'open chat <name>, go to chat <name>' },
	{ name: 'switch', soft: true, re: /^(?:go|jump|change|move)(?: over)? to (.+)$|^(?:open|pull up|bring up|take me to) (.+)$/, doc: 'go to <name>, open <name>' }
];
const LEAD = /^(?:(?:hey|hi|hello|ok|okay|alright|all right|right|so|well|um|uh|please|build|no|nope|actually|yes|yeah|and|also|just|oh|wait|then)\s+)+/; // "no", "actually" (stage 2): "No, open a new chat and switch to it"
const TAIL = /\s+(?:please|thanks|thank you(?: very much)?|now|right now|for me|ok|okay|if you can|real quick)$/;
// what speech-to-text hands us ("Switch to Walsh Energy.", "Okay, build, next chat please!") reduced to something comparable
export const norm = (text) => { let t = String(text).toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' -]+/g, ' ').replace(/-/g, ' ').replace(/\s+/g, ' ').trim(); for (let p; p !== t;) { p = t; t = t.replace(LEAD, '').replace(TAIL, '').trim(); } return t; };
// "tell Claude ..." is the escape: the rest goes to Claude as it is, whatever it says
const ESCAPE = /^(?:(?:hey|ok|okay|please)[,.]?\s+)*(?:tell|ask|say to) claude\b[,.:]?\s*(.*)$/is;
// -> { escape: 'text for Claude' } | { name, args: [captures], soft } | null
export function matchCommand(text) {
	const e = ESCAPE.exec(String(text).trim()); if (e && e[1].trim()) return { escape: e[1].trim() };
	let t = norm(text); if (!t || t.length > 120) return null;
	const lets = /^(?:let'?s|lets|let us) (?=(?:switch|go|jump|move|change|show|pull|bring|take|open)\b)/.exec(t); // "let's switch to X": only before a switch (2026-12-08)
	if (lets) { const m = matchCommand(t.slice(lets[0].length)); return m && m.name === 'switch' ? { ...m, tentative: true } : null; }
	for (const c of COMMANDS) { const m = c.re.exec(t); if (m) return { name: c.name, args: c.args || m.slice(1), soft: Boolean(c.soft), ...(c.close && { close: true }), ...(c.correction && { correction: true }), ...(c.named && { named: true }), ...(c.option && { option: true }), ...(c.read && { read: true }) }; }
	return null;
}

// Fuzzy chat names (Ben, 2026-11-17: "make chat-title matching fuzzier"). A query is scored against a title by weighted COVERAGE:
// how much of what he said is found in the title (stopwords and filler such as "the", "one", "chat" ignored, longer words count more)
// and, weaker, how much of the title he named. Words match by exact, prefix, common prefix, edit distance, or a phonetic skeleton
// (speech-to-text: "focus" -> "Opus", "expert" -> "effort", "walsh energies" -> "Walsh Energy"); two spoken words may be one title word
// and the other way round ("build harness" / "buildharness"). A word of the project's name counts half. Not every word has to match:
// "the kitchen remodel one" finds "Kitchen remodel plan", "models chat" finds "Claude models comparison".
const FILLER = new Set(['the', 'a', 'an', 'my', 'our', 'this', 'that', 'and', 'of', 'to', 'chat', 'chats', 'conversation', 'session', 'project', 'folder', 'one', 'ones', 'thing', 'things', 'about', 'for', 'with', 'in', 'on', 'it', 'its', 'please', 'i', 'was', 'those', 'from', 'called', 'named', 'is', 'are']);
export const words = (s) => String(s).toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9]+/).filter(Boolean);
const sig = (s) => words(s).filter((w) => !FILLER.has(w));
function lev(a, b) { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; }
function cpl(a, b) { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; } // common prefix: energy / energies
// a small Metaphone/Soundex-like skeleton: letters that sound alike share a class, vowels vanish (except a leading one), repeats collapse
export function phon(w) {
	let s = String(w).toLowerCase().replace(/[^a-z0-9]/g, '');
	s = s.replace(/^kn/, 'n').replace(/^wr/, 'r').replace(/^wh/, 'w').replace(/^ps/, 's').replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/dg/g, 'j').replace(/gh/g, '').replace(/x/g, 'ks').replace(/c(?=[eiy])/g, 's').replace(/tch/g, 'ch');
	const cls = { b: 'P', f: 'P', p: 'P', v: 'P', c: 'K', g: 'K', k: 'K', q: 'K', j: 'K', d: 'T', t: 'T', s: 'S', z: 'S', m: 'N', n: 'N', l: 'L', r: 'R' };
	let out = '';
	for (let i = 0; i < s.length; i++) {
		const c = s[i]; let k = cls[c];
		if (!k) k = /[aeiou]/.test(c) ? (i === 0 ? 'A' : '') : /[0-9]/.test(c) ? c : ''; // h, w, y and inner vowels drop out
		if (k && out.at(-1) !== k) out += k;
	}
	return out;
}
// how well one spoken word is a title word: 0 (not at all) or 0.75..1
function wordCredit(q, w) {
	if (q === w) return 1;
	if (/\d/.test(q) || /\d/.test(w)) return 0; // numbers must be exact
	if (q.length >= 3 && w.length >= 4 && w.startsWith(q)) return 0.95;
	if (q.length >= 4 && w.length >= 3 && q.startsWith(w)) return 0.9;
	if (q.length < 4 || w.length < 4) return 0;
	const c = cpl(q, w); if (q.length >= 5 && w.length >= 5 && c >= Math.max(5, 0.7 * Math.min(q.length, w.length))) return 0.9;
	const big = Math.max(q.length, w.length);
	const char = 1 - lev(q, w) / big, pa = phon(q), pb = phon(w), ph = pa.length >= 4 && pb.length >= 4 ? 0.95 * (1 - lev(pa, pb) / Math.max(pa.length, pb.length)) : 0;
	const s = Math.max(char, ph), min = big >= 5 ? 0.6 : 0.74;
	return s >= min ? 0.75 + 0.25 * (s - min) / (1 - min) : 0;
}
// two words fused into one (or one split in two): nearly the whole word has to agree, never a prefix
const joinCredit = (a, b) => a === b ? 1 : a.length >= 6 && b.length >= 6 && Math.abs(a.length - b.length) <= 1 && lev(a, b) <= 1 ? 0.9 : 0;
const weight = (w) => Math.min(1.5, 0.4 + w.length / 5);
// -> { score 0..1, qcov, tcov, sure } for `query` against a title (+ project, weaker). `sure`: every word found at near-exact quality.
export function nameMatch(query, title, project = '') {
	const q = sig(query), t = sig(title), p = sig(project);
	if (!q.length) return { score: 0, qcov: 0, tcov: 0, sure: false };
	const qc = q.map(() => 0), tc = t.map(() => 0), pc = q.map(() => 0);
	const up = (arr, i, v) => { if (v > arr[i]) arr[i] = v; };
	q.forEach((a, i) => { t.forEach((b, j) => { const c = wordCredit(a, b); up(qc, i, c); up(tc, j, c); }); p.forEach((b) => up(pc, i, 0.5 * wordCredit(a, b))); });
	for (let i = 0; i + 1 < q.length; i++) { const j2 = q[i] + q[i + 1]; t.forEach((b, j) => { const c = joinCredit(j2, b); if (c >= 0.9) { up(qc, i, c); up(qc, i + 1, c); up(tc, j, c); } }); } // spoken "build harness", title "buildharness"
	for (let j = 0; j + 1 < t.length; j++) { const j2 = t[j] + t[j + 1]; q.forEach((a, i) => { const c = joinCredit(a, j2); if (c >= 0.9) { up(qc, i, c); up(tc, j, c); up(tc, j + 1, c); } }); } // spoken "buildharness", title "build harness"
	const eff = q.map((_, i) => Math.max(qc[i], pc[i]));
	const sum = (xs, ws) => xs.reduce((s, x, i) => s + x * ws[i], 0), qw = q.map(weight), tw = t.map(weight);
	const qcov = sum(eff, qw) / qw.reduce((a, b) => a + b, 0), tcov = t.length ? sum(tc, tw) / tw.reduce((a, b) => a + b, 0) : 0;
	return { score: 0.8 * qcov + 0.2 * tcov, qcov, tcov, sure: qc.every((c) => c >= 0.88) };
}
// the weakest evidence still worth listing: most of what he said found (a hard "switch to" may be a bit off), else nothing
const HARD_MIN = 0.55, SOFT_MIN = 0.7;
// -> 0..1 how well `query` names this title (+ project, weaker); 0 = too little of it found
export function nameScore(query, title, project = '') { const m = nameMatch(query, title, project); return m.qcov >= 0.6 && m.score >= HARD_MIN ? m.score : 0; }
// -> { status: 'match', best } | { status: 'ambiguous', candidates } | { status: 'none' }; rows = [{id, title, project, pinned}] in list order
// (the main list: pinned first, then newest). Among near-tied chats exactly one pinned wins; recency (list position) only nudges the scores slightly; a clear winner just wins.
// `soft`: "go to X" / "open X" may be an ordinary sentence, so only a confident match (every word found nearly exactly) counts.
export function resolveChat(query, rows, { gap = 0.05, soft = false } = {}) {
	const n = Math.max(1, rows.length);
	const scored = rows.map((r, i) => ({ r, m: nameMatch(query, r.title, r.project), i }))
		.filter((x) => x.m.qcov >= 0.6 && x.m.score >= (soft ? SOFT_MIN : HARD_MIN) && (!soft || x.m.sure))
		.map((x) => ({ ...x, s: x.m.score + 0.02 * (1 - x.i / n) })).sort((a, b) => b.s - a.s);
	if (!scored.length) return { status: 'none' };
	const close = scored.filter((x) => scored[0].s - x.s < gap);
	if (close.length > 1) { const pins = close.filter((x) => x.r.pinned); if (pins.length === 1) return { status: 'match', best: pins[0].r }; }
	if (close.length > 1) return { status: 'ambiguous', candidates: close.slice(0, 3).map((x) => x.r) };
	return { status: 'match', best: scored[0].r };
}
// the same for folders ("new chat in walsh"): { status, best | candidates } over [{name, path}]
export function resolveProject(query, projects) {
	const r = resolveChat(query, projects.map((p) => ({ ...p, title: p.name, project: '' })));
	return r.status === 'match' ? { status: 'match', best: projects.find((p) => p.name === r.best.name) } : r.status === 'ambiguous' ? { status: 'ambiguous', candidates: r.candidates.map((c) => projects.find((p) => p.name === c.name)) } : r;
}
