// Step 0 of the summer rollover checklist, "School calendar for next year" (T76, ADR-0005 rule 92): any technician may load or
// skip it; it is true when a calendar covers the school year this summer prepares for; the six steps and their permissions stay.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const FIX = path.join(__dirname, '..', '..', 'fixtures');
const REAL = fs.readFileSync(path.join(FIX, 'school-calendar-2026-27.csv'), 'utf8');
// Next school year's file: 8 September 2027 to 16 June 2028, with a few closures.
const NEXT = 'date,end,kind,name,school\n2027-09-08,,first-day,First day of school,\n2027-10-11,,no-school,Columbus Day,\n2027-11-24,2027-11-26,no-school,Thanksgiving recess,\n' +
  '2027-12-23,2028-01-03,no-school,Holiday recess,\n2028-02-21,2028-02-25,no-school,Winter break,\n2028-04-17,2028-04-21,no-school,Spring recess,\n2028-06-16,,last-day,Last day of school,\n';
const plain = (x) => JSON.parse(JSON.stringify(x));
const at = (app, iso) => { app.ctx.now_ = () => new Date(iso + 'T12:00:00Z'); return app; };
const rollover = (app) => app.call('summerState').value;

test('step 0 is not one of the six: they keep their ids, order and count, and the open count leaves it out', () => {
  const app = at(runCopies(makeApp({ as: ADMIN })), '2027-09-02');
  const st = rollover(app);
  assert.deepStrictEqual(st.steps.map((s) => s.id), ['incoming', 'movedUp', 'advanceGrades', 'leavingSpares', 'graduatedClass', 'graduatedAccounts']);
  assert.deepStrictEqual([st.calendar.id, st.calendar.title], ['calendar', 'School calendar for next year']);
  assert.strictEqual(st.open, st.steps.filter((s) => !s.ok && !(s.choice && s.choice.state === 'skip')).length, 'step 0 is never counted as open');
  assert.strictEqual(app.ctx.Rollover.STEPS.length, 6);
});

test('it is true when a calendar covers the school year this summer prepares for', () => {
  const app = at(runCopies(makeApp({ as: TECH })), '2026-12-22');
  assert.strictEqual(rollover(at(app.as(ADMIN), '2026-12-22')).calendar.ok, false, 'nothing loaded');
  app.as(TECH).call('saveCalendar', REAL);
  let c = rollover(app.as(ADMIN)).calendar;
  assert.deepStrictEqual([c.ok, c.schoolYear, c.summary.days], [true, '2026-27', 180]);
  assert.match(c.expects[0], /A calendar for 2026-27 is loaded: 180 school days, 2026-09-01 to 2027-06-18, plus 3 make-up days after the last day\./);
  // Next summer prepares 2027-28: the 2026-27 file does not cover it, next year's file does.
  at(app, '2027-07-15');
  c = rollover(app).calendar;
  assert.deepStrictEqual([c.ok, c.schoolYear], [false, '2027-28']);
  assert.match(c.expects[0], /No calendar for 2027-28 is loaded yet\. Load next year’s school calendar/);
  app.as(TECH).call('saveCalendar', NEXT);
  c = rollover(app.as(ADMIN)).calendar;
  assert.deepStrictEqual([c.ok, c.schoolYear, c.summary.first], [true, '2027-28', '2027-09-08']);
});

test('any technician may skip it, and clear that; the choice is stored for the school year with one Log line; asking twice writes nothing more', () => {
  const app = at(runCopies(makeApp({ as: TECH })), '2027-07-15');
  const r = app.call('calendarStep', 'skip').value;
  assert.match(r.message, /^Skipped for 2027-28\./);
  assert.deepStrictEqual(plain(r.state.step.choice).state, 'skip');
  assert.deepStrictEqual(app.rows('Summer_Steps').map((x) => [x.schoolYear, x.step, x.state, x.tech]), [['2027-28', 'calendar', 'skip', TECH]]);
  const log = app.rows('Log').filter((x) => x.action === 'School calendar step');
  assert.deepStrictEqual([log.length, log[0].field, log[0].old, log[0]['new']], [1, 'summer step', 'School calendar for next year (2027-28): not chosen', 'School calendar for next year (2027-28): Skip this year']);
  app.call('calendarStep', 'skip');
  assert.strictEqual(app.rows('Log').filter((x) => x.action === 'School calendar step').length, 1);
  const seen = rollover(app.as(ADMIN)).calendar;
  assert.deepStrictEqual([seen.choice.state, seen.choice.tech, seen.names[TECH]], ['skip', TECH, 'Andrea Stella']);
  app.as(TECH).call('calendarStep', '');
  assert.strictEqual(app.rows('Summer_Steps').length, 0);
  assert.strictEqual(app.rows('Log').filter((x) => x.action === 'School calendar step').length, 2);
  assert.match(app.call('calendarStep', 'done').error, /loaded or skipped: pick Skip this year/);
});

test('an admin may skip it from Management → Rollover too, and it is the same choice', () => {
  const app = at(runCopies(makeApp({ as: ADMIN })), '2027-07-15');
  const r = app.call('summerStep', 'calendar', 'skip').value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.state.calendar.choice.state, 'skip');
  assert.strictEqual(r.state.steps.length, 6);
  assert.strictEqual(app.as(TECH).call('calendarState').value.step.choice.tech, ADMIN);
});

test('the other steps keep their permissions: a technician cannot choose, run or read them', () => {
  const app = at(runCopies(makeApp({ as: TECH })), '2027-09-02');
  for (const [fn, args] of [['summerState', []], ['summerStep', ['incoming', 'skip']], ['runSummerWrite', ['advanceGrades', {}]]]) {
    assert.match(app.call(fn, ...args).error, /Only admins/, fn);
  }
  assert.ok(app.call('calendarState').value.step, 'but the calendar step is on the page every technician has');
});

test('no step-0 finding in the Audit: skipping or never loading a calendar is allowed', () => {
  const app = at(runCopies(makeApp({ as: ADMIN })), '2027-09-02');
  const a = app.call('auditList', '').value;
  assert.ok(!a.findings.some((f) => /calendar/i.test(f.id) || /School calendar/.test(f.text)));
});
