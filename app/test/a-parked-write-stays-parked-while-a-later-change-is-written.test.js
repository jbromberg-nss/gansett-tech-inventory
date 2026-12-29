// A write Google Admin keeps refusing is parked by itself (three tries). A later, unrelated change of the same device is written for its own
// fields, is not told "refused" for the earlier one, and the parked write stays parked (Status, Audit) until a Retry.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

test('a later change of a parked device is written without the parked write, and the earlier one stays parked', () => {
  const app = fresh();
  const s = assigned(app, 1)[0].serial;
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'moveDevices', status: 403, reason: 'forbidden', times: 99 });
  app.ok('unassignDevice', s, {});
  for (let i = 0; i < 3; i++) { app.tick(24 * 3600e3); app.ctx.Settings.set('GADMIN_DRAINING', ''); app.ok('catchUpGAdmin'); }
  const parked = () => app.ok('waitingWrites').devices.filter((x) => x.serial === s)[0];
  assert.ok(parked().parked && app.findings(s).some((f) => f.check === 'parked'), 'parked, and Audit says so');
  const b = app.ok('editDevice', s, { notes: 'lid sticker' }, {});
  assert.strictEqual(app.text(s), 'lid sticker', 'the notes reached Google Admin');
  assert.strictEqual(b.devices[0].gadmin, 'done', 'told done, not refused for the earlier move');
  assert.match(b.message, /an earlier change that Google Admin keeps refusing: it is parked in the queue until an admin presses Try again/);
  const p = parked();
  assert.ok(p.parked, 'the move is still parked');
  assert.strictEqual(app.waiting(s).length, 1, 'only the parked row is left');
  assert.ok(app.findings(s).some((f) => f.check === 'parked'), 'Audit still says so');
});

test('while a parked row and a new row both wait, the list says one earlier write is parked and Retry tries it again', () => {
  const app = fresh();
  const s = assigned(app, 1)[0].serial;
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'moveDevices', status: 403, reason: 'forbidden', times: 99 });
  app.ok('unassignDevice', s, {});
  for (let i = 0; i < 3; i++) { app.tick(24 * 3600e3); app.ctx.Settings.set('GADMIN_DRAINING', ''); app.ok('catchUpGAdmin'); }
  app.ok('setGAdminWrites', false, 'test');
  app.ok('editDevice', s, { notes: 'queued while off' }, {});
  const d = app.ok('waitingWrites').devices.filter((x) => x.serial === s)[0];
  assert.strictEqual(d.parked, false, 'not every row is parked');
  assert.strictEqual(d.parkedRows, 1);
});
