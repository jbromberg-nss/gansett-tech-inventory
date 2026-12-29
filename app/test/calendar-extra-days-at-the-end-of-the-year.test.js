// Extra days at the end of the year (ADR-0005 rule 92; rule 93, the assumed snow day, was withdrawn on 2026-12-22): a `make-up` row
// adds school days after the last day as the schedule allows. A make-up weekday is a school day, and the summer (the quiet window)
// starts the day after the LAST school day, make-up days included. A technician adds a make-up row and loads the calendar again.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const SCHOOLS = ['NPS', 'NES', 'NHS', 'CO'];
const HEAD = 'date,end,kind,name,school\n';
// A small clean year: Tuesday 1 September 2026 to Friday 18 June 2027 (Saturday 19 June is the first summer day), the usual breaks.
const YEAR = [
  '2026-09-01,,first-day,First day of school,', '2026-09-07,,no-school,Labor Day,', '2026-11-25,2026-11-27,no-school,Thanksgiving recess,',
  '2026-12-23,2027-01-01,no-school,Holiday recess,', '2027-02-15,2027-02-19,no-school,Winter break,', '2027-04-19,2027-04-23,no-school,Spring recess,',
  '2027-06-18,,last-day,Last day of school,'];
const withRows = (...extra) => HEAD + YEAR.concat(extra).sort().join('\n') + '\n'; // rows must be oldest first
const plain = (x) => JSON.parse(JSON.stringify(x));
const ctx = makeApp().ctx;
const C = ctx.Calendar, R = ctx.Rollover;
const read = (text) => plain(C.read(text, { schools: SCHOOLS }));
const model = (text) => C.model(C.read(text, { schools: SCHOOLS }).rows, {});
const count = (m, from, to, school) => plain(C.countIn(m, from, to, school));
const vals = { quietFrom: '06-20', quietTo: '09-01' };
const at = (app, iso) => { app.ctx.now_ = () => new Date(iso + 'T12:00:00Z'); return app; };

test('without a make-up row the year ends on its last day: the days after it are not school days, and the summer starts the next day', () => {
  const m = model(withRows());
  assert.strictEqual(count(m, '2027-06-18', '2027-06-30').n, 0);
  assert.deepStrictEqual(plain(C.summers(m, vals)).pop(), { from: '2027-06-19', to: '2027-09-01' });
  assert.deepStrictEqual([read(withRows()).makeUpDays, read(withRows()).lastSchoolDay], [0, '2027-06-18']);
});

test('a make-up weekday after the last day is a school day; weekends in the run are not; the printed total does not include them', () => {
  const text = withRows('2027-06-21,2027-06-25,make-up,Make-up days,'); // Monday to Friday
  const r = read(text);
  assert.strictEqual(r.ok, true, r.errors.join(' '));
  assert.deepStrictEqual([r.days, r.makeUpDays, r.lastSchoolDay], [read(withRows()).days, 5, '2027-06-25'], 'the days from the first to the last day stay what the calendar prints; five more follow');
  const m = model(text);
  assert.deepStrictEqual(count(m, '2027-06-18', '2027-06-25'), { n: 5, fallback: 0 });
  assert.strictEqual(count(m, '2027-06-25', '2027-06-30').n, 0, 'and nothing after the last of them');
  const run = model(withRows('2027-06-18,2027-06-28,make-up,A long run,'));
  assert.strictEqual(count(run, '2027-06-18', '2027-06-30').n, 6, 'Monday 21 to Friday 25 June and Monday 28 June: the weekend between is not a school day');
  assert.strictEqual(C.isSchoolDay_(run, '', C.dayNum_('2027-06-26')), false, 'Saturday');
  assert.strictEqual(plain(C.summarize_(run, '2026-27')).end, '2027-06-28');
});

