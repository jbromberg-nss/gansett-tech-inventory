// Review round 3, year part m7. "Devices of the leaving classes become spares" counts a class as having left a school while at least half its
// devices sit at the old school. Halfway through (old devices turned into spares, students handed new ones at the new school) the rest fell
// below half, the step read "No device is assigned to a class that has left", and each remaining device became its own stray finding.
// The spares the step already made (their annotated user is the District's spare text) count as members of their class.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const classOf = (app, email) => app.ctx.Core.classYearFromEmail(email);

function classMovedUp() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  const S = app.ctx.Store;
  const rows = S.read('People').filter((p) => p.role === 'student' && classOf(app, p.email) === 2035 && p.school === 'NES');
  S.commit({ updates: rows.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { school: 'NPS', orgUnit: '/NPS/Students/2035' }) })) });
  return app;
}
const leaving = (app, school) => app.call('summerState', school).value.steps.find((s) => s.id === 'leavingSpares');

test('after most of a class has become spares and been handed new devices at the new school, the rest of the class is still on the list', () => {
  const app = classMovedUp();
  const before = leaving(app, 'NES').rows.filter((r) => r.classYear === 2035);
  assert.ok(before.length >= 6, 'the class of 2035 holds devices at NES: ' + before.length);
  const S = app.ctx.Store, gc = S.read('GAdmin_Copy'), devices = S.read('Devices');
  const done = before.slice(0, Math.ceil(before.length * 0.6));
  const updates = [], appends = [];
  done.forEach((r, i) => {
    const dv = devices.find((d) => d.serial === r.serial), c = gc.find((x) => x.serial === r.serial);
    updates.push({ tab: 'Devices', row: dv._row, record: Object.assign({}, dv, { role: 'spare', person: '' }) });
    if (c) updates.push({ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, { annotatedUser: 'Spare from Class of 2035' }) });
    // the student now holds a new device at NPS
    appends.push({ tab: 'Devices', record: { serial: 'NEW' + i, school: 'NPS', role: 'assigned', person: r.person, model: 'Chromebook', updated: '2027-09-01T10:00:00.000Z' } });
  });
  S.commit({ updates, appends });
  const rest = leaving(app, 'NES').rows.filter((r) => r.classYear === 2035);
  assert.strictEqual(rest.length, before.length - done.length, 'the devices not yet turned into spares are still on the step: ' + rest.length + ' of ' + (before.length - done.length));
  assert.ok(rest.every((r) => /has left NES for NPS/.test(r.why)));
});
