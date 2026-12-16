// The pace tick's math and words (js/usage-pace.js; Ben 2026-12-10). Pure: no DOM, the clock passed in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { pace, dur, when, tipLines, windowOf, H, DAY, SESSION_MS, WEEK_MS } = await import('../public/js/usage-pace.js');

const T = Date.parse('2026-12-10T18:00:00Z');

test('elapsed is (now - last reset) / (next reset - last reset), last reset = next reset - window', () => {
	const p = pace({ percent: 30, resetsAt: T + 2 * H, windowMs: SESSION_MS }, T); // 3 of 5 hours gone
	assert.equal(p.start, T - 3 * H); assert.equal(p.reset, T + 2 * H);
	assert.equal(p.elapsed, 60); assert.equal(p.sinceMs, 3 * H); assert.equal(p.untilMs, 2 * H);
	assert.equal(p.diff, -30); assert.equal(p.verdict, 'under'); assert.equal(p.projected, 50); assert.equal(p.hitAt, null);
	const w = pace({ percent: 62, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T); // half the week gone
	assert.equal(w.elapsed, 50); assert.equal(w.diff, 12); assert.equal(w.verdict, 'ahead'); assert.equal(w.projected, 124);
	assert.equal(w.hitAt, Math.round(w.start + (100 / 62) * 3.5 * DAY)); assert.ok(w.hitAt < w.reset);
});

test('boundaries: at the reset start 0 %, just before the reset ~100 %, clamps, on pace within 2 pts', () => {
	const s = pace({ percent: 0, resetsAt: T + WEEK_MS, windowMs: WEEK_MS }, T);
	assert.equal(s.elapsed, 0); assert.equal(s.projected, null, 'too early for an estimate'); assert.equal(s.verdict, 'on');
	const e = pace({ percent: 99, resetsAt: T + 1, windowMs: WEEK_MS }, T);
	assert.ok(e.elapsed > 99.99 && e.elapsed <= 100); assert.equal(e.verdict, 'on');
	// a reset more than a window away (a clock off, a stray value): 0 %, never negative
	assert.equal(pace({ percent: 10, resetsAt: T + 9 * DAY, windowMs: WEEK_MS }, T).elapsed, 0);
	// used above 100 (overage) or below 0 is clamped
	assert.equal(pace({ percent: 140, resetsAt: T + DAY, windowMs: WEEK_MS }, T).used, 100);
	assert.equal(pace({ percent: -5, resetsAt: T + DAY, windowMs: WEEK_MS }, T).used, 0);
	assert.equal(pace({ percent: 48, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T).verdict, 'on');
	assert.equal(pace({ percent: 50, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T).verdict, 'on', 'exactly on the line: 100 % at reset');
	// within 2 pts but heading over the limit: ahead, never "on pace" above a limit warning (17 % used at 15 % gone, seen live 12-10)
	const a = pace({ percent: 52, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T); assert.equal(a.verdict, 'ahead'); assert.equal(a.diff, 2);
	// a gap that rounds to 0 but heads over the limit (16 % at 15.6 % gone): slightly ahead, never on pace
	const sl = pace({ percent: 50, resetsAt: T + 0.504 * WEEK_MS, windowMs: WEEK_MS }, T);
	assert.equal(sl.diff, 0); assert.equal(sl.verdict, 'ahead'); assert.equal(tipLines(sl, { label: 'Current week' })[2].text, 'Slightly ahead of pace');
	// exactly on the line: on pace, about 100 % at reset, no limit time
	const ex = pace({ percent: 50, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T); assert.equal(ex.hitAt, null); assert.equal(ex.projected, 100);
	assert.equal(tipLines(pace({ percent: 51, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T), { label: 'Current week' })[2].text, 'Ahead of pace by 1 pt');
	assert.equal(pace({ percent: 53, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T).verdict, 'ahead');
	assert.equal(pace({ percent: 47, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T).verdict, 'under');
	// 0 % used later in the window: an estimate of 0, no limit time
	const z = pace({ percent: 0, resetsAt: T + DAY, windowMs: WEEK_MS }, T); assert.equal(z.projected, 0); assert.equal(z.hitAt, null);
});

test('at the limit: no estimate in the past, it says the limit is reached', () => {
	const p = pace({ percent: 100, resetsAt: T + DAY, windowMs: WEEK_MS }, T);
	assert.equal(p.reached, true); assert.equal(p.hitAt, null);
	assert.equal(tipLines(p, { label: 'Current week' }, { locale: 'en-US', tz: 'UTC' }).at(-1).text, 'Limit reached; it frees up at the reset.');
	const q = pace({ percent: 99, resetsAt: T + DAY, windowMs: WEEK_MS }, T); assert.equal(q.reached, false); assert.ok(q.hitAt > T);
});

test('no reset time or no window: nothing to place', () => {
	assert.equal(pace({ percent: 40, resetsAt: null, windowMs: WEEK_MS }, T), null);
	assert.equal(pace({ percent: 40, resetsAt: 0, windowMs: WEEK_MS }, T), null);
	assert.equal(pace({ percent: 40, resetsAt: 'soon', windowMs: WEEK_MS }, T), null);
	assert.equal(pace({ percent: 40, resetsAt: T + H, label: 'Something else' }, T), null);
	assert.equal(pace(undefined, T), null);
});

test('the window length comes from the server, else from the label', () => {
	assert.equal(windowOf({ windowMs: 123 }), 123);
	assert.equal(windowOf({ label: 'Current session' }), SESSION_MS);
	assert.equal(windowOf({ label: 'Current week (all models)' }), WEEK_MS);
	assert.equal(windowOf({ label: 'Current week (Fable)' }), WEEK_MS);
	assert.equal(pace({ percent: 10, resetsAt: T + H, label: 'Current session' }, T).elapsed, 80);
});

test('a reset that passes while the page is open rolls the window forward, used unknown', () => {
	const p = pace({ percent: 80, resetsAt: T - 30 * 60_000, windowMs: SESSION_MS }, T);
	assert.equal(p.rolled, true); assert.equal(p.start, T - 30 * 60_000); assert.equal(p.reset, T - 30 * 60_000 + SESSION_MS);
	assert.equal(p.elapsed, 10); assert.equal(p.used, null); assert.equal(p.verdict, 'unknown');
	assert.equal(pace({ percent: 80, resetsAt: T, windowMs: SESSION_MS }, T).elapsed, 0, 'exactly at the reset: a new window');
	const two = pace({ percent: 1, resetsAt: T - SESSION_MS - H, windowMs: SESSION_MS }, T); // two resets passed
	assert.equal(two.reset, T - SESSION_MS - H + 2 * SESSION_MS); assert.equal(two.elapsed, 20);
	assert.match(tipLines(p, { label: 'Current session' }).map((l) => l.text).join('\n'), /just reset/);
});

test('a week across a daylight-saving change is 168 real hours; the local clock times move', () => {
	// US clocks went back on Sun 2026-11-01. A week resetting Wed 2026-11-04 23:00 UTC (3:00 PM PST) began Wed 2026-10-28 23:00 UTC (4:00 PM PDT).
	const reset = Date.parse('2026-11-04T23:00:00Z'), mid = reset - 84 * H;
	const p = pace({ percent: 50, resetsAt: reset, windowMs: WEEK_MS }, mid);
	assert.equal(p.start, Date.parse('2026-10-28T23:00:00Z'));
	assert.equal(p.elapsed, 50); assert.equal(p.verdict, 'on');
	const opts = { locale: 'en-US', tz: 'America/Los_Angeles' };
	assert.equal(when(p.start, mid, opts), 'Wed, Oct 28, 4:00 PM');
	assert.equal(when(p.reset, mid, opts), 'Wed, Nov 4, 3:00 PM');
	// the same instants in a zone without DST read the same wall time at both ends
	assert.equal(when(p.start, mid, { locale: 'en-US', tz: 'UTC' }), 'Wed, Oct 28, 11:00 PM');
	assert.equal(when(p.reset, mid, { locale: 'en-US', tz: 'UTC' }), 'Wed, Nov 4, 11:00 PM');
	// spring forward (Europe, Sun 2026-03-29): still 168 h, half way at 84 h
	const r2 = Date.parse('2026-04-01T10:00:00Z');
	assert.equal(pace({ percent: 10, resetsAt: r2, windowMs: WEEK_MS }, r2 - 84 * H).elapsed, 50);
	assert.equal(when(r2 - WEEK_MS, r2 - 84 * H, { locale: 'en-GB', tz: 'Europe/London' }), 'Wed 25 Mar, 10:00');
	assert.equal(when(r2, r2 - 84 * H, { locale: 'en-GB', tz: 'Europe/London' }), 'Wed 1 Apr, 11:00');
});

test('"today" is decided in the viewer\'s zone', () => {
	const now = Date.parse('2026-12-11T06:00:00Z'); // Thu 10 PM in Los Angeles, Fri 6 AM UTC
	assert.equal(when(Date.parse('2026-12-11T07:30:00Z'), now, { locale: 'en-US', tz: 'America/Los_Angeles' }), 'today 11:30 PM');
	assert.equal(when(Date.parse('2026-12-11T07:30:00Z'), now, { locale: 'en-US', tz: 'UTC' }), 'today 7:30 AM');
	assert.equal(when(Date.parse('2026-12-10T23:00:00Z'), now, { locale: 'en-US', tz: 'UTC' }), 'Thu, Dec 10, 11:00 PM');
});

test('clock times round to the nearest minute', () => {
	assert.equal(when(Date.parse('2026-12-16T20:59:59.605Z'), T, { locale: 'en-US', tz: 'UTC' }), 'Wed, Dec 16, 9:00 PM');
});

test('durations', () => {
	assert.equal(dur(0), 'under a minute'); assert.equal(dur(59_999), 'under a minute');
	assert.equal(dur(35 * 60_000), '35m'); assert.equal(dur(4 * H + 12 * 60_000), '4h 12m'); assert.equal(dur(2 * H), '2h');
	assert.equal(dur(3 * DAY + 4 * H + 59 * 60_000), '3d 4h'); assert.equal(dur(2 * DAY), '2d'); assert.equal(dur(-5), 'under a minute');
});

test('tooltip lines: used, elapsed, verdict, since / until with clock times, estimate', () => {
	const opts = { locale: 'en-US', tz: 'UTC' };
	const p = pace({ percent: 62, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T);
	const lines = tipLines(p, { label: 'Current week (all models)', account: 'work' }, opts).map((l) => l.text);
	assert.deepEqual(lines, ['Week (all models) · work', 'Used 62% · 50% of the window gone', 'Ahead of pace by 12 pts · amber',
		'Since reset 3d 12h (Mon, Dec 7, 6:00 AM)', 'Resets in 3d 12h (Mon, Dec 14, 6:00 AM)', 'Estimate: at this rate the limit is reached Sat, Dec 12, 9:29 PM.']);
	const u = tipLines(pace({ percent: 20, resetsAt: T + 2 * H, windowMs: SESSION_MS }, T), { label: 'Current session' }, opts).map((l) => l.text);
	assert.equal(u[0], 'Session'); assert.equal(u[2], 'Under pace by 40 pts'); assert.equal(u[4], 'Resets in 2h (today 8:00 PM)'); assert.equal(u[5], 'Estimate: about 33% at reset at this rate.');
	assert.equal(tipLines(pace({ percent: 1, resetsAt: T + WEEK_MS - H, windowMs: WEEK_MS }, T), { label: 'Current week' }, opts).at(-1).text, 'Too early in the window to estimate.');
	const none = tipLines(null, { label: 'Current week (all models)', percent: 40 }).map((l) => l.text);
	assert.deepEqual(none, ['Week (all models)', 'Used 40%', 'No reset time known, so no pace mark.']);
});

/* ----- pace colours (heat; Ben 2026-12-11) ----- */
const { heat, heatOf, HEAT } = await import('../public/js/usage-pace.js');
// a bar half way through a week (full weight) with `used` %: its heat
const half = (used) => heat(pace({ percent: used, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T));

test('heat: the gap in points picks the band; boundaries are inclusive on the calm side', () => {
	assert.deepEqual(HEAT, { calm: 5, amber: 15, orange: 30, red: 40 });
	assert.equal(half(20).level, 'calm'); assert.equal(half(20).color, null, 'under pace: the neutral fill'); assert.equal(half(20).over, null);
	assert.equal(half(50).level, 'calm'); assert.equal(half(55).level, 'calm'); assert.equal(half(55).color, null);
	const a = half(56); assert.equal(a.level, 'amber'); assert.match(a.color, /^color-mix\(in oklab, var\(--warn\) 10%, var\(--muted\)\)$/);
	assert.equal(half(65).level, 'amber'); assert.match(half(65).color, /var\(--warn\) 100%, var\(--muted\)/);
	assert.equal(half(66).level, 'orange'); assert.match(half(66).color, /^color-mix\(in oklab, color-mix\(in oklab, var\(--warn\), var\(--bad\)\) 7%, var\(--warn\)\)$/);
	assert.equal(half(80).level, 'orange'); assert.equal(half(81).level, 'red');
	assert.match(half(85).color, /var\(--bad\) 50%/, 'between orange and red: a blend');
	assert.equal(half(90).color, 'var(--bad)'); assert.equal(half(99).color, 'var(--bad)');
});

test('heat: the dashed stretch runs from the pace point to the end of the fill', () => {
	assert.deepEqual(half(62).over, { left: 50, width: 12 });
	assert.deepEqual(half(100).over, { left: 50, width: 50 });
});

test('heat: at or over the limit is red whatever the time; clamps', () => {
	const r = heat(pace({ percent: 100, resetsAt: T + 1000, windowMs: WEEK_MS }, T)); // 100 % used, window nearly over
	assert.equal(r.level, 'red'); assert.equal(r.color, 'var(--bad)'); assert.deepEqual(r.over, { left: 100, width: 0 });
	assert.equal(heat(pace({ percent: 250, resetsAt: T + DAY, windowMs: WEEK_MS }, T)).level, 'red');
	assert.equal(heat(pace({ percent: -10, resetsAt: T + DAY, windowMs: WEEK_MS }, T)).level, 'calm');
});

test('heat: no reset time, no window, or a reset just passed: neutral', () => {
	for (const row of [{ percent: 90, resetsAt: null, windowMs: WEEK_MS }, { percent: 90, resetsAt: 0 }, { percent: 90, resetsAt: T + DAY, label: 'Other' }, { percent: 90, resetsAt: T - 1000, windowMs: SESSION_MS }]) {
		const ht = heatOf(row, T); assert.equal(ht.level, 'neutral', JSON.stringify(row)); assert.equal(ht.color, null); assert.equal(ht.over, null);
	}
	assert.equal(heat(null).level, 'neutral');
});

test('heat: early in a window a gap counts for less (50 % at the start, 100 % from half way)', () => {
	// 30 % used on day one of seven (14.3 % gone): gap 15.7, weight 0.64, heat 10: amber, not orange
	const early = heat(pace({ percent: 30, resetsAt: T + 6 * DAY, windowMs: WEEK_MS }, T));
	assert.ok(Math.abs(early.weight - (0.5 + 0.5 * (100 / 7) / 50)) < 1e-9); assert.equal(early.level, 'amber');
	// the same gap late in the week: orange
	assert.equal(heat(pace({ percent: 87.4, resetsAt: T + 2 * DAY, windowMs: WEEK_MS }, T)).level, 'orange'); // 71.4 % gone, gap 16, full weight
	// the very start: half weight; a 9 pt burst stays calm
	assert.equal(heat(pace({ percent: 9, resetsAt: T + WEEK_MS, windowMs: WEEK_MS }, T)).level, 'calm');
	// the 5 h session follows the same rule on its own window
	assert.equal(heat(pace({ percent: 70, resetsAt: T + H, windowMs: SESSION_MS }, T)).level, 'calm'); // 80 % gone
	assert.equal(heat(pace({ percent: 70, resetsAt: T + 4 * H, windowMs: SESSION_MS }, T)).level, 'red'); // 20 % gone: gap 50, weight .7, heat 35
});

test('tooltip: the gap in points on an on-pace line, and the early-window note', () => {
	const opts = { locale: 'en-US', tz: 'UTC' };
	assert.equal(tipLines(pace({ percent: 49, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T), { label: 'Current week' }, opts)[2].text, 'On pace (−1 pt)');
	assert.equal(tipLines(pace({ percent: 48, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T), { label: 'Current week' }, opts)[2].text, 'On pace (−2 pts)');
	const early = tipLines(pace({ percent: 30, resetsAt: T + 6 * DAY, windowMs: WEEK_MS }, T), { label: 'Current week' }, opts).map((l) => l.text);
	assert.ok(early.includes("Early in the window: the bar's colour counts this gap at 64%."), early.join(' | '));
	assert.ok(!tipLines(half0(), { label: 'Current week' }, opts).some((l) => /Early in the window/.test(l.text)));
});
const half0 = () => pace({ percent: 62, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T);

test('tooltip names the colour band (a cue that is not colour) and colours the verdict like the bar', () => {
	const v = (used) => tipLines(half0p(used), { label: 'Current week' }, { locale: 'en-US', tz: 'UTC' })[2];
	assert.deepEqual(v(55), { text: 'Ahead of pace by 5 pts', cls: 'upv ahead h-calm' });
	assert.deepEqual(v(70), { text: 'Ahead of pace by 20 pts · orange', cls: 'upv ahead h-orange' });
	assert.deepEqual(v(90), { text: 'Ahead of pace by 40 pts · red', cls: 'upv ahead h-red' });
	assert.deepEqual(v(30), { text: 'Under pace by 20 pts', cls: 'upv under h-calm' });
});
test('the early note shows only when the weighting changed the band', () => {
	const notes = (used, resetIn) => tipLines(pace({ percent: used, resetsAt: T + resetIn, windowMs: WEEK_MS }, T), { label: 'Current week' }, { locale: 'en-US', tz: 'UTC' }).filter((l) => /Early in the window/.test(l.text)).length;
	assert.equal(notes(30, 6 * DAY), 1, '+15.7 raw is orange, counted +10 is amber');
	assert.equal(notes(20, 6 * DAY), 1, '+5.7 raw is amber, counted +3.7 is calm');
	assert.equal(notes(16, 6 * DAY), 0, '+1.7: calm either way');
	assert.equal(notes(70, 3.5 * DAY), 0, 'half way: full weight, never a note');
});
test('textLevel: the row text colour for a band', async () => {
	const { textLevel } = await import('../public/js/usage-pace.js');
	assert.equal(textLevel('neutral'), null); assert.equal(textLevel('calm'), ''); assert.equal(textLevel('amber'), '');
	assert.equal(textLevel('orange'), 'warn'); assert.equal(textLevel('red'), 'bad');
});
const half0p = (used) => pace({ percent: used, resetsAt: T + 3.5 * DAY, windowMs: WEEK_MS }, T);

/* ----- which limit the sidebar line shows (focusRow; Ben 2026-12-15) ----- */
const { focusRow, lineLabel } = await import('../public/js/usage-pace.js');
const wk = (label, percent, resetIn = 3.5 * DAY) => ({ label, percent, resetsAt: T + resetIn, windowMs: WEEK_MS });
const ss = (percent, resetIn) => ({ label: 'Current session', percent, resetsAt: T + resetIn, windowMs: SESSION_MS });

test('focusRow: all calm or unknown keeps the week across all models', () => {
	const rows = [ss(20, 2 * H), wk('Current week (all models)', 42), wk('Current week (Fable)', 10)];
	assert.equal(focusRow(rows, T), rows[1]);
	assert.equal(focusRow([ss(90, 0.5 * H), wk('Current week (all models)', 30), { label: 'Current week (Fable)', percent: 99, resetsAt: null }], T).label, 'Current week (all models)', 'a calm session at 90 % with 10 % left, and a no-reset row: still the week');
	assert.equal(focusRow([], T), null);
	assert.equal(focusRow([ss(10, 2 * H)], T).label, 'Current session', 'no week row: the only row');
});
test('focusRow: the limit furthest beyond its pace wins', () => {
	const rows = [ss(90, 2 * H), wk('Current week (all models)', 62), wk('Current week (Fable)', 95)]; // session 90 % at 60 % gone: +30; week +12; Fable +45 (not a candidate)
	assert.equal(focusRow(rows, T).label, 'Current session');
	const two = [ss(95, 2 * H), wk('Current week (all models)', 62)]; // session +55 x .9 = 49.5 beats week +12
	assert.equal(focusRow(two, T).label, 'Current session');
	// a reached limit beats any gap
	assert.equal(focusRow([ss(100, 4 * H), wk('Current week (all models)', 95, 0.5 * DAY)], T).label, 'Current session', 'a reached session beats a +2 week');
	// the week itself hottest: the week
	assert.equal(focusRow([ss(50, 2 * H), wk('Current week (all models)', 70)], T).label, 'Current week (all models)');
	// a tie keeps the week: session 80 % at 60 % gone and week 70 % at 50 % gone, both +20 at full weight
	assert.equal(focusRow([ss(80, 2 * H), wk('Current week (all models)', 70)], T).label, 'Current week (all models)');
});
test('lineLabel: the line\'s short name', () => {
	assert.equal(lineLabel('Current week (all models)'), 'Week');
	assert.equal(lineLabel('Current session'), 'Session');
	assert.equal(lineLabel('Current week (Fable)'), 'Fable week');
	assert.equal(lineLabel('Current week (Opus)'), 'Opus week');
	assert.equal(lineLabel('Something else'), 'Something else');
});

test('focusRow: only the overall limits compete; a model\'s own week (Fable, or any other) never takes the line', () => {
	assert.equal(focusRow([wk('Current week (all models)', 40), wk('Current week (Opus)', 100)], T).label, 'Current week (all models)');
	assert.equal(focusRow([wk('Current week (Sonnet)', 99), ss(10, 4 * H)], T).label, 'Current session');
	assert.equal(focusRow([wk('Current week (all models)', 40), wk('Current week (Fable)', 100)], T).label, 'Current week (all models)');
	assert.equal(focusRow([ss(20, 2 * H), wk('Current week (all models)', 62), wk('Current week (Fable)', 99)], T).label, 'Current week (all models)', 'the amber week, not the red Fable');
	assert.equal(focusRow([ss(95, 2 * H), wk('Current week (all models)', 40), wk('Current week (Fable)', 100)], T).label, 'Current session');
});
