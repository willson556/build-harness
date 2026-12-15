// lib/calendar.mjs: the schedule syntaxes build's own job runner understands (systemd OnCalendar subset + cron).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, next, upcoming, isCron } from '../lib/calendar.mjs';

// fixed instants in UTC so the tests do not depend on the machine's zone
const U = (s) => Date.parse(s + 'Z');
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', '');
const nextU = (expr, from) => iso(next(parse(`${expr} UTC`), U(from)));

test('shorthands', () => {
	assert.equal(nextU('daily', '2026-11-30T10:00:00'), '2026-12-01T00:00:00');
	assert.equal(nextU('hourly', '2026-11-30T10:00:00'), '2026-11-30T11:00:00');
	assert.equal(nextU('weekly', '2026-11-30T10:00:00'), '2026-12-07T00:00:00'); // 30 Nov 2026 is a Monday
	assert.equal(nextU('monthly', '2026-11-30T10:00:00'), '2026-12-01T00:00:00');
	assert.equal(nextU('yearly', '2026-11-30T10:00:00'), '2027-01-01T00:00:00');
	assert.equal(nextU('quarterly', '2026-11-30T10:00:00'), '2027-01-01T00:00:00');
	assert.equal(nextU('minutely', '2026-11-30T10:00:30'), '2026-11-30T10:01:00');
});

test('weekdays and times', () => {
	assert.equal(nextU('Mon..Fri 08:00', '2026-11-28T09:00:00'), '2026-11-30T08:00:00'); // Sat -> Mon
	assert.equal(nextU('Mon..Fri 08:00', '2026-11-30T07:59:59'), '2026-11-30T08:00:00');
	assert.equal(nextU('Mon..Fri 08:00', '2026-11-30T08:00:00'), '2026-12-01T08:00:00'); // strictly after
	assert.equal(nextU('Sat,Sun 10:30', '2026-11-30T00:00:00'), '2026-12-05T10:30:00');
	assert.equal(nextU('Fri..Mon 06:00', '2026-12-01T12:00:00'), '2026-12-04T06:00:00'); // wraps the week
	assert.equal(nextU('Wednesday 12:00', '2026-11-30T00:00:00'), '2026-12-02T12:00:00');
	assert.equal(nextU('08:15:30', '2026-11-30T08:15:30'), '2026-12-01T08:15:30');
});

test('dates, lists, ranges and steps', () => {
	assert.equal(nextU('*:0/15', '2026-11-30T10:07:00'), '2026-11-30T10:15:00');
	assert.equal(nextU('*:0/15', '2026-11-30T10:45:00'), '2026-11-30T11:00:00');
	assert.equal(nextU('9..17:00', '2026-11-30T17:30:00'), '2026-12-01T09:00:00');
	assert.equal(nextU('*-*-01 04:00', '2026-11-30T00:00:00'), '2026-12-01T04:00:00');
	assert.equal(nextU('*-01,07-01 00:00', '2026-11-30T00:00:00'), '2027-01-01T00:00:00');
	assert.equal(nextU('2027-03-15 12:00', '2026-11-30T00:00:00'), '2027-03-15T12:00:00');
	assert.equal(next(parse('2025-01-01 00:00 UTC'), U('2026-01-01T00:00:00')), null); // in the past: never
	assert.equal(nextU('12-25 07:00', '2026-11-30T00:00:00'), '2026-12-25T07:00:00'); // month-day
	assert.equal(nextU('*-*-1..7 Mon 09:00'.replace(/^(\S+) (\S+)/, '$2 $1'), '2026-11-30T10:00:00'), '2026-12-07T09:00:00'); // first Monday
	assert.equal(next(parse('*-02-31 00:00 UTC'), U('2026-11-30T00:00:00')), null, 'a date that never exists: null, within the horizon');
});

test('time zones', () => {
	// 08:00 in Los Angeles (PST, UTC-8, in December)
	assert.equal(iso(next(parse('Mon..Fri 08:00 America/Los_Angeles'), U('2026-12-01T00:00:00'))), '2026-12-01T16:00:00');
	// across the spring-forward gap (8 Mar 2026, 02:00-03:00 does not exist in LA): 02:30 that day is skipped
	assert.equal(iso(next(parse('*-*-* 02:30 America/Los_Angeles'), U('2026-03-08T09:00:00'))), '2026-03-09T09:30:00');
	assert.throws(() => parse('daily Mars/Olympus'), /time zone/);
});

test('cron', () => {
	assert.ok(isCron('*/5 * * * *')); assert.ok(!isCron('Mon..Fri 08:00')); assert.ok(!isCron('daily'));
	const c = (expr, from) => iso(next({ ...parse(expr), tz: 'UTC' }, U(from)));
	assert.equal(c('*/5 * * * *', '2026-11-30T10:07:00'), '2026-11-30T10:10:00');
	assert.equal(c('0 8 * * 1-5', '2026-11-28T09:00:00'), '2026-11-30T08:00:00');
	assert.equal(c('30 6 1 * *', '2026-11-30T00:00:00'), '2026-12-01T06:30:00');
	assert.equal(c('0 9 * * sun', '2026-11-30T00:00:00'), '2026-12-06T09:00:00');
	assert.equal(c('0 9 * * 7', '2026-11-30T00:00:00'), '2026-12-06T09:00:00'); // 7 = Sunday
	assert.equal(c('0 12 15 * mon', '2026-11-30T13:00:00'), '2026-12-07T12:00:00'); // dom OR dow: Monday 7 Dec comes before the 15th
	assert.equal(c('0 0 1 jan *', '2026-11-30T00:00:00'), '2027-01-01T00:00:00');
});

test('errors are readable', () => {
	for (const [expr, re] of [['', /empty/], ['Funday 08:00', /weekday/], ['25:00', /hour 25/], ['*:61', /minute 61/], ['08:00 09:00', /two times/],
		['banana', /can't read|weekday/], ['*-13-01', /month 13/], ['*/0 * * * *', /step/], ['60 * * * *', /minute 60/]]) {
		assert.throws(() => parse(expr), re, expr);
	}
});

test('upcoming', () => {
	const u = upcoming('*:0/30 UTC', 3, U('2026-11-30T10:10:00'));
	assert.equal(u.ok, true); assert.deepEqual(u.at.map(iso), ['2026-11-30T10:30:00', '2026-11-30T11:00:00', '2026-11-30T11:30:00']);
	assert.match(u.times[0], /^Mon 2026-11-30 10:30:00 UTC$/);
	const e = upcoming('nonsense here'); assert.equal(e.ok, false); assert.ok(e.error);
});
