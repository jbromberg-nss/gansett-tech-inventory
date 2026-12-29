// Rule 89: one device of a run can be undone alone from its own page. A device whose write still waits can be undone too (owner decision,
// 2026-12-28): the Undo puts its record back and takes its waiting write out of the queue, in one save. The only thing that holds an Undo
// back is a drain that has the claim, since a write may be on its way.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
function npsWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, n);
}

function runWithOneFailure() {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = npsWithCopy(app, 30);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok, r.message);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 400, times: 1, skip: 3 });
  drainQueue(app);
  const left = app.rows('Waiting').map((w) => w.serial);
  assert.strictEqual(left.length, 1);
  return { app, r, list, waits: left[0], written: list.map((d) => d.serial).find((s) => left.indexOf(s) < 0) };
}

test('a written device of a big run can be undone alone while another device of the run still waits', () => {
  const { app, r, written } = runWithOneFailure();
  const pre = app.call('undoPreview', r.txId, written).value;
  assert.ok(!pre.blocked, 'preview for ' + written + ': ' + pre.blocked);
  const u = app.call('undoTransaction', r.txId, written).value;
  assert.ok(u.ok, u.message);
});

test('the device that still waits can be undone alone: its write leaves the queue and Google Admin is never sent it', () => {
  const { app, r, waits } = runWithOneFailure();
  assert.ok(!app.call('undoPreview', r.txId, waits).value.blocked);
  const u = app.call('undoTransaction', r.txId, waits).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(app.rows('Waiting').filter((w) => w.serial === waits).length, 0, 'the refused write is out of the queue and nothing new waits');
  const person = app.rows('Devices').find((d) => d.serial === waits).person;
  assert.ok(person, 'the record has its user back');
  assert.ok(app.ctx.Services.gadmin().getDevice(waits).annotatedUser.indexOf(person) >= 0, 'Google Admin never got the blank: it names the user');
});

test('the whole run can be undone while one device still waits: the written ones are put back, the waiting one is taken out of the queue', () => {
  const { app, r, list, waits } = runWithOneFailure();
  assert.ok(!app.call('undoPreview', r.txId).value.blocked);
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  assert.ok(!app.rows('Waiting').some((w) => w.txId === r.txId), 'no write of the undone run is left in the queue');
  list.forEach((d) => assert.strictEqual(app.rows('Devices').find((x) => x.serial === d.serial).person, d.person, d.serial));
  assert.ok(waits && !app.rows('Waiting').some((w) => w.serial === waits && w.txId === r.txId));
});

test('the one thing that holds an Undo back is a drain at work: it says to try again in a minute', () => {
  const app = runCopies(makeApp({ as: ADMIN })).district({ needApproval: 'yes' });
  const list = npsWithCopy(app, 30);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(!app.call('undoPreview', r.txId).value.blocked, 'an approval does not hold it back');
  app.ctx.Settings.set('GADMIN_DRAINING', app.ctx.now_().toISOString());
  assert.match(app.call('undoPreview', r.txId).value.blocked, /Try again in a minute\. Nothing was undone/);
  assert.match(app.call('undoTransaction', r.txId).value.message, /Try again in a minute\. Nothing was undone/);
});
