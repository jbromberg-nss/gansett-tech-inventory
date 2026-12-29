// ADR-0005 rule 92 (owner decision 2026-12-22): when the summer checklist's step 0 (the school calendar) was skipped, Audit raises ONE
// finding for the district: the step was skipped, what that means (weekdays and the District's quiet window dates are used until a
// calendar is loaded) and one fix in place (open the School calendar page). It counts as a Fix, hides like any finding, and ends when a
// calendar that covers the coming school year is saved or the skip is cleared. A step that is only open (not chosen) raises nothing.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
// Next school year's file: 8 September 2027 to 16 June 2028, with a few closures.
const NEXT = 'date,end,kind,name,school\n2027-09-08,,first-day,First day of school,\n2027-10-11,,no-school,Columbus Day,\n2027-11-24,2027-11-26,no-school,Thanksgiving recess,\n' +
  '2027-12-23,2028-01-03,no-school,Holiday recess,\n2028-02-21,2028-02-25,no-school,Winter break,\n2028-04-17,2028-04-21,no-school,Spring recess,\n2028-06-16,,last-day,Last day of school,\n';
// This year's file: it does not cover the 2027-28 year the summer prepares for.
const THIS = 'date,end,kind,name,school\n2026-09-01,,first-day,First day of school,\n2027-06-18,,last-day,Last day of school,\n';
const ID = 'calendarSkipped:2027-28';

const summer = (who) => {
  const app = runCopies(makeApp({ as: who || TECH }));
  app.ctx.now_ = () => new Date('2027-07-15T12:00:00Z');
  return app;
};
const list = (app, school) => app.call('auditList', school || '').value;
const mine = (l) => l.findings.filter((f) => f.check === 'calendarSkipped');
const fixes = (l) => l.findings.filter((f) => f.level === 'fix' && !f.hidden).length;

test('a skipped calendar step raises exactly one finding for the district, with the consequence and one fix that opens the calendar page', () => {
  const app = summer();
  app.call('calendarStep', 'skip');
  app.as(ADMIN);
  const found = mine(list(app));
  assert.strictEqual(found.length, 1);
  const f = found[0];
  assert.strictEqual(f.id, ID);
  assert.strictEqual(f.level, 'fix');
  assert.strictEqual(f.school, '', 'no school: it is the district\'s');
  assert.match(f.text, /The school calendar step of the summer rollover was skipped\./);
  assert.match(f.text, /School-day counts use weekdays and the quiet window dates from District settings until a calendar is loaded\./);
  assert.deepStrictEqual(f.fixes.map((x) => [x.label, x.open]), [['Open the school calendar', 'calendar']]);
  assert.match(f.facts, /Skipped for 2027-28 by Andrea Stella on 2027-07-15/);
});

test('an open step (not chosen), and a step that is done, raise nothing', () => {
  const app = summer();
  assert.strictEqual(mine(list(app.as(ADMIN))).length, 0, 'open');
  app.as(TECH).call('saveCalendar', NEXT);
  assert.strictEqual(mine(list(app.as(ADMIN))).length, 0, 'a calendar is loaded');
});

test('saving a calendar that covers the coming school year ends it; a calendar for another year does not', () => {
  const app = summer();
  app.call('calendarStep', 'skip');
  assert.strictEqual(mine(list(app.as(ADMIN))).length, 1);
  app.as(TECH).call('saveCalendar', THIS);
  assert.strictEqual(mine(list(app.as(ADMIN))).length, 1, 'the 2026-27 file does not cover 2027-28');
  app.as(TECH).call('saveCalendar', NEXT);
  assert.strictEqual(mine(list(app.as(ADMIN))).length, 0);
});

test('clearing the choice ends it, and skipping again brings it back', () => {
  const app = summer();
  app.call('calendarStep', 'skip');
  assert.strictEqual(mine(list(app)).length, 1, 'a technician sees it too');
  app.call('calendarStep', '');
  assert.strictEqual(mine(list(app)).length, 0);
  app.call('calendarStep', 'skip');
  assert.strictEqual(mine(list(app)).length, 1);
});

test('one finding for the district, not one per school: every school filter shows the same single finding, and it is never "No school yet"', () => {
  const app = summer();
  app.call('calendarStep', 'skip');
  const all = list(app);
  assert.strictEqual(mine(all).length, 1);
  ['NPS', 'NHS', 'NES'].forEach((school) => {
    const found = mine(list(app, school));
    assert.strictEqual(found.length, 1, school);
    assert.strictEqual(found[0].id, ID);
    assert.ok(!found[0].noSchool, school + ': not listed under "No school yet"');
  });
});

test('it counts as a Fix, and Hide works like for any finding (a hidden one is not counted)', () => {
  const app = summer();
  const before = fixes(list(app));
  app.call('calendarStep', 'skip');
  assert.strictEqual(fixes(list(app)), before + 1);
  assert.ok(app.call('hideFinding', ID, 'we will load it in August', 0).value.ok);
  const l = list(app);
  assert.ok(mine(l)[0].hidden, 'hidden');
  assert.strictEqual(mine(l)[0].hidden.note, 'we will load it in August');
  assert.strictEqual(fixes(l), before);
  app.call('unhideFinding', ID);
  assert.strictEqual(fixes(list(app)), before + 1);
});

test('the check is listed with the summer checks (62 in all), at level Fix, and can be switched off with the other checks', () => {
  const app = summer(ADMIN);
  const checks = app.ctx.Audit.CHECKS;
  assert.strictEqual(checks.length, 62);
  assert.strictEqual(checks.findIndex((c) => c.id === 'calendarSkipped'), checks.findIndex((c) => c.id === 'summer') + 1, 'right after the summer step check');
  assert.strictEqual(checks.find((c) => c.id === 'calendarSkipped').level, 'fix');
  app.call('calendarStep', 'skip');
  assert.strictEqual(mine(list(app)).length, 1);
  assert.ok(!app.call('saveAuditFlags', [{ id: 'calendarSkipped', on: false }]).error);
  assert.strictEqual(mine(list(app)).length, 0, 'off');
});
