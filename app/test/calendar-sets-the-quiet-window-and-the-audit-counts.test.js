// What a loaded school calendar changes (T76, ADR-0005 rules 40, 41 and 92): the quiet window runs from the day after the last day
// to the day before the first day, and the Audit's "weekdays" (idle, unused, off the network, quiet after an assign, never signed
// in) count school days where the calendar covers the dates. With no calendar nothing changes.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const FIX = path.join(__dirname, '..', '..', 'fixtures');
const REAL = fs.readFileSync(path.join(FIX, 'school-calendar-2026-27.csv'), 'utf8');
const REAL_NO_MAKEUP = REAL.replace(/^2027-06-22,.*make-up.*\n/m, ''); // the same file without its reserved make-up row: the year ends on 18 June
const NEXT = 'date,end,kind,name,school\n2027-09-08,,first-day,First day of school,\n2028-06-16,,last-day,Last day of school,\n';
const at = (app, iso) => { app.ctx.now_ = () => new Date(iso + 'T12:00:00Z'); return app; };
const find = (list, id) => list.findings.find((f) => f.id === id);
const USAGE = ['idle', 'unused', 'offnet', 'spare', 'nodevice', 'lastLogin', 'netUnseen', 'macUnknown'];
const vals = { quietFrom: '06-20', quietTo: '09-01' };

function audited() {
  const app = runCopies(makeApp({ as: ADMIN }));
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && x.school === 'NPS' && app.rows('GAdmin_Copy').some((c) => c.serial === x.serial));
  const c = app.ctx.Store.read('GAdmin_Copy').find((r) => r.serial === d.serial);
  app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, { lastActive: '2026-11-02' }) }] });
  app.as(TECH);
  return { app, serial: d.serial };
}

test('idle counts school days once a calendar is loaded: a device idle for 20 weekdays is not idle for 15 school days, and the text says school days', () => {
  const { app, serial } = audited();
  at(app, '2026-11-30'); // 20 weekdays after 2 November; election day, Veterans Day and Thanksgiving week were not school days: 15
  assert.strictEqual(app.ctx.Audit.weekdays('2026-11-02', '2026-11-30'), 20);
  assert.match(find(app.call('auditList', '').value, 'idle:' + serial).text, /was last active 2026-11-02, 20 weekdays ago\.$/);
  app.call('saveCalendar', REAL);
  assert.strictEqual(app.ctx.Audit.weekdays('2026-11-02', '2026-11-30'), 15);
  assert.strictEqual(app.ctx.Audit.dayWord('2026-11-02', '2026-11-30'), 'school days');
  assert.ok(!find(app.call('auditList', '').value, 'idle:' + serial), 'under 20 school days: no finding');
  at(app, '2026-12-10'); // 28 weekdays, 23 school days
  assert.match(find(app.call('auditList', '').value, 'idle:' + serial).text, /was last active 2026-11-02, 23 school days ago\.$/);
});

test('a school with its own closures counts its own school days: the device\'s school decides', () => {
  const { app, serial } = audited();
  // NPS closes the whole of the week of 23 November on top of the district calendar.
  app.call('saveCalendar', REAL.replace('2026-11-03,,no-students', '2026-11-02,2026-11-06,no-school,NPS closed a week,NPS\n2026-11-03,,no-students'));
  at(app, '2026-11-30');
  assert.strictEqual(app.ctx.Audit.weekdays('2026-11-02', '2026-11-30', 'NPS'), 12, 'NPS: 15 minus 4, 5 and 6 November (the 3rd was already out for everyone)');
  assert.strictEqual(app.ctx.Audit.weekdays('2026-11-02', '2026-11-30', 'NHS'), 15);
  assert.strictEqual(app.ctx.Audit.weekdays('2026-11-02', '2026-11-30'), 15);
});

test('days the calendar does not cover are still weekdays: a calendar for 2026-27 does not change a count in 2025', () => {
  const { app } = audited();
  app.call('saveCalendar', REAL);
  assert.strictEqual(app.ctx.Audit.weekdays('2025-10-01', '2025-10-31'), 22);
  assert.strictEqual(app.ctx.Audit.dayWord('2025-10-01', '2025-10-31'), 'weekdays');
  assert.strictEqual(app.ctx.Audit.dayWord('2026-11-02', '2026-11-30'), 'school days');
  assert.strictEqual(app.ctx.Audit.dayWord('2026-11-02', '2027-09-30'), 'weekdays', 'a stretch that runs past the calendar is weekdays at the end, so it says weekdays');
});

