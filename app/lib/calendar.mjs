// Schedules for build's own job runner (lib/jobs-builtin.mjs; packaging, 2026-11-30). No systemd in a container, so the
// calendar is computed here. Two syntaxes, so a cjob job.toml keeps working and cron users feel at home:
//
//   systemd OnCalendar (the subset people write):  [weekdays] [date] [time] [time zone]
//     shorthands  minutely hourly daily weekly monthly quarterly semiannually yearly annually
//     weekdays    Mon  Mon,Wed,Fri  Mon..Fri  Sat,Sun  (full names too)
//     date        *-*-*  2026-12-01  *-*-01  *-01,07-01  *-*-1..7  (two parts = month-day)
//     time        08:00  08:00:30  *:0/15  9..17:00  *:*:00   (omitted = 00:00:00)
//     each part   *  N  N,M  N..M  N/S  N..M/S  */S
//     time zone   a trailing IANA name (America/Los_Angeles) or UTC; else the server's local time
//   cron: five fields "min hour day-of-month month day-of-week" (*, N, N-M, lists, /S, names); day-of-month and
//     day-of-week both restricted = either matches (cron's rule)
//
// parse(expr) -> spec (throws a readable Error), next(spec, afterMs) -> the first time strictly after it (ms) or null,
// upcoming(expr, n, from) -> { expr, ok, normalized, at: [ms…], times: [string…], error }.
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DOW_LONG = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SHORT = {
	minutely: '*-*-* *:*:00', hourly: '*-*-* *:00:00', daily: '*-*-* 00:00:00', weekly: 'Mon *-*-* 00:00:00',
	monthly: '*-*-01 00:00:00', quarterly: '*-01,04,07,10-01 00:00:00', semiannually: '*-01,07-01 00:00:00',
	yearly: '*-01-01 00:00:00', annually: '*-01-01 00:00:00',
};
const bad = (msg) => { throw new Error(msg); };
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// one field ("*", "1,15", "1..5", "*/15", "0/20", "8..17/2") -> sorted numbers within [lo, hi]
function field(src, lo, hi, what, { names = null, sep = '..' } = {}) {
	const num = (t) => {
		const s = t.toLowerCase();
		if (names) { const i = names.findIndex((n) => n === s || n === s.slice(0, 3)); if (i >= 0 && /^[a-z]+$/.test(s)) return i + (names === MON ? 1 : 0); }
		if (!/^\d+$/.test(t)) bad(`bad ${what} "${t}"`);
		const n = Number(t); if (n < lo || n > hi) bad(`${what} ${n} is out of range (${lo}–${hi})`);
		return n;
	};
	const out = new Set();
	for (const part of String(src).split(',')) {
		if (!part) bad(`empty ${what}`);
		const [r, stepS] = part.split('/');
		if (part.split('/').length > 2) bad(`bad ${what} "${part}"`);
		const step = stepS == null ? 1 : Number(stepS);
		if (!Number.isInteger(step) || step < 1) bad(`bad step in ${what} "${part}"`);
		let a, b;
		if (r === '*') [a, b] = [lo, hi];
		else if (r.includes(sep)) { const [x, y] = r.split(sep); a = num(x); b = num(y); if (b < a) bad(`backwards range in ${what} "${part}"`); }
		else { a = num(r); b = stepS == null ? a : hi; }
		for (let v = a; v <= b; v += step) out.add(v);
	}
	return [...out].sort((x, y) => x - y);
}

function validZone(tz) { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } }

function parseCalendar(raw) {
	let toks = raw.trim().replace(/\s+/g, ' ').split(' ');
	let tz = null;
	const last = toks.at(-1);
	if (toks.length > 1 && (/^[A-Za-z_]+\/[A-Za-z_\/+-]+$/.test(last) || /^(UTC|GMT)$/i.test(last))) {
		tz = /^(UTC|GMT)$/i.test(last) ? 'UTC' : last;
		if (!validZone(tz)) bad(`unknown time zone "${last}"`);
		toks = toks.slice(0, -1);
	}
	if (toks.length === 1 && SHORT[toks[0].toLowerCase()]) toks = SHORT[toks[0].toLowerCase()].split(' ');
	let dow = range(0, 6), dowSet = false;
	if (toks.length && /^[A-Za-z]/.test(toks[0])) {
		const days = new Set();
		for (const part of toks[0].split(',')) {
			const [a, b] = part.split('..').map((x) => { const i = DOW.indexOf(x.toLowerCase().slice(0, 3)); if (i < 0 || !(DOW_LONG[i].startsWith(x.toLowerCase()) && x.length >= 3)) bad(`bad weekday "${x}"`); return i; });
			if (b == null) days.add(a); else { let d = a; for (let k = 0; k < 7; k++) { days.add(d); if (d === b) break; d = (d + 1) % 7; } }
		}
		dow = [...days].sort(); dowSet = true; toks = toks.slice(1);
	}
	let date = null, time = null;
	for (const t of toks) {
		if (t.includes(':')) { if (time) bad(`two times in "${raw}"`); time = t; }
		else if (t.includes('-')) { if (date) bad(`two dates in "${raw}"`); date = t; }
		else bad(`can't read "${t}" in "${raw}"`);
	}
	if (!date && !time && !dowSet) bad(`empty schedule "${raw}"`);
	const dp = (date || '*-*-*').split('-');
	if (dp.length === 2) dp.unshift('*');
	if (dp.length !== 3) bad(`bad date "${date}" (want YYYY-MM-DD, * allowed)`);
	const tp = (time || '00:00:00').split(':');
	if (tp.length === 2) tp.push('00');
	if (tp.length !== 3) bad(`bad time "${time}" (want HH:MM or HH:MM:SS)`);
	const year = dp[0] === '*' ? null : field(dp[0], 1970, 2200, 'year');
	return {
		kind: 'calendar', tz, dow, year,
		month: field(dp[1], 1, 12, 'month'), day: field(dp[2], 1, 31, 'day'),
		hour: field(tp[0], 0, 23, 'hour'), minute: field(tp[1], 0, 59, 'minute'), second: field(tp[2], 0, 59, 'second'),
		domOrDow: false,
	};
}

