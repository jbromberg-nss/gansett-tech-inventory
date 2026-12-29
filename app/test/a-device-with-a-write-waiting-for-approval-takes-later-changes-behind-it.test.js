// Rule 71: nothing reaches Google Admin until an admin approves it. A write is sent as the whole record (ADR-0004), so a later change
// to the same device would carry the one still waiting along with it. While a device has a write waiting for approval, a later change
// to it (an edit, an Unassign, a Delete) is queued behind that one instead of being written: Approve then writes both, Reject only the
// change that was rejected.
// Approve all (decision D1) leaves out a device where Google Admin names someone the tool did not put there; an admin approves it alone.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const calls = (app, method) => app.ctx.FakeControl.callCount('gadmin', method);
const google = (app, serial) => Object.assign({ annotatedUser: '', annotatedLocation: '', notes: '' }, app.ctx.Services.gadmin().getDevice(serial));
function npsWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').filter((c) => /\(/.test(c.annotatedUser)).map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, n);
}
function waiting(values) {
  const app = runCopies(makeApp({ as: ADMIN })).district(Object.assign({ needApproval: 'yes' }, values || {}));
  const list = npsWithCopy(app, 30);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok && app.rows('Waiting').every((w) => w.approval === 'wait'), 'queued for approval');
  return { app, list, r };
}

test('a later single-device edit of a device that waits for approval waits behind it: Google Admin is not called', () => {
  const { app, list } = waiting();
  const x = list[0].serial, before = google(app, x).annotatedUser;
  assert.ok(before, 'Google names a user on ' + x);
  app.ctx.FakeControl.resetCalls();
  const e = app.as(TECH).call('editDevice', x, { notes: 'sticker on lid' }, {}).value;
  assert.ok(e && e.ok, JSON.stringify(e));
  assert.match(e.message, /Google Admin waits for an admin.s approval \(1 device\)/);
  assert.strictEqual(calls(app, 'patchDevice') + calls(app, 'patchDevices') + calls(app, 'moveDevices') + calls(app, 'deprovisionDevices'), 0);
  assert.strictEqual(google(app, x).annotatedUser, before, 'the unapproved unassign did not reach Google Admin');
  const rows = app.rows('Waiting').filter((w) => w.serial === x);
  assert.strictEqual(rows.length, 2, 'one row for the Bulk, one for the edit');
  assert.ok(rows.every((w) => w.approval === 'wait'), 'both need the approval');
  assert.strictEqual(app.call('googleAdminProgress').value.total, 30, 'the bar counts the device once');
});

test('the same holds a week after the first live run, when new big changes no longer need approval', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.district({ needApproval: 'yes', liveFrom: '2026-12-09' });
  const list = npsWithCopy(app, 30);
  const victim = list[0].serial, before = google(app, victim).annotatedUser;
  assert.ok(app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value.ok);
  clock += 9 * 86400000; // the first week is over; nobody approved or rejected the unassign
  const e = app.as(TECH).call('editDevice', victim, { notes: 'sticker on lid' }, {}).value;
  assert.ok(e && e.ok, JSON.stringify(e));
  assert.strictEqual(google(app, victim).annotatedUser, before, 'the unapproved unassign did not reach Google Admin');
  assert.ok(app.rows('Waiting').filter((w) => w.serial === victim).every((w) => w.approval === 'wait'));
});

test('Approve writes both changes of the device, in one write', () => {
  const { app, list } = waiting();
  const x = list[0].serial;
  assert.ok(app.as(TECH).call('editDevice', x, { notes: 'sticker on lid' }, {}).value.ok);
  app.as(ADMIN);
  assert.strictEqual(app.call('approveWaiting', [x]).value.changed, 1);
  drainQueue(app);
  assert.ok(!app.rows('Waiting').some((w) => w.serial === x));
  assert.strictEqual(google(app, x).annotatedUser, '');
  assert.match(google(app, x).notes, /sticker on lid/);
});

test('Delete of a device that waits for approval waits behind it too: the device is not blanked or deprovisioned', () => {
  const { app, list } = waiting();
  const x = list[0].serial;
  app.ctx.FakeControl.resetCalls();
  const d = app.call('deleteDevice', x, 'broken: test', { warrantyOk: true }).value;
  assert.ok(d && (d.ok || d.done), JSON.stringify(d));
  assert.strictEqual(calls(app, 'deprovisionDevices') + calls(app, 'patchDevice') + calls(app, 'patchDevices'), 0, 'nothing reached Google Admin');
  assert.ok(app.rows('Waiting').filter((w) => w.serial === x).length >= 2);
  assert.notStrictEqual(google(app, x).status, 'DEPROVISIONED');
});

test('Approve all leaves out a device where Google Admin names someone else; an admin approves it alone', () => {
  const { app, list } = waiting();
  const x = list[0].serial, y = list[1].serial;
  // Google Admin names a different person on x than the record's: someone typed it there, and the nightly copy saw it
  const other = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && p.email !== app.rows('Devices').find((d) => d.serial === x).person && p.email !== list[0].person);
  const g = app.ctx.Services.gadmin();
  g.patchDevice(x, { annotatedUser: app.ctx.Core.annotatedUser(app.ctx.Actions.person(other)) });
  runCopies(app, ['gadminDevices']);
  const l = app.call('waitingWrites').value;
  assert.strictEqual(l.otherCount, 1);
  const dx = l.devices.find((d) => d.serial === x), dy = l.devices.find((d) => d.serial === y);
  assert.strictEqual(dx.other, other.email, 'the row names who Google Admin names');
  assert.strictEqual(dy.other, '', 'the ordinary device is not marked');
  const all = app.call('approveWaiting').value;
  assert.strictEqual(all.changed, 29);
  assert.strictEqual(all.heldBack, 1);
  assert.match(all.message, /29 devices approved\. .*1 device was left out/);
  drainQueue(app);
  assert.deepStrictEqual(app.rows('Waiting').map((w) => w.serial), [x], 'only the marked device still waits');
  assert.strictEqual(app.rows('Waiting')[0].approval, 'wait');
  const one = app.call('approveWaiting', [x]).value;
  assert.strictEqual(one.changed, 1);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  assert.strictEqual(google(app, x).annotatedUser, '');
});

test('a device whose Google Admin user is the one the change takes away is the ordinary case: it is not marked', () => {
  const { app, list } = waiting();
  runCopies(app, ['gadminDevices']);
  const l = app.call('waitingWrites').value;
  assert.strictEqual(l.otherCount, 0);
  assert.strictEqual(app.call('approveWaiting').value.changed, 30);
  void list;
});

test('Approve all still starts the drain when saving the first live run day fails', () => {
  const { app } = waiting();
  const D = app.ctx.District, save = D.save;
  D.save = function () { throw new Error('the District tab could not be saved'); };
  const r = app.call('approveWaiting');
  D.save = save;
  assert.ok(r.error, 'the call said so');
  assert.ok(app.rows('Waiting').every((w) => w.approval !== 'wait'), 'the approval itself was kept');
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0, 'and the writes still go out');
});
