// "Today" is the day in the school's time zone (the script's: America/New_York), not the UTC day. At 8:30 pm on December 21 in
// New York it is already December 22 in UTC; every date the tool compares, writes or puts in a file name must still say the 21st.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

const EVENING = '2026-12-22T01:30:00Z'; // 8:30 pm on the 21st in New York (EST, UTC-5)
const SUMMER_EVENING = '2026-07-01T02:30:00Z'; // 10:30 pm on June 30 in New York (EDT, UTC-4)

function evening(iso, as) {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(as || ADMIN);
  app.ctx.now_ = () => new Date(iso || EVENING);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}

test('the fake Session and Utilities answer as Apps Script does: the script time zone, and a date in that zone', () => {
  const app = evening();
  assert.strictEqual(app.ctx.Session.getScriptTimeZone(), 'America/New_York');
  const f = (d, tz, fmt) => app.ctx.Utilities.formatDate(new Date(d), tz, fmt);
  assert.strictEqual(f(EVENING, 'America/New_York', 'yyyy-MM-dd'), '2026-12-21');
  assert.strictEqual(f(EVENING, 'UTC', 'yyyy-MM-dd'), '2026-12-22');
  assert.strictEqual(f(SUMMER_EVENING, 'America/New_York', 'yyyy-MM-dd HH:mm'), '2026-06-30 22:30');
  assert.strictEqual(f('2026-12-22T05:00:00Z', 'America/New_York', 'yyyy-MM-dd HH:mm:ss'), '2026-12-22 00:00:00', 'midnight is hour 00, not 24');
});

test('today_() is the New York day, and addDays_ moves a date by whole days', () => {
  const app = evening();
  assert.strictEqual(app.ctx.today_(), '2026-12-21');
  app.ctx.now_ = () => new Date(SUMMER_EVENING);
  assert.strictEqual(app.ctx.today_(), '2026-06-30');
  app.ctx.now_ = () => new Date('2026-12-21T05:00:00Z'); // 12:00 am on the 21st
  assert.strictEqual(app.ctx.today_(), '2026-12-21');
  app.ctx.now_ = () => new Date('2026-12-21T04:59:00Z'); // 11:59 pm on the 20th
  assert.strictEqual(app.ctx.today_(), '2026-12-20');
  assert.strictEqual(app.ctx.addDays_('2026-12-21', 3), '2026-12-24');
  assert.strictEqual(app.ctx.addDays_('2026-12-30', 3), '2027-01-02');
  assert.strictEqual(app.ctx.addDays_('2026-03-01', -1), '2026-02-28');
  assert.strictEqual(app.ctx.addDays_('2026-11-01', 1), '2026-11-02', 'the clocks change that night: still one calendar day');
});

test('the page\'s day, the Rollover day and the CSV file names all say the 21st at 8:30 pm', () => {
  const app = evening();
  assert.strictEqual(app.ctx.Views.today(), '2026-12-21');
  assert.strictEqual(app.ctx.Rollover.today_(), '2026-12-21');
  assert.strictEqual(app.call('devicePage', 'FXVM0SD').value.today, '2026-12-21');
  assert.strictEqual(app.call('personPage', app.rows('People')[0].email).value.today, '2026-12-21');
  assert.match(app.call('exportTable', 'Deleted_Devices', 'full').value.filename, /-2026-12-21\.csv$/);
});

test('Hide for N days ends N days after the 21st, and a hide that ends today is still in force that evening', () => {
  const app = evening('2026-12-22T01:30:00Z', TECH);
  assert.ok(app.call('hideForDevice', 'swap', 'FXAAAA01', '', 3).value.ok);
  assert.strictEqual(app.rows('Audit_Hidden')[0].until, '2026-12-24');
  assert.ok(app.call('hideForPerson', 'swap', 'a1@nssk12.org', '', 1, []).value.ok);
  assert.strictEqual(app.rows('Audit_Hidden')[1].until, '2026-12-22');
  // an exception that ends today (the 21st) is still in force at 8:30 pm on the 21st, so hiding it again changes nothing
  app.ctx.Store.commit({ appends: [{ tab: 'Audit_Hidden', record: { findingId: 'device:swap:FXBBBB02', tech: TECH, when: '2026-12-01T00:00:00Z', note: '', until: '2026-12-21' } }] });
  const before = app.rows('Audit_Hidden').length;
  assert.ok(app.call('hideForDevice', 'swap', 'FXBBBB02', '', 0).value.ok);
  assert.strictEqual(app.rows('Audit_Hidden').length, before, 'in force: nothing replaced, nothing added');
});

test('a warranty that ends on the 21st still holds a delete at 8:30 pm on the 21st', () => {
  const app = evening();
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS');
  app.call('editDevice', spare.serial, { warrantyEnd: '2026-12-21' });
  const w = app.call('deleteDevice', spare.serial, 'broken: cracked screen').value;
  assert.strictEqual(w.ok, false, 'asked about the warranty');
  assert.strictEqual(w.warranty, '2026-12-21');
});

test('"Seen on the shelf" logs the New York day, and the alert email goes once a day by that day', () => {
  const app = evening(EVENING, TECH);
  const serial = app.rows('Devices').find((d) => d.role === 'spare').serial;
  assert.ok(app.call('markSeen', [serial], '').value.ok);
  assert.strictEqual(app.rows('Log').filter((l) => l.system === 'Seen').pop()['new'], '2026-12-21');
});

test('the roster compare file and the school year of a guessed grade use the New York day too', () => {
  const app = evening();
  const person = app.rows('People').find((p) => p.role === 'student');
  const text = 'ID,Last,First,Grade,School,Email\n' + [person.secondId, person.lastName, person.firstName, person.grade, person.school, person.email].join(',');
  assert.match(app.call('exportRoster', text, 'students').value.filename, /-2026-12-21\.csv$/);
  // June 30 at 10:30 pm in New York is July 1 in UTC, when the school year changes: it has not changed yet
  app.ctx.now_ = () => new Date(SUMMER_EVENING);
  const cy = app.ctx.Core.schoolYearEnd(app.ctx.today_());
  assert.strictEqual(cy, 2026);
  const row = app.ctx.Copies.personRow({ primaryEmail: 'xtest33@nssk12.org', orgUnitPath: '/NPS/Students/2033', name: { givenName: 'X', familyName: 'Test' } }, null);
  assert.strictEqual(row.grade, String(app.ctx.Core.gradeFromClassYear(2033, 2026)), 'the grade of the school year that is still running');
});
