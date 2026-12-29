// ADR-0005 rule 83 (jbromberg, 2026-12-22): a refused blank does not stop a delete. The tool deprovisions anyway and saves the names
// that were left on the device as one Log note in the master record, shown in the device's history on its page; there is no Audit
// finding for it. Rule 58 still holds: a failed deprovision is retried (Retry Google Admin).
'use strict';

const assert = require('assert');
const { drainQueue } = require('../local/queue');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').filter((d) => d.serial === s);
  app.tx = (id) => app.rows('Log').filter((l) => l.txId === id);
  return app;
}
// An NPS Chromebook that Google Admin lists with an annotated user, location and Asset ID (invented values).
function named(app) {
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && app.g.getDevice(x.serial));
  assert.ok(d, 'the fixtures have an NPS assigned Chromebook');
  app.g.patchDevice(d.serial, { annotatedUser: 'Pat Example (7)', annotatedLocation: 'Room 9', annotatedAssetId: 'ZZ99' });
  runCopies(app, ['gadminDevices']);
  return app.dev(d.serial);
}
const notes = (app, txId) => app.tx(txId).filter((l) => l.system === 'Note');

test('a refused blank: the device is deprovisioned anyway, and one Log note names what was left on it', () => {
  const app = fresh();
  const d = named(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const r = app.call('deleteDevice', d.serial, 'lost: left on the bus').value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.g.getDevice(d.serial).status, 'DEPROVISIONED', 'the deprovision was not held back');
  const gl = app.tx(r.txId).filter((l) => l.system === 'GAdmin');
  assert.ok(gl.some((l) => l.field === 'annotatedUser' && l.result === 'refused'), 'the refused blank is in the Log');
  assert.ok(gl.some((l) => l.field === 'deprovision' && l.result === 'done'));
  const n = notes(app, r.txId);
  assert.strictEqual(n.length, 1, 'one note');
  assert.strictEqual(n[0].serial, d.serial);
  assert.strictEqual(n[0].action, 'Delete');
  assert.match(n[0]['new'], /would not blank/);
  ['Pat Example (7)', 'Room 9', 'ZZ99'].forEach((v) => assert.ok(n[0]['new'].indexOf(v) >= 0, 'the note names ' + v + ': ' + n[0]['new']));
  assert.match(r.message, /deprovisioned anyway/);
  assert.match(r.message, /note in its history/);
});

test('the note is in the device page history, in the delete\'s own transaction', () => {
  const app = fresh();
  const d = named(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const r = app.call('deleteDevice', d.serial, 'e-waste').value;
  const page = app.call('devicePage', d.serial).value;
  const row = page.log.find((l) => l.system === 'Note');
  assert.ok(row, 'devicePage().log carries the note');
  assert.strictEqual(row.txId, r.txId);
  assert.match(row['new'], /Left on it/);
});

test('no Audit finding is raised for a deprovisioned device that still names a user, and the Log has the note once', () => {
  const app = fresh();
  const d = named(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  app.call('deleteDevice', d.serial, 'e-waste');
  runCopies(app, ['gadminDevices']);
  const a = app.call('auditList', '').value;
  assert.ok(!a.findings.some((f) => f.check === 'deletedActive' && f.serial === d.serial), 'no finding');
  assert.ok(!a.findings.some((f) => /still names/.test(f.text)), 'no "still names" text anywhere');
  assert.strictEqual(app.rows('Log').filter((l) => l.system === 'Note' && l.serial === d.serial).length, 1);
});

test('an unanswered blank (a server error) is noted too, and says it may still be there', () => {
  const app = fresh();
  const d = named(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 500, times: 1 });
  const r = app.call('deleteDevice', d.serial, 'lost').value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(app.g.getDevice(d.serial).status, 'DEPROVISIONED');
  const n = notes(app, r.txId);
  assert.strictEqual(n.length, 1);
  assert.match(n[0]['new'], /did not say whether/);
});

test('a blank that works writes no note', () => {
  const app = fresh();
  const d = named(app);
  const r = app.call('deleteDevice', d.serial, 'lost').value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(notes(app, r.txId).length, 0);
  assert.doesNotMatch(r.message, /anyway/);
});

test('a device that is already deprovisioned and cannot be blanked is noted too; its delete is not held', () => {
  const app = fresh();
  const d = named(app);
  app.g.deprovisionDevice(d.serial, 'retiring_device');
  runCopies(app, ['gadminDevices']);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const r = app.call('deleteDevice', d.serial, 'e-waste').value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(notes(app, r.txId).length, 1);
  assert.ok(!app.tx(r.txId).some((l) => l.field === 'deprovision'), 'no second deprovision');
});

test('with Google Admin writes off nothing is written, so there is no note yet; the catch-up that meets a refused blank writes it then', () => {
  const app = fresh(ADMIN);
  const d = named(app);
  app.call('setGAdminWrites', false, 'Google outage');
  const r = app.call('deleteDevice', d.serial, 'lost').value;
  assert.strictEqual(r.devices[0].gadmin, 'waiting');
  assert.strictEqual(notes(app, r.txId).length, 0);
  app.call('setGAdminWrites', true);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const c = app.call('catchUpGAdmin').value;
  assert.strictEqual(c.ok, true, JSON.stringify(c));
  drainQueue(app); // the catch-up hands its writes to the Waiting queue's job (T75)
  assert.strictEqual(app.g.getDevice(d.serial).status, 'DEPROVISIONED');
  const later = app.rows('Log').filter((l) => l.system === 'Note' && l.serial === d.serial);
  assert.strictEqual(later.length, 1);
  // the drain logs under the transaction that queued the write (T75), so the note sits with the delete's other rows
  assert.strictEqual(later[0].txId, r.txId);
  assert.strictEqual(later[0].action, 'Delete');
});

test('Bulk delete: a refused blank on one device deprovisions it anyway and notes it', () => {
  const app = fresh(ADMIN);
  const d = named(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const done = app.call('runBulk', 'delete', 'lost: cart never came back', d.serial).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.g.getDevice(d.serial).status, 'DEPROVISIONED');
  assert.strictEqual(notes(app, done.txId).length, 1);
});

test('Undo of the delete ignores the note: the device comes back as a bare spare', () => {
  const app = fresh();
  const d = named(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const r = app.call('deleteDevice', d.serial, 'lost').value;
  const u = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.strictEqual(app.dev(d.serial).role, 'spare');
  assert.strictEqual(app.dev(d.serial).person, '');
});
