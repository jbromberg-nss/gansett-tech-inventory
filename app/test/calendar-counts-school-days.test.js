// Counting school days from a calendar (T76, rule 92): the one count Audit's "weekdays" go through, with the weekday count
// where no calendar covers the dates; the summer between years; one school's own closures and last day. (Extra days at the end of
// the year, the make-up rows, are in calendar-extra-days-at-the-end-of-the-year.test.js.)
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp } = require('../local/app');

const FIX = path.join(__dirname, '..', '..', 'fixtures');
const ctx = makeApp().ctx;
const C = ctx.Calendar, R = ctx.Rollover;
const real = C.read(fs.readFileSync(path.join(FIX, 'school-calendar-2026-27.csv'), 'utf8'));
const plain = (x) => JSON.parse(JSON.stringify(x));
const model = (rows, opts) => C.model(rows, opts || {});
const count = (m, from, to, school) => plain(C.countIn(m, from, to, school));
// The real 2026-27 file without its make-up row: the days from the first to the last day and nothing after.
const m2627 = model(real.rows.filter((r) => r.kind !== 'make-up'));
const row = (kind, date, end, school, sy) => ({ date, end: end || '', kind, name: kind, school: school || '', schoolYear: sy || '2026-27' });
// Next year's calendar: Wednesday 8 September 2027 to Friday 16 June 2028.
const next = [row('first-day', '2027-09-08', '', '', '2027-28'), row('last-day', '2028-06-16', '', '', '2027-28')];
function m2627Rows() { return real.rows.filter((r) => r.kind !== 'make-up'); }

test('with no calendar it is the weekday count: after `from`, up to and including `to`', () => {
  assert.deepStrictEqual(count(null, '2026-12-04', '2026-12-11'), { n: 5, fallback: 5 }, 'Friday to the next Friday: Monday to Friday');
  assert.strictEqual(count(null, '2026-12-05', '2026-12-06').n, 0, 'Saturday to Sunday');
  assert.strictEqual(count(null, '2026-12-04', '2026-12-06').n, 0, 'the Friday itself is not counted');
  assert.strictEqual(count(null, '2026-12-03', '2026-12-04').n, 1);
  assert.strictEqual(count(null, '2026-12-11', '2026-12-04').n, 0, 'backwards');
  assert.strictEqual(count(null, '', '2026-12-04').n, 0, 'a blank date');
  // Audit.weekdays is that count, through Calendar.schoolDays, while nothing is loaded.
  const app = makeApp({ as: 'sdomenicali@nssk12.org' });
  assert.strictEqual(app.ctx.Audit.weekdays('2026-11-20', '2026-12-04'), 10);
  assert.strictEqual(app.ctx.Audit.dayWord('2026-11-20', '2026-12-04'), 'weekdays');
  assert.strictEqual(app.ctx.Calendar.current(), null);
});

test('with a calendar, a closure takes its days out; a day that students are out but staff work is out too', () => {
  assert.deepStrictEqual(count(m2627, '2026-11-20', '2026-12-04'), { n: 7, fallback: 0 }, 'ten weekdays minus Thanksgiving recess (Wed to Fri)');
  assert.strictEqual(count(m2627, '2026-11-02', '2026-11-04').n, 1, 'Election Day (no-students, 3 Nov) is not counted, the 4th is');
  assert.strictEqual(count(m2627, '2027-02-12', '2027-02-22').n, 1, 'winter break, a whole week: only Monday 22 Feb');
  assert.strictEqual(count(m2627, '2026-12-22', '2027-01-04').n, 1, 'holiday recess to 1 January: only Monday 4 January');
  assert.strictEqual(count(m2627, '2027-05-27', '2027-06-01').n, 2, 'Thursday and Friday, Memorial Day off, Tuesday 1 June');
});

test('the first and last day count, and the days either side of them are not school days', () => {
  assert.strictEqual(count(m2627, '2026-08-31', '2026-09-01').n, 1, 'the first day itself');
  assert.strictEqual(count(m2627, '2026-08-25', '2026-09-03').n, 3, 'the summer before it is not counted, and not counted as weekdays either');
  assert.strictEqual(count(m2627, '2026-08-25', '2026-09-03').fallback, 0);
  assert.strictEqual(count(m2627, '2027-06-17', '2027-06-18').n, 1, 'the last day');
  assert.strictEqual(count(m2627, '2027-06-18', '2027-06-25').n, 0, 'with no make-up row, the days after the last day are not school days');
  assert.strictEqual(count(m2627, '2026-09-01', '2027-06-18').n, 179, 'all 180 days are counted from the day before the first: 179 after the first day');
  assert.strictEqual(count(m2627, '2026-08-31', '2027-06-18').n, 180);
});

test('dates the calendar does not speak for count as weekdays: before the summer before it, and after the summer after it', () => {
  assert.deepStrictEqual(count(m2627, '2026-05-25', '2026-06-05'), { n: 9, fallback: 9 }, 'May and early June before the loaded year: weekdays');
  // After the last day only the District\'s summer is known (until 1 September): 18 June, then weekdays from 1 September.
  assert.deepStrictEqual(count(m2627, '2027-06-17', '2027-09-15'), { n: 12, fallback: 11 }, 'the last day, no summer, then 11 weekdays 1 to 15 September');
  assert.deepStrictEqual(count(m2627, '2027-06-17', '2027-08-31'), { n: 1, fallback: 0 });
  // With next year loaded, the days before its first day are known to be summer.
  const both = model(m2627Rows().concat(next));
  assert.deepStrictEqual(count(both, '2027-06-17', '2027-09-15'), { n: 7, fallback: 0 }, '18 June, then 8 to 15 September (the first day is 8 September)');
  assert.strictEqual(count(both, '2027-09-01', '2027-09-07').n, 0);
});

