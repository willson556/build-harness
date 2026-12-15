/* Markdown to words for the speech synthesizer (task board, 2026-12-13). public/js/speech-split.js decides WHAT is spoken; this decides
   HOW it is said. voice-core's Pocket TTS reads text raw, and a round trip through it (TTS, then Parakeet STT) showed what it does
   with markdown and symbols: "5-25ms" came back "five twenty five mems", "6:00 to 7:45" "six thousand forty five", "12/14–12/18"
   "1214 1218", "$10,163" lost its dollars, "1,050,000" became "one thousand fifty thousand", "SN 10000126" "one thousand one thousand
   six", "CANAPE-API-NOTES.md" "canop a pie notes mdi". So numbers are written out in words here, units, dates, times, money, ranges
   and versions are spelled the way they are said, IDs and hashes are read letter by letter, paths and links are never read (a file is
   named by its name), markdown, emoji and code are dropped, and a user-editable lexicon (DATA_DIR/voice-lexicon.json, Settings →
   Conversation → Pronunciations) says names the synthesizer gets wrong. Pure functions, no IO; the lexicon is passed in. */

/* ---------- numbers ---------- */
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', ' thousand', ' million', ' billion', ' trillion', ' quadrillion'];
function under1000(n) {
	const h = Math.floor(n / 100), r = n % 100, out = [];
	if (h) out.push(ONES[h] + ' hundred');
	if (r) out.push(r < 20 ? ONES[r] : TENS[Math.floor(r / 10)] + (r % 10 ? '-' + ONES[r % 10] : ''));
	return out.join(' ');
}
// "1234" → "one thousand two hundred thirty-four"; digits only (commas allowed); very long numbers are read digit by digit
export function cardinal(s) {
	const d = String(s).replace(/,/g, '').replace(/^0+(?=\d)/, '');
	if (!/^\d+$/.test(d)) return String(s);
	if (d.length > 18) return digits(d);
	if (/^0+$/.test(d)) return 'zero';
	const groups = []; for (let i = d.length; i > 0; i -= 3) groups.unshift(Number(d.slice(Math.max(0, i - 3), i)));
	const out = []; groups.forEach((g, i) => { if (g) out.push(under1000(g) + SCALES[groups.length - 1 - i]); });
	return out.join(' ');
}
export const digits = (s) => [...String(s)].map((c) => (/\d/.test(c) ? ONES[+c] : c)).join(' ');
// "3.25" → "three point two five"; "0.5" → "zero point five"
export function number(s) {
	const [i, f] = String(s).replace(/,/g, '').split('.');
	return cardinal(i || '0') + (f ? ' point ' + digits(f) : '');
}
const ORD_IRREG = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
export function ordinal(n) {
	const w = cardinal(n), m = /(\w+)$/.exec(w), last = m[1];
	const o = ORD_IRREG[last] || (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th');
	return w.slice(0, m.index) + o;
}
// a year as it is said: 2026 → "twenty twenty-six", 1905 → "nineteen oh five", 2000 → "two thousand"
function year(y) {
	const n = Number(y); if (n % 1000 < 10 && n >= 2000) return cardinal(y);
	const hi = Math.floor(n / 100), lo = n % 100;
	return cardinal(String(hi)) + ' ' + (lo === 0 ? 'hundred' : lo < 10 ? 'oh ' + ONES[lo] : cardinal(String(lo)));
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function time(h, m, ap) {
	const hh = cardinal(String(Number(h))), mm = Number(m);
	const ampm = ap ? ' ' + ap.replace(/\./g, '').toLowerCase().split('').join(' ') : '';
	if (mm === 0) return hh + (ampm || " o'clock");
	return hh + ' ' + (mm < 10 ? 'oh ' + ONES[mm] : cardinal(String(mm))) + ampm;
}

/* ---------- units, abbreviations, words said as words ---------- */
// [unit as written, singular, plural]; matched right after a number, case-sensitive
const UNITS = [
	['ms', 'millisecond'], ['µs', 'microsecond'], ['us', 'microsecond'], ['ns', 'nanosecond'], ['s', 'second'], ['sec', 'second'], ['secs', 'second'],
	['min', 'minute'], ['mins', 'minute'], ['h', 'hour'], ['hr', 'hour'], ['hrs', 'hour'],
	['kB', 'kilobyte'], ['KB', 'kilobyte'], ['MB', 'megabyte'], ['GB', 'gigabyte'], ['TB', 'terabyte'], ['KiB', 'kibibyte'], ['MiB', 'mebibyte'], ['GiB', 'gibibyte'], ['TiB', 'tebibyte'],
	['Mb', 'megabit'], ['Gb', 'gigabit'], ['Mbps', 'megabit per second', 'megabits per second'], ['Gbps', 'gigabit per second', 'gigabits per second'], ['kbps', 'kilobit per second', 'kilobits per second'],
	['V', 'volt'], ['mV', 'millivolt'], ['kV', 'kilovolt'], ['A', 'amp'], ['mA', 'milliamp'], ['kA', 'kiloamp'], ['W', 'watt'], ['mW', 'milliwatt'], ['kW', 'kilowatt'], ['MW', 'megawatt'], ['GW', 'gigawatt'],
	['Wh', 'watt hour'], ['kWh', 'kilowatt hour'], ['MWh', 'megawatt hour'], ['GWh', 'gigawatt hour'], ['Ah', 'amp hour'], ['mAh', 'milliamp hour'], ['VA', 'volt-amp'], ['kVA', 'kilovolt-amp'],
	['Hz', 'hertz', 'hertz'], ['kHz', 'kilohertz', 'kilohertz'], ['MHz', 'megahertz', 'megahertz'], ['GHz', 'gigahertz', 'gigahertz'],
	['Ω', 'ohm'], ['mΩ', 'milliohm'], ['kΩ', 'kilohm'], ['ohm', 'ohm'], ['mohm', 'milliohm'],
	['mm', 'millimeter'], ['cm', 'centimeter'], ['km', 'kilometer'], ['µm', 'micrometer'], ['um', 'micrometer'], ['nm', 'nanometer'],
	['kg', 'kilogram'], ['mg', 'milligram'], ['lb', 'pound'], ['lbs', 'pound'], ['oz', 'ounce'], ['ft', 'foot', 'feet'],
	['Nm', 'newton meter'], ['kN', 'kilonewton'], ['mph', 'mile per hour', 'miles per hour'], ['km/h', 'kilometer per hour', 'kilometers per hour'], ['rpm', 'R P M', 'R P M'], ['fps', 'frame per second', 'frames per second'],
	['psi', 'P S I', 'P S I'], ['dB', 'decibel'], ['°C', 'degree Celsius', 'degrees Celsius'], ['°F', 'degree Fahrenheit', 'degrees Fahrenheit'], ['C', 'degree Celsius', 'degrees Celsius', true], ['°', 'degree'],
	['pw', 'person-week'], ['pd', 'person-day'], ['pm', null], ['am', null],
].filter((u) => u[1]).map(([w, one, many, afterDegree]) => ({ w, one, many: many || one + 's', afterDegree }));
const UNIT_RE = new RegExp(String.raw`(^|[^\w.,])(-?\d[\d,]*(?:\.\d+)?)[  ]?(${UNITS.filter((u) => !u.afterDegree).map((u) => u.w.replace(/[/.]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|')})(?![\w°/-]|\.[A-Za-z])`, 'g');
const UNIT = new Map(UNITS.map((u) => [u.w, u]));

const ABBREV = [
	[/\be\.g\.,?/gi, 'for example,'], [/\bi\.e\.,?/gi, 'that is,'], [/\betc\.(?=\s+[a-z])/g, 'et cetera'], [/\betc\b\.?/g, 'et cetera.'],
	[/\bvs\b\.?/gi, 'versus'], [/\bapprox\b\.?/gi, 'about'], [/\bw\/o\b/gi, 'without'], [/(^|\s)w\/(?=\s)/gi, '$1with'], [/\baka\b/gi, 'also known as'],
	[/\bincl\b\.?/gi, 'including'], [/\bN\/A\b/g, 'not applicable'], [/\bTBD\b/g, 'to be decided'], [/\bTBA\b/g, 'to be announced'], [/\bw\.r\.t\.?/gi, 'with respect to'],
	[/(?<=\b(?:\d[\d.]*|a|one|two|three|four|five|six|seven|eight|nine|ten|half|a half|a third|a quarter)\s?)pw\b/gi, 'person-weeks'], [/\bthru\b/gi, 'through'], [/\bpls\b/gi, 'please'], [/\bmisc\b\.?/gi, 'miscellaneous'], [/\bdept\b\.?/gi, 'department'], [/\bqty\b\.?/gi, 'quantity'],
];
// all-capital words said as words, not letter by letter
const WORDS = new Set(['CAN', 'LAN', 'WAN', 'RAM', 'ROM', 'NAS', 'ASAP', 'NASA', 'SCUBA', 'LIDAR', 'RADAR', 'LASER', 'SONAR', 'GIF', 'PIN', 'SIM', 'CAD', 'JPEG', 'NATO', 'COVID', 'OK', 'NOT', 'AND', 'OR', 'ALL', 'NOW', 'NEW', 'ONLY', 'NO', 'YES', 'STOP', 'NOTE', 'WARNING', 'IMPORTANT', 'DONE', 'FAIL', 'PASS', 'OFF', 'ON', 'BUT', 'THE', 'IKEA', 'OSHA', 'WIFI', 'AIDS', 'UNESCO', 'ZIP', 'SWAT', 'POTS', 'MOSFET', 'CMOS', 'SCSI', 'DOS']);
// built-in pronunciations (the user's lexicon comes on top and wins)
export const DEFAULT_LEXICON = { Cat6A: 'Cat six A', Cat6: 'Cat six', Cat5e: 'Cat five E', README: 'read me', TODO: 'to do', iOS: 'i O S', macOS: 'mac O S', iPadOS: 'i pad O S', npm: 'N P M', JSON: 'jason', SQL: 'sequel', GitHub: 'GitHub', LiFePO4: 'lithium iron phosphate', NMC: 'N M C', 'CI/CD': 'C I C D', 'TCP/IP': 'T C P I P', 'I/O': 'I O', 'A/B': 'A B', 'R&D': 'R and D', 'Q&A': 'Q and A', 'P&L': 'P and L', 'Node.js': 'Node J S', '24/7': 'twenty-four seven' };

/* ---------- the lexicon ---------- */
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// { word: say } → a replacer; a word with any capital letter matches exactly, an all-lowercase one in any case
export function lexicon(entries = {}) {
	const all = { ...DEFAULT_LEXICON, ...entries };
	const keys = Object.keys(all).filter((k) => k.trim() && typeof all[k] === 'string').sort((a, b) => b.length - a.length);
	if (!keys.length) return Object.assign((s) => s, { has: () => false });
	const exact = keys.filter((k) => /[A-Z]/.test(k)), loose = keys.filter((k) => !/[A-Z]/.test(k));
	const lower = new Map(loose.map((k) => [k.toLowerCase(), all[k]]));
	const re1 = exact.length ? new RegExp(String.raw`(?<![\w-])(?:${exact.map(esc).join('|')})(?![\w-])`, 'g') : null;
	const re2 = loose.length ? new RegExp(String.raw`(?<![\w-])(?:${loose.map(esc).join('|')})(?![\w-])`, 'gi') : null;
	// keep: an array that collects the words said; the text gets a placeholder (restored by forSpeech at the end, so no later rule reads
	// "Cat 6 A" as six amps). Without it the words go straight in.
	const has = (w) => Object.hasOwn(all, w) || lower.has(w.toLowerCase());
	return Object.assign((s, keep) => {
		const put = (w) => (keep ? (keep.push(w), `\uE000${tag(keep.length - 1)}\uE001`) : w);
		if (re1) s = s.replace(re1, (m) => put(all[m]));
		if (re2) s = s.replace(re2, (m) => { const w = lower.get(m.toLowerCase()); return w == null ? m : put(w); });
		return s;
	}, { has });
}
const tag = (i) => 'zz' + i.toString(26).split('').map((c) => String.fromCharCode(97 + parseInt(c, 26))).join('');
// the editable text form, one "word = how to say it" per line (Settings); lines that do not parse are skipped
export function parseLexicon(text) {
	const out = {};
	for (const line of String(text || '').split('\n')) { const m = /^\s*([^=#\s][^=]*?)\s*=\s*(.+?)\s*$/.exec(line); if (m && m[1].length <= 60 && m[2].length <= 120) out[m[1]] = m[2]; }
	return out;
}

/* ---------- names of things that are not read out ---------- */
const PATH_ = /(?<![\w])(?:~|\.{1,2})?\/[\w.@+-]+(?:\/[\w.@+-]*)*|(?<![\w/])(?=[\w.@+/-]*[A-Za-z])[\w.@+-]+(?:\/[\w.@+-]+){2,}\/?|(?<![\w/])[\w.@+-]+(?:\/[\w.@+-]+)+\.[A-Za-z0-9]{1,6}\b/g;
const FILE_ = /(?<![\w/.-])[\w][\w+-]*(?:\.[\w-]+)*\.(?:md|mjs|cjs|js|ts|tsx|jsx|json|jsonl|py|sh|swift|pdf|png|jpe?g|gif|svg|webp|html?|css|csv|tsv|xlsx?|docx?|pptx?|txt|log|yaml|yml|toml|ini|conf|service|zip|tar|gz|mp3|mp4|wav|mov|stl|step|stp|obj|glb|3mf|iges?|dbc|a2l|kcd|sym|arxml|c|h|cpp|hpp|rs|go|java|kt|rb|sql|ipynb|xml|plist|env|lock)(?![\w-])/gi;
const GENERIC = new Set(['index', 'readme', 'main', 'default', 'run', 'app', 'init', '__init__', 'mod', 'lib']);
const LINE = String.raw`(?::\d+(?:[-:]\d+)?)?`;
const PATH = new RegExp(PATH_.source.replace(/\|/g, LINE + '|') + LINE, 'g'), FILE = new RegExp(FILE_.source + LINE, 'gi');
// a file or folder named by what it is called: "/mnt/x/Q3 Report.pdf" → "Q3 Report", "pages/build-guide/index.html" → "build guide"
export function fileName(p) {
	const parts = String(p).replace(/:\d+(?::\d+)?$/, '').replace(/\/+$/, '').split('/').filter(Boolean);
	let base = parts.pop() || ''; const noExt = base.replace(/\.[A-Za-z0-9]{1,6}$/, '');
	if (GENERIC.has(noExt.toLowerCase()) && parts.length) base = parts.pop(); else base = noExt;
	if (base === '~' || !base) return 'your home folder';
	// FILE-NAME-IN-CAPS: long capital words said as words (CANAPE API NOTES → canape A P I notes)
	return base.replace(/[_.-]+/g, ' ').replace(/\b[A-Z]{4,}\b/g, (w) => (WORDS.has(w) ? w : w.toLowerCase())).trim();
}
const isPath = (s) => /^(?:~\/|\/|\.{1,2}\/)/.test(s) || /^[\w.@+-]+(?:\/[\w.@+-]+){2,}\/?$/.test(s) || /^[\w.@+-]+(?:\/[\w.@+ -]+)+\.[A-Za-z0-9]{1,6}$/.test(s) || new RegExp('^' + FILE.source + '$', 'i').test(s);

/* ---------- the main entry ---------- */
// One spoken piece (a sentence or list item, in markdown) as words for the synthesizer. `lex`: lexicon() result (or nothing).
export function forSpeech(md, lex = CURRENT) {
	let s = String(md || '');
	s = s.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '\n'); // code blocks are shown, never spoken
	s = s.replace(/<details\b[\s\S]*?(?:<\/details>|$)/gi, ' ').replace(/<\s*\/?\s*(?:spoken|speak|say|voice|display|shown?|screen)\s*>/gi, ' ').replace(/<\/?[a-z][^>\n]*>/gi, ' ');
	s = s.split('\n').map((line) => {
		line = line.replace(/^ {0,3}(?:>\s?)+/, ''); // a quote is read as it is
		if (/^ {0,3}\|.*\|\s*$|^ {0,3}\|?\s*:?-{3,}:?\s*\|/.test(line)) return ''; // a table is never read out
		if (/^ {0,3}(?:(?:[-*_][ \t]*){3,}|(?:[—–][ \t]*){2,})(?:[\s(\[].*)?$/.test(line) && !/\w{4,}.*\w{4,}/.test(line.replace(/^[-*_—– \t]+/, ''))) return '';
		let l = line;
		const h = /^ {0,3}#{1,6}\s+(.*)$/.exec(l); if (h) l = h[1].replace(/[:.]?\s*$/, '.');
		const li = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+(.*)$/.exec(l); if (li) { l = li[1]; if (!/[.!?:;…]["')\]*_]*\s*$/.test(l)) l = l.replace(/\s*$/, '.'); }
		return l;
	}).reduce((acc, l) => (!acc ? l : !l.trim() ? acc : acc + (/[.!?…,;:]["')\]*_`]*\s*$/.test(acc) || !/^\s*[*_`"'(]*[A-Z]/.test(l) ? ' ' : '. ') + l), ''); // a line with no end before a new capitalised line ends a sentence
	// links and pictures
	s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
	s = s.replace(/\[([^\]]*)\]\(<?([^)>]*)>?\)/g, (m, text, url) => (!text.trim() || text.trim() === url.trim() || /^https?:|^[/~]/.test(text.trim()) ? (/^https?:/.test(url) ? 'the link' : fileName(url)) : text));
	s = s.replace(/<?https?:\/\/[^\s)>\]]*[^\s)>\].,;:!?'"]>?/g, 'the link');
	// inline code: a path is named, anything else is said as words
	s = s.replace(/`([^`\n]+)`/g, (m, c) => ' ' + codeWords(c.trim()) + ' ');
	if (typeof lex !== 'function') lex = CURRENT; // called as .map(forSpeech): the index is not a lexicon
	s = s.replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, (m) => email(m));
	s = s.replace(PATH, (m) => { const t = /[.,;:!?]+$/.exec(m)?.[0] || ''; return ' ' + fileName(m.slice(0, m.length - t.length)) + t + ' '; }).replace(FILE, (m) => (lex.has?.(m) ? m : fileName(m)));
	s = s.replace(/\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|click|ai|co|us|uk|edu|gov)\b/gi, (m) => m.split('.').join(' dot '));
	const keep = []; s = lex(s, keep);
	// emphasis, emoji, leftover markdown
	s = s.replace(/\*\*|__|~~/g, '').replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2').replace(/(?<=\w)_(?=\w)/g, ' ').replace(/[*_]/g, '');
	s = s.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]️?(?:‍[\p{Extended_Pictographic}]️?)*/gu, '').replace(/[️‍]/g, '');
	for (const [re, w] of ABBREV) s = s.replace(re, w);
	s = symbols(s);
	s = numbers(s);
	s = s.replace(/\uE000(zz[a-z]+)\uE001/g, (m, t) => keep[[...t.slice(2)].reduce((n, c) => n * 26 + c.charCodeAt(0) - 97, 0)] ?? '');
	return tidy(s);
}
// a spoken piece of a reply ends as a sentence (it may be joined to the next in the record, a push or the Shortcut's answer)
export const asSentence = (s) => (s && !/[.!?…,;:]$/.test(s) ? s + '.' : s);
const DEFAULT_LEX = lexicon();
let CURRENT = DEFAULT_LEX;
// his entries (lib/voice.mjs keeps them in voice.json and sets them at start and on every change)
export function setLexicon(entries) { CURRENT = lexicon(entries || {}); }

function codeWords(c) {
	if (/^https?:\/\//.test(c)) return 'the link';
	if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(c)) return email(c);
	const p = c.replace(/:\d+(?::\d+)?$/, '');
	if (isPath(p) || /\//.test(p) && !/\s/.test(p)) return fileName(p);
	// an identifier: camelCase and snake_case as separate words, option dashes dropped
	return c.replace(/^--?/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_]+/g, ' ').replace(/\(\)/g, '').replace(/[=]/g, ' equals ').replace(/[{}[\]<>;$\\|]/g, ' ');
}
const email = (m) => { const [u, d] = m.split('@'); return u.replace(/[._]/g, ' dot ').replace(/-/g, ' dash ') + ' at ' + d.split('.').join(' dot '); };

function symbols(s) {
	return s
		.replace(/(\d)\s*(?:->|→|⟶|=>|⇒)\s*(?=\d)/g, '$1 to ').replace(/\s*(?:->|→|⟶|=>|⇒)\s*/g, ', so ').replace(/\s*(?:<-|←)\s*/g, ' from ').replace(/\s*↔\s*/g, ' and ')
		.replace(/±\s*/g, 'plus or minus ').replace(/(^|\s)~\s*(?=\d)/g, '$1about ').replace(/≈\s*/g, 'about ')
		.replace(/(^|\s)(?:≥|>=)\s*(?=\d)/g, '$1at least ').replace(/(^|\s)(?:≤|<=)\s*(?=\d)/g, '$1at most ').replace(/(^|\s)>\s*(?=\d)/g, '$1more than ').replace(/(^|\s)<\s*(?=\d)/g, '$1less than ')
		.replace(/(\d)\s*\+(?=[\s.,;:)]|$)/g, '$1 plus').replace(/\s+&\s+/g, ' and ').replace(/(?<=\w)&(?=\w)/g, ' and ')
		.replace(/(^|\s)#(?=\d)/g, '$1number ').replace(/#/g, '').replace(/\band\/or\b/gi, 'and or').replace(/(?<=[A-Za-z])\/(?=[A-Za-z])/g, ' ')
		.replace(/(?<![=!<>])\s?=\s?(?![=])/g, ' equals ').replace(/(^|\s)@(?=\w)/g, '$1at ').replace(/\|/g, ' ')
		.replace(/[“”"«»„]/g, '').replace(/(^|[\s(\[])['‘]([^'‘’\n]{1,80})['’](?=[\s.,;:!?)\]]|$)/g, '$1$2')
		.replace(/\s*\(\s*/g, ', ').replace(/\s*\)\s*(?=[.,;:!?])/g, '').replace(/\s*\)\s*/g, ', ').replace(/\s*\[\s*/g, ', ').replace(/\s*\]\s*/g, ', ')
		.replace(/\s+[—–]\s+|\s*—\s*|\s+-\s+/g, ', ');
}

function numbers(s) {
	const M = (m) => MONTHS[Number(m) - 1];
	s = s
		// dates: 2026-12-11, 12/14–12/18, 12/11/2026, 12/11
		.replace(/\b(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g, (x, y, m, d) => `${M(m)} ${ordinal(d)}, ${year(y)}`)
		.replace(/\b(1[0-2]|0?[1-9])\/(3[01]|[12]\d|0?[1-9])\s*(?:[-–—]|\bto\b|\bthrough\b)\s*(1[0-2]|0?[1-9])\/(3[01]|[12]\d|0?[1-9])\b(?!\/)/g, (x, m1, d1, m2, d2) => `${M(m1)} ${ordinal(d1)} to ${m1 === m2 ? '' : M(m2) + ' '}${ordinal(d2)}`)
		.replace(/\b(1[0-2]|0?[1-9])\/(3[01]|[12]\d|0?[1-9])\/(\d{4}|\d{2})\b/g, (x, m, d, y) => `${M(m)} ${ordinal(d)}, ${year(y.length === 2 ? '20' + y : y)}`)
		.replace(/(\b(?:rated|scored?|got|passed|failed|graded)\s+)?(?<![\w/.])(\d{1,2})\/(\d{1,2})(?![\w/]|\.\d)(?=(\s+[A-Za-z]+)?)/gi, (x, cue, a, b, next) => { const f = FRACTIONS[`${a}/${b}`]; if (f && !cue) return f; /* a score or a count ("7/10 tests", "rated 4/5") is "out of"; a month and day otherwise */ if (cue || (next && /^\s+[a-z]+s$/.test(next) && !/^\s+(?:is|was|has|does|as|this|its|his|hers|plus|minus|less|across|towards|afterwards)$/.test(next) && Number(a) <= Number(b))) return `${cue || ''}${cardinal(a)} out of ${cardinal(b)}`; return Number(a) >= 1 && Number(a) <= 12 && Number(b) >= 1 && Number(b) <= 31 ? `${M(a)} ${ordinal(b)}` : `${cardinal(a)} out of ${cardinal(b)}`; })
		// times: 6:00, 7:45 pm, 10am; a range of them
		.replace(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?:\s*(a\.?m\.?|p\.?m\.?)(?![\w]))?/gi, (x, h, m, ap) => time(h, m, ap))
		.replace(/\b(1[0-2]|[1-9])\s?(am|pm|a\.m\.|p\.m\.)(?![\w])/gi, (x, h, ap) => cardinal(h) + ' ' + ap.replace(/\./g, '').toLowerCase().split('').join(' '))
		.replace(/(?<![\w:.])(\d+):(\d+)(?![\w:.])/g, (x, a, b) => `${cardinal(a)} to ${cardinal(b)}`) // a ratio: 16:9 (times are done)
		// money: $10,163, $2.5M, $25k, €40
		.replace(/([$€£])\s?(\d[\d,]*)(?:\.(\d{1,2}))?(?:\s?(k|K|M|MM|B|bn|million|billion|thousand|trillion)\b)?(?:\s?[-–]\s?[$€£]?(\d[\d,]*(?:\.\d+)?)\s?(k|K|M|B|bn|million|billion|thousand)?\b)?/g, money)
		// a negative number
		.replace(/(^|[\s(,:])[-−](?=\d)/g, '$1minus ')
		// ranges between numbers: 5-25ms, 10–20%, 3-4 weeks
		.replace(/(?<![\w.,/-])(\d[\d,]*(?:\.\d+)?)\s?[-–—]\s?(\d[\d,]*(?:\.\d+)?)(?![\d/])/g, '$1 to $2')
		// 2.5M, 25k, 3B after a number (money already done)
		.replace(/(?<![\w.])(\d[\d,]*(?:\.\d+)?)(k|K|M|MM|B|bn)(?![\w])/g, (x, n, m) => number(n) + ' ' + MAG[m])
		// percent, multipliers, versions, ordinals
		.replace(/(\d[\d,]*(?:\.\d+)?)\s?%/g, (x, n) => number(n) + ' percent')
		.replace(/(\d[\d,]*(?:\.\d+)?)\s?[x×]\s?(\d[\d,]*(?:\.\d+)?)(?![\w])/g, (x, a, b) => `${number(a)} by ${number(b)}`)
		.replace(/(\d[\d,]*(?:\.\d+)?)\s?[x×](?![\w])/g, (x, n) => number(n) + ' times')
		.replace(/\b[vV](\d+(?:\.\d+)+)\b/g, (x, v) => 'version ' + v.split('.').map(cardinal).join(' point '))
		.replace(/(?<![\w.])(\d+\.\d+\.\d+(?:\.\d+)*)(?![\w.]*\d)/g, (x, v) => v.split('.').map(cardinal).join(' point '))
		.replace(/\b(\d+)(st|nd|rd|th)\b/g, (x, n) => ordinal(n))
		.replace(/(?:(?<=\bthe\s)['’]?(\d0)s|['’](\d0)s|(?<![\w.,'])((?:1[89]|20)\d0)s)\b/g, (x, d1, d2, d3) => decade(d1 || d2 || d3)) // decades: the 1990s, the '80s; a bare 30s is seconds
		// units after a number: 48 V, 100 A, 25ms, 2.4 GHz, 20 °C
		.replace(UNIT_RE, (x, pre, n, u) => pre + n + ' ' + unitWord(u, n))
		.replace(/(\d)\s?°\s?([CF])\b/g, (x, n, u) => `${n} ${unitWord('°' + u, n)}`);
	// commit hashes and other hex ids: the first four characters, spelled
	s = s.replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, (h) => spell(h.slice(0, 4)));
	// serial and part numbers after a cue word, and numbers with a leading zero: digit by digit
	s = s.replace(/\b(SN|S\/N|serial(?: number)?|ID|PN|P\/N|part(?: number)?|order|ticket|PO|invoice|account|number|no\.)(:?\s*#?\s*)(\d{5,})\b/gi, (x, w, sp, d) => `${w} ${digits(d)}`)
		.replace(/(?<![\w.,])0\d+(?![\w.,]*\d)/g, (d) => digits(d));
	// ids that mix letters and digits: U7, BMS2000, B2KP-1200, vm100, A2Ls, THMM71992
	s = s.replace(/(?<![\w])(?=[\w-]*[A-Za-z])(?=[\w-]*\d)[A-Za-z\d]+(?:-[A-Za-z\d]+)*(?![\w])/g, idWords);
	// acronyms said letter by letter: DBC, BMS, PRs
	s = s.replace(/\b([A-Z]{2,6})(s?)\b/g, (x, a, pl) => (WORDS.has(a) ? x : spell(a) + (pl ? "'s" : '')));
	// whatever numbers are left
	// a four-digit number from 1900 to 2099 is read as a year ("Taxes 2026", "in 2019"); a count that size reads fine that way too
	s = s.replace(/(?<![\w.,$€£-])((?:19|20)\d\d)(?![\w.,]*\d)(?!\s?%)/g, (x, y) => year(y));
	s = s.replace(/(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?![\d])/g, (x, i, f) => cardinal(i) + (f ? ' point ' + digits(f) : ''));
	return s;
}
const decade = (d) => (d.length === 4 ? year(d) : cardinal(d)).replace(/y$/, 'ie') + 's';
const FRACTIONS = { '1/2': 'a half', '1/3': 'a third', '2/3': 'two thirds', '1/4': 'a quarter', '3/4': 'three quarters' };
function unitWord(u, n) { const x = UNIT.get(u); if (!x) return u; return Number(String(n).replace(/,/g, '')) === 1 ? x.one : x.many; }
const MAG = { k: 'thousand', K: 'thousand', thousand: 'thousand', M: 'million', MM: 'million', million: 'million', B: 'billion', bn: 'billion', billion: 'billion', trillion: 'trillion' };
const CUR = { $: ['dollar', 'dollars', 'cent', 'cents'], '€': ['euro', 'euros', 'cent', 'cents'], '£': ['pound', 'pounds', 'penny', 'pence'] };
function money(x, c, i, f, mag, i2, mag2) {
	const [one, many, sub1, subs] = CUR[c];
	const amount = (whole, frac, m) => (m ? number(whole + (frac ? '.' + frac : '')) + ' ' + MAG[m] : cardinal(whole));
	if (i2) return `${amount(i, f, mag || mag2)} to ${amount(i2.split('.')[0], i2.split('.')[1], mag2)} ${many}`;
	if (mag) return `${amount(i, f, mag)} ${many}`;
	const whole = cardinal(i), unit = i.replace(/,/g, '') === '1' ? one : many;
	return f && Number(f) ? `${whole} ${unit} and ${cardinal(String(Number(f.padEnd(2, '0'))))} ${Number(f.padEnd(2, '0')) === 1 ? sub1 : subs}` : `${whole} ${unit}`;
}
const spell = (s) => [...s].map((c) => (/\d/.test(c) ? ONES[+c] : c.toUpperCase())).join(' ');
function idWords(tok) {
	return tok.split('-').map((part) => (part.match(/[A-Za-z]+|\d+/g) || []).map((r) => {
		if (WORDS.has(r)) return r;
		if (/\d/.test(r)) return r.length >= 5 || (r.length > 1 && r[0] === '0') ? digits(r) : cardinal(r);
		if ((r.length >= 4 && /[a-z]/.test(r) && /[aeiouy]/i.test(r)) || (r === part && /^[a-z]{2,}$/.test(r) && /[aeiouy]/.test(r))) return r; // a word: "build" in build2, "bit" in 8-bit
		if (/^[A-Z]+s$/.test(r) && r.length >= 2) return spell(r.slice(0, -1)) + "'s";
		return spell(r);
	}).join(' ')).join(' ');
}
function tidy(s) {
	return s.replace(/\s+/g, ' ').replace(/\s+([.,;:!?…])/g, '$1').replace(/([,;:])(?:\s*[,;:])+/g, '$1').replace(/([.!?…])\s*[,;:]+/g, '$1').replace(/^[\s,;:.]+/, '').replace(/\.{3,}/g, '…').replace(/\.{2}/g, '.').trim();
}

// The shown-only part read out on request ("read me the details"): lists item by item, a table row by row (header: value), a code
// block named, not read; then forSpeech as usual.
export function detailsForSpeech(md, lex = CURRENT, { maxRows = 20 } = {}) {
	const lines = String(md || '').replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '\nThere is a code block here.\n').split('\n');
	const out = []; let head = null, rows = 0;
	for (const line of lines) {
		if (/^ {0,3}\|.*\|\s*$/.test(line)) {
			if (/^ {0,3}\|?\s*:?-{3,}/.test(line)) continue;
			const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
			if (!head) { head = cells; continue; }
			if (++rows > maxRows) { if (rows === maxRows + 1) out.push('The table goes on in the chat.'); continue; }
			out.push(cells.map((c, i) => (head[i] && i ? `${head[i]}: ${c}` : c)).filter((x) => x.replace(/[:\s]/g, '')).join(', ') + '.');
			continue;
		}
		head = null; rows = 0; out.push(line);
	}
	return forSpeech(out.join('\n'), lex);
}
