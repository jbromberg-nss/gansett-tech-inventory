// Review round 3, year part m1. Google Admin keeps 30 days of activity, so after a summer nothing has a last active day, and the idle check
// listed every assigned device that nobody had signed in to yet ("has no active day in Google Admin") on school day 2, without counting
// any school days. Idle and unused now count school days from the later of the quiet window's end and the day the device was added.
'use strict';

const assert = require('assert');
const { world, ROOT, fs } = require('./year-world');

function secondYear() {
  const app = world({ start: '2027-08-20T15:00:00Z' });
  const add = (d, n) => app.ctx.addDays_(d, n);
  const cal = fs.readFileSync(ROOT + '/fixtures/school-calendar-2026-27.csv', 'utf8').split(/\r?\n/).filter((l) => !/make-up/.test(l)).join('\n')
    .replace(/(20\d\d-\d\d-\d\d)/g, (m) => add(m, 364)); // the same year a year later: first day 2027-08-31
  app.at('2027-08-20', 10);
  app.fresh('saveCalendar', cal);
  return app;
}

test('school day 2 does not list every assigned device as idle, and a device nobody signs in to is idle after 20 school days', () => {
  const app = secondYear();
  const assigned = app.rows('Devices').filter((d) => d.role === 'assigned' && d.person && app.gdev(d.serial)).length;
  assert.ok(assigned > 100, 'many assigned Chromebooks in the sample: ' + assigned);
  app.nightly('2027-08-30');
  assert.strictEqual(app.count().idle || 0, 0, 'quiet window: the usage checks are off');
  app.nightly('2027-09-01'); // school day 2: Google Admin's 30 days of activity hold nothing yet
  const day2 = app.audit().findings.filter((f) => f.check === 'idle' && !f.hidden);
  assert.ok(day2.length <= 5, day2.length + ' idle findings on school day 2, e.g. ' + (day2[0] && day2[0].text));
  app.nightly('2027-10-05'); // well past 20 school days with nobody signed in: they count now
  const later = app.audit().findings.filter((f) => f.check === 'idle' && !f.hidden);
  assert.ok(later.length > assigned / 2, 'a device nobody signed in to for 20 school days is idle: ' + later.length + ' of ' + assigned);
  const t = later.find((f) => /has no active day in Google Admin/.test(f.text));
  assert.ok(t && /school days since school started on 2027-08-31/.test(t.text), 'the finding says what it counted from: ' + (t && t.text));
});

test('a device added after school started counts its idle days from the day it was added', () => {
  const app = secondYear();
  app.nightly('2027-08-30');
  app.nightly('2027-10-05');
  const idle = app.audit().findings.filter((f) => f.check === 'idle' && !f.hidden && /has no active day/.test(f.text));
  assert.ok(idle.length > 0);
  const serial = idle[0].serial;
  // The device was added on 2027-09-30: five school days before the audit, so it is not idle yet.
  const S = app.ctx.Store;
  app.at('2027-09-30', 10);
  app.newExecution();
  S.withLock(() => { const tx = S.tx('astella@nssk12.org', 'Add device'); tx.log({ serial, system: 'Record', field: 'inventory', old: '', 'new': 'in' }); S.commit(tx); });
  app.at('2027-10-05', 10);
  const now = app.audit().findings.filter((f) => f.check === 'idle' && !f.hidden && f.serial === serial);
  assert.deepStrictEqual(now.map((f) => f.text), [], 'added on 2027-09-30, it has had 4 school days, not 20');
});