test('one school\'s own closure and own last day change only that school', () => {
  const rows = m2627Rows().concat([row('no-school', '2027-04-30', '', 'NHS'), row('last-day', '2027-06-14', '', 'NHS')]);
  const m = model(rows);
  assert.strictEqual(count(m, '2027-04-29', '2027-05-03', '').n, 2, 'district: Friday 30 April and Monday 3 May');
  assert.strictEqual(count(m, '2027-04-29', '2027-05-03', 'NHS').n, 1, 'NHS is closed on the 30th');
  assert.strictEqual(count(m, '2027-04-29', '2027-05-03', 'NPS').n, 2, 'another school is not');
  assert.strictEqual(count(m, '2027-06-11', '2027-06-18', '').n, 5);
  assert.strictEqual(count(m, '2027-06-11', '2027-06-18', 'NHS').n, 1, 'NHS ends on Monday 14 June');
  assert.strictEqual(count(m, '2027-06-11', '2027-06-18', 'NES').n, 5);
});

test('the summary of a school year: the first and last day, the school days, a school that differs, the months', () => {
  const m = model(m2627Rows().concat([row('no-school', '2027-04-30', '', 'NHS')]));
  const s = plain(C.summarize_(m, '2026-27'));
  assert.deepStrictEqual([s.first, s.last, s.end, s.days, s.makeUpDays, s.perSchool], ['2026-09-01', '2027-06-18', '2027-06-18', 180, 0, { NHS: 179 }]);
  assert.strictEqual(s.months.length, 10);
  assert.deepStrictEqual(plain(C.summarize_(m, '2030-31')), { first: '', last: '', days: 0, makeUpDays: 0, end: '', perSchool: {}, months: [] });
});

test('the summers a calendar knows: after each last day to the next first day (the District\'s date when no next year is loaded)', () => {
  const v = { quietFrom: '06-20', quietTo: '09-01' };
  assert.deepStrictEqual(plain(C.summers(m2627, v)), [{ from: '2026-06-20', to: '2026-09-01' }, { from: '2027-06-19', to: '2027-09-01' }]);
  assert.deepStrictEqual(plain(C.summers(m2627, { quietFrom: '06-20', quietTo: '09-08' })).pop(), { from: '2027-06-19', to: '2027-09-08' });
  const both = model(m2627Rows().concat(next));
  assert.deepStrictEqual(plain(C.summers(both, v)), [{ from: '2026-06-20', to: '2026-09-01' }, { from: '2027-06-19', to: '2027-09-08' }, { from: '2028-06-17', to: '2028-09-01' }]);
  assert.deepStrictEqual(plain(C.summerAt(m2627, '2026-12-18', v)), { from: '2026-06-20', to: '2026-09-01' });
  assert.strictEqual(C.summerAt(m2627, '2026-05-01', v), null);
});

test('Rollover.summerOf follows the calendar: the quiet window is the day after the last day to the day before the first day', () => {
  const v = { quietFrom: '06-20', quietTo: '09-01' };
  const s = (d, m) => plain(R.summerOf(d, v, m));
  // No calendar (null): the District's dates, as before.
  assert.deepStrictEqual(s('2027-06-19', null), { year: 2026, from: '2026-06-20', to: '2026-09-01', ended: true, end: 2027, schoolYear: '2026-27', label: 'Summer 2026' });
  assert.deepStrictEqual(s('2027-06-20', null), { year: 2027, from: '2027-06-20', to: '2027-09-01', ended: false, end: 2028, schoolYear: '2027-28', label: 'Summer 2027' });
  // The last day was 18 June: the summer starts the 19th, a day before the District's date.
  assert.deepStrictEqual(s('2027-06-19', m2627), { year: 2027, from: '2027-06-19', to: '2027-09-01', ended: false, end: 2028, schoolYear: '2027-28', label: 'Summer 2027' });
  assert.strictEqual(s('2027-06-18', m2627).year, 2026, 'the last day itself is still school');
  assert.strictEqual(s('2026-12-18', m2627).from, '2026-06-20');
  // Next year's first day is 8 September: summer is over on that day, not on 1 September.
  const both = model(m2627Rows().concat(next));
  assert.deepStrictEqual([s('2027-09-02', both).ended, s('2027-09-07', both).ended, s('2027-09-08', both).ended], [false, false, true]);
  assert.strictEqual(s('2027-09-08', both).to, '2027-09-08');
  // A calendar that is years old does not stop the District's dates working in a later summer.
  assert.deepStrictEqual([s('2029-07-10', m2627).year, s('2029-07-10', m2627).from, s('2029-07-10', m2627).ended], [2029, '2029-06-20', false]);
  // Pure tests of the District's dates keep working with no third argument and no calendar loaded.
  assert.strictEqual(plain(R.summerOf('2026-12-18', v)).schoolYear, '2026-27');
});
