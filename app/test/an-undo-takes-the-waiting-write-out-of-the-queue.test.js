// Owner decision (2026-12-28): in the approval week, and while writes are off, an Undo of a change whose Google Admin write still waits goes
// ahead: in one save it puts the record back and takes that change's Waiting rows out of the queue. An earlier change of the same device
// that also waits keeps its rows (written from the record as it now is). If part of the change reached Google Admin, the Undo queues what puts
// that part back. It is refused only while a drain holds the device's write in flight.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

const APPROVAL = { needApproval: 'yes', liveFrom: '2026-12-08' };

test('in the approval week an Undo puts the record back and takes the waiting write out in the same save', () => {
  const app = fresh(APPROVAL);
  const d = assigned(app)[0], owner = d.person;
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  assert.strictEqual(app.waiting(d.serial).length, 1);
  const r = app.ok('undoTransaction', tx, '', {});
  assert.strictEqual(app.dev(d.serial).person, owner, 'the record is back');
  assert.ok(app.waiting(d.serial).every((w) => w.txId !== tx), 'the undone change\'s write is out of the queue');
  assert.match(r.message, /taken out of the queue/);
  assert.ok(app.log(d.serial).some((l) => l.system === 'GAdmin' && l.field === 'write' && l['new'] === 'taken back before it was written'));
  app.ok('approveWaiting', null);
  app.drain();
  assert.strictEqual(app.google(d.serial).annotatedUser.includes(owner), true, 'Google Admin never saw the unassign');
});

test('while writes are off an Undo goes ahead the same way', () => {
  const app = fresh();
  const d = assigned(app)[0], owner = d.person;
  app.ok('setGAdminWrites', false, 'test');
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  app.ok('undoTransaction', tx, '', {});
  assert.strictEqual(app.dev(d.serial).person, owner);
  assert.ok(app.waiting(d.serial).every((w) => w.txId !== tx));
});

test('an earlier change of the same device that also waits keeps its rows and is written from the record as it now is', () => {
  const app = fresh(APPROVAL);
  const d = assigned(app)[0];
  app.ok('editDevice', d.serial, { notes: 'Hinge cracked, keep' }, {});
  app.tick();
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  app.ok('undoTransaction', tx, '', {});
  const left = app.waiting(d.serial);
  assert.ok(left.length >= 1 && left.every((w) => w.txId !== tx), 'the notes change still waits');
  app.ok('approveWaiting', null);
  app.drain();
  assert.strictEqual(app.text(d.serial), 'Hinge cracked, keep');
  assert.ok(app.google(d.serial).annotatedUser.includes(d.person));
});

test('an Undo of a change that reached Google Admin queues what puts it back', () => {
  const app = fresh();
  const d = assigned(app)[0];
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  assert.strictEqual(app.google(d.serial).annotatedUser, '');
  app.ok('undoTransaction', tx, '', {});
  assert.ok(app.google(d.serial).annotatedUser.includes(d.person), 'the user is back in Google Admin');
  assert.strictEqual(app.waiting().length, 0);
});

test('an Undo is refused only while a drain holds the claim, and says to try again in a moment', () => {
  const app = fresh(APPROVAL);
  const d = assigned(app)[0];
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  app.ctx.Settings.set('GADMIN_DRAINING', app.ctx.now_().toISOString());
  const r = app.call('undoTransaction', tx, '', {});
  assert.match(r.value.message, /Google Admin is being written to at this moment, and this change is in the same queue.*Try again in a minute. Nothing was undone./);
  assert.strictEqual(app.dev(d.serial).person, '');
  app.ctx.Settings.set('GADMIN_DRAINING', '');
  assert.ok(app.call('undoTransaction', tx, '', {}).value.ok);
});

test('an Undo of an Advance grades run takes the grades that still wait out of the queue', () => {
  const app = fresh(APPROVAL);
  const list = assigned(app, 3).map((d) => ({ serial: d.serial, person: d.person }));
  list.forEach((r) => {
    const p = app.ctx.Actions.person(app.rows('People').find((x) => x.email === r.person));
    app.g().patchDevice(r.serial, { annotatedUser: app.ctx.Core.annotatedUser(p).replace(/\([^)]*\)/, '(1)') });
  });
  app.night();
  app.newExecution();
  const run = app.ctx.SummerWrite.runAdvance_({ email: 'sdomenicali@nssk12.org', admin: true }, 'Summer: Advance grades, NPS', list);
  assert.ok(run.ok && app.waiting().length === 3, JSON.stringify(run).slice(0, 200));
  const u = app.ok('undoTransaction', run.txId, '', {});
  assert.match(u.message, /taken out of the queue/);
  assert.strictEqual(app.waiting().length, 0);
});
