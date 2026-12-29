// Decision D1 (ADR-0005 rule 71): "Approve all" leaves out a device whose Google Admin annotated user names someone other than the person
// the record had, so an admin looks first. A waiting delete is the write that cannot be taken back (a deprovisioned Chromebook is enrolled
// again by hand), so it is held back the same way; a delete whose Google Admin names the owner it had goes through with the others.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

function setUp() {
  const app = fresh({ needApproval: 'yes', liveFrom: '2026-12-08' });
  const [a, b, c] = assigned(app, 3);
  const other = app.rows('People').find((p) => p.email === b.person);
  app.g().patchDevice(a.serial, { annotatedUser: app.ctx.Core.annotatedUser(app.ctx.Actions.person(other)) }); // Google Admin says a is b's owner's
  app.night();
  return { app, a, c };
}

test('a waiting unassign of that device is left out of Approve all (control)', () => {
  const { app, a } = setUp();
  app.ok('unassignDevice', a.serial, {});
  assert.strictEqual(app.ok('approveWaiting', null).heldBack, 1);
});

test('a waiting delete of that device is left out too, and an admin can approve it by hand once looked at', () => {
  const { app, a, c } = setUp();
  app.ok('deleteDevice', a.serial, 'other: gone', {});
  app.ok('deleteDevice', c.serial, 'other: gone', {});
  const r = app.ok('approveWaiting', null);
  app.drain();
  assert.strictEqual(r.heldBack, 1, r.message);
  assert.notStrictEqual(app.google(a.serial).status, 'DEPROVISIONED', 'the held one was not deprovisioned');
  assert.strictEqual(app.google(c.serial).status, 'DEPROVISIONED', 'the ordinary delete went through');
  app.ok('approveWaiting', [a.serial]);
  app.drain();
  assert.strictEqual(app.google(a.serial).status, 'DEPROVISIONED');
});
