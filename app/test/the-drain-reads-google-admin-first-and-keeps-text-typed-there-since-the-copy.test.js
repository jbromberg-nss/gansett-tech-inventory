// ADR-0004: a change other than a notes edit leaves the text Google Admin holds as it is. The write queue works out what to write from Google
// Admin as it is when the write goes out (read in batches, by the device ID the nightly copy holds), never from last night's copy: notes typed in
// Google Admin since are kept, a device enrolled again since is written, the Log's old values are what Google held, and a read that gets no
// answer is one failed call, not one for each device.
'use strict';

const assert = require('assert');
const { fresh, assigned, spares, show } = require('./writes-helpers');

const HAND = 'Loaned to the art room until March';
const APPROVAL = { needApproval: 'yes', liveFrom: '2026-12-08' };

test('a room change that waited for approval, then drained, keeps the notes typed in Google Admin meanwhile', () => {
  const app = fresh(APPROVAL);
  const d = spares(app)[0]; // a spare: an assigned device holds no room
  app.g().patchDevice(d.serial, { notes: HAND });
  app.ok('editDevice', d.serial, { room: 'Room 12' }, {});
  app.tick();
  app.ok('approveWaiting', [d.serial]);
  app.drain();
  assert.strictEqual(app.text(d.serial), HAND);
  app.night();
  assert.deepStrictEqual(app.findings(d.serial).filter((f) => f.check !== 'annotate' && f.check !== 'spare'), [], show(app.findings(d.serial)));
});

test('a bulk run over 25 devices keeps them, and the Log writes down what Google Admin held, not what the copy held', () => {
  const app = fresh();
  const list = assigned(app, 30), d = list[0];
  app.g().patchDevice(d.serial, { notes: HAND, annotatedAssetId: 'TYPED-TODAY' });
  app.ok('runBulk', 'unassign', '', list.map((x) => x.serial).join(' '));
  app.drain();
  assert.strictEqual(app.waiting().length, 0);
  assert.strictEqual(app.text(d.serial), HAND);
  const asset = app.log(d.serial).filter((l) => l.field === 'annotatedAssetId' && l.system === 'GAdmin');
  assert.ok(asset.length === 0 || asset.every((l) => l.old === 'TYPED-TODAY'), 'the Log shows the Asset ID it replaced: ' + JSON.stringify(asset.map((l) => [l.old, l['new']])));
});

test('a device enrolled again since the nightly copy, which still says DEPROVISIONED, is written', () => {
  const app = fresh(APPROVAL);
  const d = assigned(app)[0];
  const store = app.ctx.fakeData_(), rec = store.get('gadminDevices', d.serial);
  rec.status = 'DEPROVISIONED'; store.put('gadminDevices', d.serial, rec);
  app.night();
  rec.status = 'ACTIVE'; store.put('gadminDevices', d.serial, rec); // enrolled again by hand this morning
  app.ok('unassignDevice', d.serial, {});
  assert.strictEqual(app.waiting(d.serial).length, 1, 'queued: Google Admin says ACTIVE');
  app.tick();
  app.ok('approveWaiting', [d.serial]);
  app.drain();
  assert.strictEqual(app.waiting(d.serial).length, 0);
  assert.ok(!/@/.test(app.google(d.serial).annotatedUser), 'the old user is gone from Google Admin');
});

test('Google Admin is read once for each device, 20 to a call, before the writes go out', () => {
  const app = fresh();
  const list = assigned(app, 45);
  app.ok('runBulk', 'unassign', '', list.map((x) => x.serial).join(' '));
  app.ctx.FakeControl.resetCalls();
  app.drain();
  assert.strictEqual(app.ctx.FakeControl.callCount('gadmin', 'getDevice'), 45);
  assert.strictEqual(app.ctx.FakeControl.callCount('gadmin', 'fetchAll'), 6, 'three chunks of reads and three of patches');
});

test('one failed read call is one failure: writes stay on, the devices wait, and the next run writes them', () => {
  const app = fresh({ alertEmails: 'alerts1@nssk12.org' });
  const list = assigned(app, 40);
  app.ok('runBulk', 'unassign', '', list.map((x) => x.serial).join(' '));
  app.fail('getDevices', 503);
  app.drain();
  assert.ok(app.ctx.Actions.writes().on, 'the whole read failed once');
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 1);
  assert.strictEqual(app.ctx.FakeControl.mail().length, 0);
  assert.ok(app.waiting().length > 0 && app.waiting().every((w) => /did not answer/i.test(w.error) || w.error === ''));
  app.ok('catchUpGAdmin');
  assert.strictEqual(app.waiting().length, 0);
  list.forEach((x) => assert.strictEqual(app.google(x.serial).annotatedUser, ''));
  assert.strictEqual(app.ctx.GAdminQueue.fails(), 0);
});
