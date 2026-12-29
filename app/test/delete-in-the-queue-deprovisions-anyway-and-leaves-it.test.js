// Deleting more than "Big change from" devices goes through the Waiting queue. The drain keeps the single-device path's rules: a blank
// Google Admin refuses does not stop the deprovision (rule 83), and once the deprovision took, the delete is finished: the device leaves
// Waiting, the refused blank is not one more failed write toward the switch-off (rule 72), and the names left on it are one Log note.
// A deprovision that timed out but landed does not strand the device either: the next try looks at the device in Google Admin first.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const setup = () => runCopies(makeApp({ as: ADMIN }));
function npsWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, n);
}
const google = (app, serial) => Object.assign({ annotatedUser: '', annotatedLocation: '', annotatedAssetId: '', notes: '' }, app.ctx.Services.gadmin().getDevice(serial));
const bulkDelete = (app, list) => app.call('runBulk', 'delete', 'broken: test', list.map((d) => d.serial).join(' '), { warrantyOk: true }).value;

test('a deleted device deprovisioned anyway after a refused blank leaves the queue, with one Log note, and the switch stays on', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const r = bulkDelete(app, list);
  assert.ok(r.ok, r.message);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevices', status: 400, times: 1 }); // the one patch call of this round: every blank refused
  drainQueue(app);
  list.forEach((d) => assert.strictEqual(google(app, d.serial).status, 'DEPROVISIONED', d.serial));
  assert.strictEqual(app.rows('Log').filter((l) => l.system === 'Note' && l.txId === r.txId).length, 30, 'one note for each, saying what was left on it');
  assert.strictEqual(app.rows('Waiting').length, 0, 'finished: nothing waits');
  assert.strictEqual(app.ctx.Actions.writes().on, true, 'a refused blank on a device that was deprovisioned is not a run of failed writes');
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0);
  // the delete can be undone and the serials removed for good now that nothing waits
  assert.ok(!app.call('undoPreview', r.txId).value.blocked);
});

test('a refused blank on a device Google Admin had already deprovisioned is finished too, with its note', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  const g = app.ctx.Services.gadmin();
  // Google shows them deprovisioned and the copy says so; their names are still there to blank
  list.forEach((d) => g.deprovisionDevice(d.serial, 'retiring_device'));
  runCopies(app, ['gadminDevices']);
  const r = bulkDelete(app, list);
  assert.ok(r.ok, r.message);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevices', status: 400, times: 1 });
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(app.ctx.Actions.writes().on, true);
});

test('a deprovision that timed out but landed is cleared by the next try: Google Admin is looked at before it is sent again', () => {
  const app = setup().district({ failStop: '100' });
  const list = npsWithCopy(app, 30);
  const r = bulkDelete(app, list);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'deprovisionDevices', status: 'timeout', times: 1 });
  drainQueue(app);
  list.forEach((d) => assert.strictEqual(google(app, d.serial).status, 'DEPROVISIONED', 'the timed-out call did deprovision them'));
  assert.strictEqual(app.rows('Waiting').length, 30, 'no clear answer: they wait for a second try');
  assert.ok(app.rows('Waiting').every((w) => /No clear answer/.test(w.error)));
  app.ctx.FakeControl.resetCalls();
  const c = app.call('catchUpGAdmin').value;
  assert.strictEqual(app.rows('Waiting').length, 0, c.message);
  assert.strictEqual(app.ctx.FakeControl.callCount('gadmin', 'deprovisionDevices'), 0, 'nothing is deprovisioned twice: Google Admin showed them done');
  assert.strictEqual(app.ctx.Actions.writes().on, true);
  assert.ok(!app.call('undoPreview', r.txId).value.blocked);
});

test('a deprovision Google Admin refuses because the device was deprovisioned by hand since the nightly copy counts as done', () => {
  const app = setup();
  const list = npsWithCopy(app, 30);
  bulkDelete(app, list);
  const g = app.ctx.Services.gadmin();
  g.deprovisionDevice(list[0].serial, 'retiring_device'); // someone did it in Google Admin; the copy still says ACTIVE
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0, 'it does not stay waiting with "Illegal device state transition"');
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0);
});
