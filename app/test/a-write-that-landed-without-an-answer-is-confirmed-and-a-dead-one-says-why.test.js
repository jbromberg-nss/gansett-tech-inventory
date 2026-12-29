// The Log is the audit trail of Google Admin writes: a write whose answer was lost is confirmed when the retry finds it in place, and a queued
// write that can never be written leaves the queue with one Log row saying why (it does not stay "waiting" for good).
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

test('a retry that finds a lost-answer write already in place confirms it in the Log and Audit stops asking', () => {
  const app = fresh();
  const s = assigned(app, 1)[0].serial;
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 'timeout', times: 1 }); // the write lands, the answer does not come
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'moveDevices', status: 'timeout', times: 1 });
  app.ok('unassignDevice', s, {});
  assert.strictEqual(app.google(s).annotatedUser, '', 'the user did land in Google Admin');
  app.tick(5 * 60000); app.ok('catchUpGAdmin');
  assert.strictEqual(app.waiting().length, 0);
  const rows = app.log(s).filter((l) => l.system === 'GAdmin' && l.field === 'annotatedUser');
  assert.ok(rows.some((l) => l.result === 'done'), 'the Log says it is in place: ' + rows.map((l) => l.result).join(','));
  assert.strictEqual(app.findings(s).filter((f) => f.check === 'earlierChange').length, 0);
  assert.strictEqual(app.rows('GAdmin_Copy').find((c) => c.serial === s).annotatedUser, '', 'the copy knows it too');
});

test('a queued write for a device Google Admin shows deprovisioned ends with a Log row that says so, and the list says it before', () => {
  const app = fresh();
  const s = assigned(app, 1)[0].serial;
  app.ok('deleteDevice', s, 'other: test', { warrantyOk: true, confirmed: true });
  app.ok('setGAdminWrites', false, 'maintenance');
  app.ok('undeleteDevice', s, {});
  const d = app.ok('waitingWrites').devices.filter((x) => x.serial === s)[0];
  assert.strictEqual(d.deprovisioned, true, 'the list says this write can never be written');
  app.ok('setGAdminWrites', true, ''); app.drain();
  assert.strictEqual(app.waiting().length, 0);
  const rows = app.log(s).filter((l) => l.system === 'GAdmin' && l.action === 'Undelete');
  const why = rows.filter((l) => l.field === 'write');
  assert.strictEqual(why.length, 1);
  assert.match(why[0]['new'], /^not written: Google Admin shows it deprovisioned/);
  assert.ok(rows.some((l) => l.result === 'waiting'), 'the waiting rows are there too: the Log page hides them once the field has an answer');
});

test('every device of a bulk run has its waiting Log row from the save, including the ones written at once', () => {
  const app = fresh();
  const list = assigned(app, 6).map((d) => d.serial);
  app.ok('runBulk', 'unassign', '', list.join(' '));
  list.forEach((s) => {
    const mine = app.log(s).filter((l) => l.system === 'GAdmin' && l.field === 'annotatedUser');
    assert.deepStrictEqual(mine.map((l) => l.result), ['waiting', 'done'], s + ': the waiting row comes first, the result after it');
  });
});
