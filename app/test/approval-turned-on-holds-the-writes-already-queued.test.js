// A write queued while approval was not needed is held for an admin's approval once approval is turned on: switching writes on does not write it.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

test('rows queued before approval was turned on wait for an Approve, are listed as needing it, and are written after it', () => {
  const app = fresh();
  const [a, b] = assigned(app, 2);
  app.ok('setGAdminWrites', false, 'first week prep');
  app.ok('unassignDevice', a.serial, {});
  app.ok('saveDistrict', { needApproval: 'yes' });
  app.ok('unassignDevice', b.serial, {});
  app.ok('setGAdminWrites', true, '');
  app.drain();
  assert.notStrictEqual(app.google(a.serial).annotatedUser, '', 'queued before: not written without an Approve');
  assert.notStrictEqual(app.google(b.serial).annotatedUser, '', 'queued after: waits too');
  const list = app.ok('waitingWrites');
  assert.deepStrictEqual(list.devices.map((d) => d.approval), ['wait', 'wait']);
  assert.strictEqual(list.progress.approval, 2);
  app.ok('approveWaiting', null);
  app.drain();
  assert.strictEqual(app.google(a.serial).annotatedUser, '');
  assert.strictEqual(app.google(b.serial).annotatedUser, '');
});
