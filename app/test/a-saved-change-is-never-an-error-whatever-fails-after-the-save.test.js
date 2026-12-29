// Once a change is saved (the record, its Log and its Waiting rows are one commit), nothing that goes wrong after that may turn the answer into
// an error: the technician reads "Saved. Google Admin waits in the queue" and why, the queue starts itself, every queued device has its "waiting"
// Log row from the moment of the save, and the one-minute heartbeat picks up a due row nobody is working on, also after a killed execution.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

const busy = (a) => a.ctx.Debug.userError('Busy: another change is being saved. Try again.');
const waitingLog = (app, serial) => app.log(serial).filter((l) => l.system === 'GAdmin' && l.result === 'waiting');

test('a lock that stays busy at the claim leaves a saved change saved, says it waits in the queue and starts the queue', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.starts.push((a) => { a.ctx.GAdminQueue.claim_ = function () { throw busy(a); }; });
  const r = app.call('unassignDevice', d.serial, {});
  app.starts.length = 0;
  assert.ok(!r.error, 'the technician is told "' + r.error + '" for a change that was saved');
  assert.strictEqual(r.value.ok, true);
  assert.match(r.value.message, /^Saved\. Google Admin is busy .* waits in the queue/);
  assert.strictEqual(app.dev(d.serial).person, '', 'the record has the change');
  assert.strictEqual(app.waiting(d.serial).length, 1);
  assert.ok(waitingLog(app, d.serial).length >= 1, 'the Log says what waits, from the save');
  assert.ok(app.ctx.Jobs.running().length > 0, 'the queue started itself');
  app.drain();
  assert.strictEqual(app.waiting().length, 0);
  assert.strictEqual(app.google(d.serial).annotatedUser, '');
});

test('an error nothing caught after the save is told as "waits in the queue", with the reason, never as an error', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.starts.push((a) => { a.ctx.GAdminQueue.run_ = function () { throw new Error('Service Spreadsheets failed while reading'); }; });
  const r = app.call('unassignDevice', d.serial, {});
  app.starts.length = 0;
  assert.ok(!r.error, 'told: ' + r.error);
  assert.match(r.value.message, /^Saved\. Google Admin could not be written to just now .*waits in the queue and is written by itself within a few minutes/);
  assert.strictEqual(r.value.devices[0].gadmin, 'waiting');
  assert.ok(app.ctx.Jobs.running().length > 0, 'the queue started itself');
  app.drain();
  assert.strictEqual(app.waiting().length, 0);
});

test('a later round of a 25-device change that cannot start leaves the rest in the queue, logged, and the run is written within minutes', () => {
  const app = fresh();
  const list = assigned(app, 25).map((d) => d.serial);
  let n = 0;
  app.starts.push((a) => { const c = a.ctx.GAdminQueue.claim_; a.ctx.GAdminQueue.claim_ = function () { if (++n === 2) throw busy(a); return c.call(this); }; });
  const r = app.call('runBulk', 'unassign', '', list.join(' '));
  app.starts.length = 0;
  assert.ok(!r.error, 'told: ' + r.error);
  assert.strictEqual(app.waiting().length, 20, 'round one (5 devices) was written, the other 20 wait');
  list.forEach((s) => assert.ok(waitingLog(app, s).length >= 1, s + ' has its "waiting" Log row from the save'));
  assert.ok(app.ctx.Jobs.running().length > 0);
  for (let i = 0; i < 10; i++) { app.tick(60000); app.drain(); }
  assert.strictEqual(app.waiting().length, 0);
  list.forEach((s) => assert.strictEqual(app.google(s).annotatedUser, '', s));
});

test('the heartbeat writes a saved change nobody is working on, also after an execution killed while it held the claim', () => {
  const app = fresh();
  const d = assigned(app)[0];
  // killed after Google Admin took the write and before the results were saved: no release, no kick, no answer
  app.starts.push((a) => { a.ctx.GAdminQueue.save_ = function () { throw new Error('killed'); }; a.ctx.GAdminQueue.release_ = function () {}; });
  app.call('unassignDevice', d.serial, {});
  app.starts.length = 0;
  assert.strictEqual(app.waiting().length, 1, 'the row is in the queue');
  app.tick(60000); app.drain();
  assert.strictEqual(app.waiting().length, 1, 'a row that has waited under a minute is left to the call that saved it');
  for (let i = 0; i < 10; i++) { app.tick(60000); app.drain(); }
  assert.strictEqual(app.waiting().length, 0, 'ten minutes of heartbeats later the row is written');
  assert.strictEqual(app.ctx.Settings.get('GADMIN_DRAINING'), '', 'and the claim is let go');
});

test('the heartbeat leaves a row alone that was tried and failed: that is the retry rules\' (tonight, Retry, three tries)', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.fail('patchDevice', 500, 20);
  app.fail('patchDevices', 500, 20);
  app.call('unassignDevice', d.serial, {});
  const tries = () => Number((app.waiting(d.serial)[0] || {}).tries) || 0;
  const t0 = tries();
  assert.ok(app.waiting(d.serial).length === 1 && t0 >= 1, 'it was tried at once and failed');
  for (let i = 0; i < 8; i++) { app.tick(60000); app.drain(); }
  assert.strictEqual(tries(), t0, 'no heartbeat tried it again');
});
