// The Waiting list shows how many wait in all, has a search that finds one device among thousands, and "Approve all" approves what waited when
// the admin's list was drawn and nothing newer, saying so when more has arrived.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

const APPROVAL = { needApproval: 'yes', liveFrom: '2026-12-08' };

test('the list counts every waiting device, lists the first 200, and a search finds one that is not among them', () => {
  const app = fresh(APPROVAL);
  const list = assigned(app, 230).map((d) => d.serial);
  app.ok('runBulk', 'unassign', '', list.join(' '));
  const all = app.ok('waitingWrites');
  assert.strictEqual(all.total, 230);
  assert.strictEqual(all.devices.length, 200);
  assert.strictEqual(all.matched, 230);
  const last = list.filter((s) => !all.devices.some((d) => d.serial === s))[0];
  assert.ok(last, 'a device beyond the first 200');
  const hit = app.ok('waitingWrites', last.toLowerCase());
  assert.strictEqual(hit.total, 230, 'the count stays the whole queue');
  assert.strictEqual(hit.matched, 1);
  assert.deepStrictEqual(hit.devices.map((d) => d.serial), [last]);
  assert.strictEqual(app.ok('waitingWrites', 'no-such-device').devices.length, 0);
  assert.ok(app.ok('waitingWrites', 'unassign').matched === 230, 'the action is searchable too');
});

test('Approve all approves what the list showed and leaves a change that arrived after it, and says so', () => {
  const app = fresh(APPROVAL);
  const [a, b, c] = assigned(app, 3).map((d) => d.serial);
  app.ok('unassignDevice', a, {});
  app.ok('unassignDevice', b, {});
  app.tick();
  const shown = app.ok('waitingWrites');
  assert.strictEqual(shown.total, 2);
  app.tick();
  app.as('astella@nssk12.org');
  app.ok('unassignDevice', c, {}); // a technician's change arrives after the admin's list was drawn
  app.as('sdomenicali@nssk12.org');
  const r = app.ok('approveWaiting', null, shown.asOf);
  assert.strictEqual(r.changed, 2);
  assert.strictEqual(r.arrived, 1);
  assert.match(r.message, /^2 devices approved\..* 1 device arrived after the list you saw was drawn and still waits for approval: look at it in the list now\./);
  assert.deepStrictEqual(app.waiting().filter((w) => w.approval === 'wait').map((w) => w.serial), [c], 'only the newer one still needs approval');
  app.drain();
  assert.strictEqual(app.google(a).annotatedUser, '');
  assert.notStrictEqual(app.google(c).annotatedUser, '', 'the newer change was not written');
});

test('Approve all with no list moment still approves everything that waits, as before', () => {
  const app = fresh(APPROVAL);
  const [a, b] = assigned(app, 2).map((d) => d.serial);
  app.ok('unassignDevice', a, {});
  app.tick();
  app.ok('unassignDevice', b, {});
  const r = app.ok('approveWaiting', null);
  assert.strictEqual(r.changed, 2);
  assert.ok(!r.arrived);
});

test('when nothing the admin saw is left, the answer says what arrived since', () => {
  const app = fresh(APPROVAL);
  const [a] = assigned(app, 1).map((d) => d.serial);
  const shown = app.ok('waitingWrites');
  assert.strictEqual(shown.total, 0);
  app.tick();
  app.ok('unassignDevice', a, {});
  const r = app.ok('approveWaiting', null, shown.asOf);
  assert.strictEqual(r.changed, 0);
  assert.match(r.message, /^Nothing was waiting for approval in the list you saw\. 1 device arrived/);
});

test('a lock that stays busy while the first live run is dated is no error after an Approve: the rows are approved and the answer says so', () => {
  const app = fresh({ needApproval: 'yes' });
  const [a] = assigned(app, 1).map((d) => d.serial);
  app.ok('unassignDevice', a, {});
  app.starts.push((x) => { x.ctx.District.save = function () { throw x.ctx.Debug.userError('Busy: another change is being saved. Try again.'); }; });
  const r = app.call('approveWaiting');
  app.starts.length = 0;
  assert.ok(!r.error, 'told: ' + r.error);
  assert.match(r.value.message, /1 device approved\..*could not be dated just now \(the lock was busy\): the next Approve dates it\./);
  assert.ok(app.waiting().every((w) => w.approval === 'yes'));
});