test('the quiet window runs from the day after the last day to the day before the first day, and replaces the District dates only when a calendar exists', () => {
  const { app } = audited();
  const A = app.ctx.Audit;
  assert.deepStrictEqual([A.quiet('2027-06-18', vals), A.quiet('2027-06-19', vals), A.quiet('2027-06-20', vals), A.quiet('2027-08-31', vals), A.quiet('2027-09-01', vals)], [false, false, true, true, false], 'no calendar: the District dates');
  app.call('saveCalendar', REAL_NO_MAKEUP);
  assert.deepStrictEqual([A.quiet('2027-06-18', vals), A.quiet('2027-06-19', vals), A.quiet('2027-06-20', vals), A.quiet('2027-08-31', vals), A.quiet('2027-09-01', vals)], [false, true, true, true, false],
    'the day after the last day (18 June) starts it: 19 June; with no next year loaded, the District\'s 1 September ends it');
  app.call('saveCalendar', REAL); // the real file also lists make-up days, Tuesday 22 to Thursday 24 June: extra school days
  assert.deepStrictEqual(['2027-06-18', '2027-06-20', '2027-06-22', '2027-06-24', '2027-06-25', '2027-08-31', '2027-09-01'].map((d) => A.quiet(d, vals)), [false, false, false, false, true, true, false],
    'the summer starts the day after the last school day, make-up days included: 25 June, though the District\'s own date is 20 June');
  assert.deepStrictEqual([A.quiet('2026-08-31', vals), A.quiet('2026-09-01', vals), A.quiet('2026-12-18', vals)], [true, false, false], 'the first day of this year ends the summer before it');
  app.call('saveCalendar', NEXT);
  assert.deepStrictEqual([A.quiet('2027-09-01', vals), A.quiet('2027-09-07', vals), A.quiet('2027-09-08', vals)], [true, true, false], 'next year\'s first day is 8 September: quiet until the day before');
  // A year that is far past the loaded calendars falls back to the District dates.
  assert.deepStrictEqual([A.quiet('2030-07-10', vals), A.quiet('2030-12-10', vals)], [true, false]);
});

test('no usage check fires in the calendar\'s summer, and they fire again on its first day', () => {
  const { app } = audited();
  app.call('saveCalendar', REAL_NO_MAKEUP);
  const usage = (iso) => at(app, iso).call('auditList', '').value.findings.filter((f) => USAGE.includes(f.check)).length;
  assert.strictEqual(usage('2027-06-19'), 0, 'the day after the last day: summer is quiet a day sooner than the District\'s 20 June');
  assert.strictEqual(usage('2027-08-31'), 0);
  assert.ok(usage('2027-09-02') > 0, 'and loud again after the District\'s 1 September when no next year is loaded');
  app.call('saveCalendar', NEXT);
  assert.strictEqual(usage('2027-09-02'), 0, 'with next year loaded the quiet window lasts to its first day');
  assert.strictEqual(usage('2027-09-07'), 0);
  assert.ok(usage('2027-09-09') > 0);
});

test('the summer wizard\'s dates follow the calendar: the quiet window it names, and when it counts as ended', () => {
  const { app } = audited();
  app.as(ADMIN);
  app.call('saveCalendar', REAL);
  const sm = (iso) => app.ctx.Rollover.summerOf(at(app, iso).ctx.today_(), app.ctx.District.get().values);
  assert.deepStrictEqual([sm('2027-06-25').from, sm('2027-06-25').to, sm('2027-06-25').schoolYear], ['2027-06-25', '2027-09-01', '2027-28'], 'the summer starts after the last make-up day (24 June)');
  assert.deepStrictEqual([sm('2027-06-22').from, sm('2027-06-22').schoolYear, sm('2027-06-22').ended], ['2026-06-20', '2026-27', true], 'on a make-up day the school year is still running, whatever the District\'s 20 June says');
  at(app, '2026-12-22');
  assert.strictEqual(app.call('summerState').value.summer.from, '2026-06-20', 'in December 2026 the summer is the one before this year');
  app.call('saveCalendar', NEXT);
  assert.deepStrictEqual([sm('2027-09-02').ended, sm('2027-09-08').ended], [false, true], 'summer ends on the first day of school');
  assert.strictEqual(sm('2027-09-02').to, '2027-09-08');
  // The two write steps wait for the end of summer: not before 8 September when the calendar says so.
  at(app, '2027-09-02');
  assert.match(app.call('runSummerWrite', 'advanceGrades', { school: 'NHS' }).error || '', /quiet window ends on 2027-09-08/);
});

test('with no calendar nothing changes: weekdays, and the District dates', () => {
  const { app, serial } = audited();
  at(app, '2026-11-30');
  assert.strictEqual(app.ctx.Calendar.current(), null);
  assert.strictEqual(app.ctx.Audit.weekdays('2026-11-02', '2026-11-30'), 20);
  assert.match(find(app.call('auditList', '').value, 'idle:' + serial).text, /20 weekdays ago\.$/);
  assert.strictEqual(app.ctx.Rollover.summerOf('2027-06-19', vals).from, '2026-06-20');
});