function parseCron(raw) {
	const f = raw.trim().split(/\s+/);
	const opts = { sep: '-' };
	const dom = field(f[2], 1, 31, 'day of month', opts), dowRaw = field(f[4].replace(/\b7\b/g, '0'), 0, 6, 'day of week', { ...opts, names: DOW });
	return {
		kind: 'cron', tz: null, year: null, second: [0],
		minute: field(f[0], 0, 59, 'minute', opts), hour: field(f[1], 0, 23, 'hour', opts),
		day: dom, month: field(f[3], 1, 12, 'month', { ...opts, names: MON }), dow: dowRaw,
		domOrDow: f[2] !== '*' && f[4] !== '*',
	};
}

export function isCron(expr) { return /^\s*([\w*,\/-]+\s+){4}[\w*,\/-]+\s*$/.test(String(expr)) && !/[:]/.test(expr) && !/\.\./.test(expr); }

export function parse(expr) {
	const s = String(expr ?? '').trim();
	if (!s) bad('empty schedule');
	if (s.length > 200) bad('schedule too long');
	return isCron(s) ? parseCron(s) : parseCalendar(s);
}

// wall-clock parts of an instant in a zone (null = the process's local time)
function partsAt(ms, tz) {
	if (!tz) { const d = new Date(ms); return { y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() }; }
	const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
	return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}
// a wall-clock time in a zone -> the instant, or null when it does not exist there (a DST gap)
function instant(y, mo, d, h, mi, s, tz) {
	if (!tz) { const t = new Date(y, mo - 1, d, h, mi, s).getTime(); const p = partsAt(t, null); return p.h === h && p.mi === mi && p.d === d ? t : null; }
	const guess = Date.UTC(y, mo - 1, d, h, mi, s);
	for (const t0 of [guess, guess - 3600e3, guess + 3600e3]) {
		const p = partsAt(t0, tz); const off = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - t0; const t = guess - off;
		const q = partsAt(t, tz);
		if (q.y === y && q.mo === mo && q.d === d && q.h === h && q.mi === mi && q.s === s) return t;
	}
	return null;
}

export function next(spec, afterMs, { horizonDays = 366 * 5 } = {}) {
	const from = Math.floor(afterMs / 1000) * 1000 + 1000; // strictly after, whole seconds
	const p0 = partsAt(from, spec.tz);
	const base = Date.UTC(p0.y, p0.mo - 1, p0.d);
	for (let k = 0; k <= horizonDays; k++) {
		const dd = new Date(base + k * 864e5), y = dd.getUTCFullYear(), mo = dd.getUTCMonth() + 1, d = dd.getUTCDate(), wd = dd.getUTCDay();
		if (spec.year && !spec.year.includes(y)) { if (y > spec.year.at(-1)) return null; continue; }
		if (!spec.month.includes(mo)) continue;
		const domOk = spec.day.includes(d), dowOk = spec.dow.includes(wd);
		if (spec.domOrDow ? !(domOk || dowOk) : !(domOk && dowOk)) continue;
		for (const h of spec.hour) {
			if (k === 0 && h < p0.h) continue;
			for (const mi of spec.minute) {
				if (k === 0 && h === p0.h && mi < p0.mi) continue;
				for (const s of spec.second) {
					if (k === 0 && h === p0.h && mi === p0.mi && s < p0.s) continue;
					const t = instant(y, mo, d, h, mi, s, spec.tz);
					if (t != null && t >= from) return t;
				}
			}
		}
	}
	return null;
}

const pad = (n) => String(n).padStart(2, '0');
function fmt(ms, tz) { const p = partsAt(ms, tz); const wd = DOW[new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay()]; return `${wd[0].toUpperCase()}${wd.slice(1)} ${p.y}-${pad(p.mo)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}${tz ? ' ' + tz : ''}`; }

export function upcoming(expr, n = 3, from = Date.now()) {
	try {
		const spec = parse(expr);
		const at = []; let t = from;
		for (let i = 0; i < n; i++) { t = next(spec, t); if (t == null) break; at.push(t); }
		return { expr, ok: true, normalized: spec.kind === 'cron' ? `cron: ${String(expr).trim()}` : String(expr).trim(), at, times: at.map((x) => fmt(x, spec.tz)), error: null };
	} catch (e) { return { expr, ok: false, normalized: null, at: [], times: [], error: e.message }; }
}