test('the summer starts the day after the LAST school day, make-up days included; the District\'s 20 June does not cut a running year short', () => {
  const m = model(withRows('2027-06-22,2027-06-24,make-up,Make-up days,'));
  assert.deepStrictEqual(plain(C.summers(m, vals)).pop(), { from: '2027-06-25', to: '2027-09-01' }, 'the last school day is Thursday 24 June');
  const s = (d) => plain(R.summerOf(d, vals, m));
  assert.deepStrictEqual([s('2027-06-18').year, s('2027-06-22').year, s('2027-06-24').year, s('2027-06-25').year], [2026, 2026, 2026, 2027], 'Summer 2027 begins on 25 June');
  assert.deepStrictEqual([s('2027-06-22').from, s('2027-06-22').ended, s('2027-06-22').schoolYear], ['2026-06-20', true, '2026-27'], 'on a make-up day the school year still runs');
  assert.deepStrictEqual([s('2027-06-25').from, s('2027-06-25').to, s('2027-06-25').schoolYear, s('2027-06-25').ended], ['2027-06-25', '2027-09-01', '2027-28', false]);
  // With next year loaded the summer ends on its first day, as before.
  const both = C.model(C.read(withRows('2027-06-22,2027-06-24,make-up,Make-up days,'), { schools: SCHOOLS }).rows.concat(
    [{ date: '2027-09-08', end: '', kind: 'first-day', name: 'x', school: '', schoolYear: '2027-28' }, { date: '2028-06-16', end: '', kind: 'last-day', name: 'x', school: '', schoolYear: '2027-28' }]), {});
  assert.deepStrictEqual(plain(C.summers(both, vals)).filter((x) => x.from > '2027-06-01').map((x) => [x.from, x.to])[0], ['2027-06-25', '2027-09-08']);
  // The count across the make-up days and into the summer: three make-up days, then only the weekdays the calendar does not speak for.
  assert.deepStrictEqual(count(both, '2027-06-17', '2027-09-09'), { n: 1 + 3 + 2, fallback: 0 }, '18 June, 22 to 24 June, then 8 and 9 September');
});

test('a make-up day beats a closure that covers it, and one before the last day counts too (and is warned about)', () => {
  const inside = model(withRows('2027-02-17,,make-up,Used a break day,'));
  assert.strictEqual(count(inside, '2027-02-16', '2027-02-17').n, 1, 'Wednesday 17 February is in the winter break and is a school day again');
  assert.strictEqual(count(inside, '2027-02-17', '2027-02-18').n, 0, 'the rest of the break stays out');
  const r = read(withRows('2027-02-17,,make-up,Used a break day,'));
  assert.ok(r.warnings.some((w) => /is not after the last day, so it counts as a school day/.test(w)), r.warnings.join(' | '));
  assert.ok(r.warnings.some((w) => /both cover 2027-02-17/.test(w)), 'two rows on one day are warned about as before');
  assert.strictEqual(r.makeUpDays, 0, 'it is not "after the last day"');
});

test('make-up rows that add nothing or look wrong are warned about, and the file still saves', () => {
  const weekend = read(withRows('2027-06-26,2027-06-27,make-up,Weekend only,'));
  assert.strictEqual(weekend.ok, true);
  assert.ok(weekend.warnings.some((w) => /fall only on a weekend, so they add no school day/.test(w)), weekend.warnings.join(' | '));
  assert.strictEqual(weekend.makeUpDays, 0);
  assert.strictEqual(weekend.lastSchoolDay, '2027-06-18');
  const far = read(withRows('2027-08-10,,make-up,Far away,'));
  assert.strictEqual(far.ok, true);
  assert.ok(far.warnings.some((w) => /more than 45 days after the last day: check the date/.test(w)), far.warnings.join(' | '));
  assert.strictEqual(far.makeUpDays, 1);
});

test('a make-up row for one school adds days at that school only; a row with no school is every school\'s', () => {
  const text = withRows('2027-06-21,2027-06-22,make-up,Only NHS,NHS');
  const m = model(text);
  assert.strictEqual(count(m, '2027-06-18', '2027-06-25', 'NHS').n, 2);
  assert.strictEqual(count(m, '2027-06-18', '2027-06-25', 'NPS').n, 0);
  assert.strictEqual(count(m, '2027-06-18', '2027-06-25', '').n, 0, 'and not the district\'s');
  const s = plain(C.summers(m, vals)).pop();
  assert.strictEqual(s.from, '2027-06-19', 'the district summer is the district\'s own: one school\'s extra days do not move it');
  const y = m.years[0];
  assert.deepStrictEqual(['NHS', 'NPS', ''].map((sc) => C.iso_(C.endOf_(y, sc))), ['2027-06-22', '2027-06-18', '2027-06-18'], 'the last school day, school by school');
  const all = model(withRows('2027-06-21,,make-up,Everyone,'));
  assert.deepStrictEqual(['NHS', 'NPS', ''].map((sc) => count(all, '2027-06-18', '2027-06-25', sc).n), [1, 1, 1]);
});

