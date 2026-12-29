// The Undo of a change whose Google Admin write never went out (the approval week, writes off) leaves nothing waiting and writes no history line
// into Google Admin's notes: Google never saw the change, so there is nothing to take back there and no line about an "Undo" of nothing.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

const APPROVAL = { needApproval: 'yes', liveFrom: '2026-12-08' };

// Google Admin holds what the record says for this device (the fixtures leave a hand-typed user there), then the approval week starts.
function synced(week) {
  const app = fresh();
  const d = assigned(app)[0];
  app.ok('resyncDevice', d.serial);
  assert.strictEqual(app.waiting().length, 0);
  if (week) app.district(APPROVAL);
  return { app, d };
}

test('in the approval week an Undo before any approval leaves the Waiting list empty and Google Admin untouched', () => {
  const { app, d } = synced(true);
  const before = app.google(d.serial);
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  const r = app.ok('undoTransaction', tx, '', {});
  assert.strictEqual(app.waiting().length, 0, 'nothing is left for an admin to approve');
  assert.doesNotMatch(r.message, /waits for an admin/, r.message);
  assert.match(r.message, /taken out of the queue/);
  assert.strictEqual(app.dev(d.serial).person, d.person, 'the record is back');
  app.ok('approveWaiting', null);
  app.drain();
  assert.strictEqual(app.google(d.serial).notes, before.notes, 'no history line was written to Google Admin');
  assert.strictEqual(app.google(d.serial).annotatedUser, before.annotatedUser);
});

test('while writes are off an Undo of an unsent change queues nothing either', () => {
  const { app, d } = synced(false);
  app.ok('setGAdminWrites', false, 'test');
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  app.ok('undoTransaction', tx, '', {});
  assert.strictEqual(app.waiting().length, 0);
  app.ok('setGAdminWrites', true, '');
  app.drain();
  assert.ok(!/Undo/.test(app.google(d.serial).notes), 'Google Admin\'s notes never mention the Undo');
});

test('an Undo of a change that DID reach Google Admin still writes its history line', () => {
  const { app, d } = synced(false);
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  assert.strictEqual(app.waiting().length, 0, 'written at once');
  app.ok('undoTransaction', tx, '', {});
  assert.match(app.google(d.serial).notes, /Undo/, 'the line says it was taken back');
});

test('an Undo of an unsent change still queues what differs in Google Admin, with no history line', () => {
  const { app, d } = synced(true);
  app.g().patchDevice(d.serial, { annotatedLocation: 'typed by hand' });
  app.night();
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  app.ok('undoTransaction', tx, '', {});
  const w = app.waiting(d.serial);
  assert.ok(w.length >= 1 && w.every((x) => x.txId !== tx), 'the Undo\'s own write for the field that differs');
  assert.ok(w.every((x) => JSON.parse(x.fields).h.length === 0), 'no history line in any of its rows');
});
