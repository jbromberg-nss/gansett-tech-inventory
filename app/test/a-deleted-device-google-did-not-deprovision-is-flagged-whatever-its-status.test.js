// "Deleted device still active in Google Admin" looks at every status but DEPROVISIONED: a lost Chromebook is DISABLED in Google Admin before it
// is deleted, so a deprovision that failed on it is a finding too. A delete that still waits in the queue is no finding (it is about to be written).
'use strict';

const assert = require('assert');
const { fresh, assigned, show } = require('./writes-helpers');

function deleteWhileGoogleFails(status) {
  const app = fresh();
  const d = assigned(app)[0];
  const store = app.ctx.fakeData_(), rec = store.get('gadminDevices', d.serial);
  rec.status = status; store.put('gadminDevices', d.serial, rec);
  app.night();
  app.fail('deprovisionDevices', 503);
  app.ok('deleteDevice', d.serial, 'lost', { suspendedOk: true });
  assert.strictEqual(app.waiting(d.serial).length, 1, 'the delete that did not finish waits in the queue, tried again tonight');
  assert.ok(!app.findings(d.serial).some((f) => f.check === 'deletedActive'), 'and while it waits it is no finding');
  app.ok('rejectWaiting', [d.serial]); // an admin gives up on it
  app.night();
  return { app, d };
}

test('a deleted ACTIVE device that was not deprovisioned is found', () => {
  const { app, d } = deleteWhileGoogleFails('ACTIVE');
  assert.ok(app.findings(d.serial).some((f) => f.check === 'deletedActive'), show(app.findings(d.serial)));
});

test('a deleted DISABLED device that was not deprovisioned is found, and says what Google Admin shows', () => {
  const { app, d } = deleteWhileGoogleFails('DISABLED');
  const f = app.findings(d.serial).find((x) => x.check === 'deletedActive');
  assert.ok(f, 'nothing says so: ' + show(app.findings(d.serial)));
  assert.match(f.text, /shows it disabled/);
});

test('a delete that still waits for approval is no finding yet', () => {
  const app = fresh({ needApproval: 'yes', liveFrom: '2026-12-08' });
  const d = assigned(app)[0];
  app.ok('deleteDevice', d.serial, 'e-waste', { warrantyOk: true });
  app.night();
  assert.strictEqual(app.waiting(d.serial).length, 1);
  assert.ok(!app.findings(d.serial).some((f) => f.check === 'deletedActive'), show(app.findings(d.serial)));
});