test('the Audit counts the make-up days as school days, and its quiet window starts after the last one', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.call('saveCalendar', withRows('2027-06-22,2027-06-24,make-up,Make-up days,'));
  const A = app.ctx.Audit;
  assert.strictEqual(A.weekdays('2027-06-17', '2027-06-25'), 4, '18 June and the three make-up days');
  assert.strictEqual(A.dayWord('2027-06-17', '2027-06-25'), 'school days');
  assert.deepStrictEqual(['2027-06-19', '2027-06-22', '2027-06-24', '2027-06-25'].map((d) => A.quiet(d, vals)), [false, false, false, true]);
  const usage = (iso) => at(app, iso).as(TECH).call('auditList', '').value.findings.filter((f) => /^(idle|unused|offnet|spare|nodevice|lastLogin|netUnseen|macUnknown)$/.test(f.check)).length;
  assert.ok(usage('2027-06-23') > 0, 'a usage check is on while the make-up days run');
  assert.strictEqual(usage('2027-06-25'), 0, 'and quiet the day after the last of them');
});

test('a technician adds a make-up row and loads the calendar again: the preview says what changes, the Log has one more line, the summer moves', () => {
  const app = at(makeApp({ as: TECH }).schools(), '2027-06-10');
  app.call('saveCalendar', withRows());
  const p = app.call('previewCalendar', withRows('2027-06-21,2027-06-22,make-up,Two snow days made up,')).value;
  assert.deepStrictEqual([p.ok, p.same, p.changes.added.length, p.changes.removed.length, p.makeUpDays, p.lastSchoolDay], [true, false, 1, 0, 2, '2027-06-22']);
  assert.match(p.changes.added[0], /make-up/);
  assert.deepStrictEqual(plain(p.makeUp.map((x) => [x.date, x.end, x.days])), [['2027-06-21', '2027-06-22', 2]]);
  const before = app.ctx.Rollover.summerOf('2027-06-23', vals);
  assert.strictEqual(before.from, '2027-06-19', 'the last day alone: the summer starts the day after it');
  const r = app.call('saveCalendar', withRows('2027-06-21,2027-06-22,make-up,Two snow days made up,')).value;
  assert.match(r.message, /^Updated the 2026-27 calendar: \d+ school days, 5 breaks, and 2 make-up days after the last day\.$/);
  const log = app.rows('Log').filter((x) => x.action === 'School calendar');
  assert.strictEqual(log.length, 2);
  assert.match(log[1]['new'], /, 2026-09-01 to 2027-06-18, plus 2 make-up days after the last day$/);
  assert.doesNotMatch(log[1].old, /make-up/);
  const y = r.state.years[0];
  assert.deepStrictEqual([y.last, y.end, y.makeUpDays], ['2027-06-18', '2027-06-22', 2]);
  assert.strictEqual(app.ctx.Rollover.summerOf('2027-06-23', vals).from, '2027-06-23', 'the summer now starts the day after the last make-up day');
  assert.strictEqual(r.state.shown, '2026-27');
});

test('the calendar page still shows a year on a make-up day (its last school day has not passed)', () => {
  const app = at(makeApp({ as: TECH }).schools(), '2027-06-22');
  app.call('saveCalendar', withRows('2027-06-21,2027-06-23,make-up,Make-up days,'));
  assert.strictEqual(app.call('calendarState').value.shown, '2026-27');
  assert.ok(app.call('calendarState').value.events.some((e) => e.kind === 'make-up'), 'the make-up row is listed with the other rows');
});
