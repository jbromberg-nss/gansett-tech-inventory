// A Google Admin write can land while its answer is lost: the row stays in the queue ("may not have taken"), but Google Admin already holds the
// new value. The Undo of such a change must not treat it as a write that never went out: it writes, and the live read decides what is put back.
'use strict';

const assert = require('assert');
const { fresh, assigned, makeApp, runCopies } = require('./writes-helpers');

test('an Undo of a change whose write landed without an answer puts Google Admin back', () => {
  const app = fresh();
  const d = assigned(app)[0];
  app.ok('resyncDevice', d.serial);
  app.night(); // the nightly copy holds what the record says: only the live read can tell the write landed
  const before = app.google(d.serial);
  app.fail('patchDevice', 'timeout');
  app.fail('moveDevices', 'timeout');
  const tx = app.ok('unassignDevice', d.serial, {}).txId;
  assert.strictEqual(app.google(d.serial).annotatedUser, '', 'the write did land');
  assert.ok(app.waiting(d.serial).some((w) => w.lastTry), 'and its row waits, marked as tried');
  app.ok('undoTransaction', tx, '', {});
  app.drain();
  const after = app.google(d.serial);
  assert.strictEqual(after.annotatedUser, before.annotatedUser, 'the user is back in Google Admin');
  assert.strictEqual(after.annotatedLocation, before.annotatedLocation);
  assert.strictEqual(app.waiting(d.serial).length, 0);
  const took = app.log(d.serial).filter((l) => l.field === 'write' && /^taken back/.test(l['new'])).map((l) => l['new']);
  assert.deepStrictEqual(took, ['taken back after a try that may have reached Google Admin'], 'the Log does not claim it was never written');
});

test('an Undo of Advance grades puts back a grade whose write landed without an answer', () => {
  const app = runCopies(makeApp({ as: 'sdomenicali@nssk12.org' }));
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  const Core = app.ctx.Core, S = app.ctx.Store, g = app.ctx.Services.gadmin();
  const P = {}; app.rows('People').forEach((p) => { P[p.email] = p; });
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && x.school === 'NPS' && P[x.person] && P[x.person].role === 'student' && Core.classYearFromEmail(x.person) === 2034);
  assert.ok(app.call('resyncDevice', d.serial).value.ok);
  const p = S.read('People').find((x) => x.email === d.person);
  S.commit({ updates: [{ tab: 'People', row: p._row, record: Object.assign({}, p, { grade: String(Number(p.grade) + 1) }) }] });
  const before = g.getDevice(d.serial).annotatedUser;
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 'timeout', times: 1 });
  const r = app.call('runSummerWrite', 'advanceGrades', { school: 'NPS' }).value;
  assert.ok(r.txId, r.message);
  assert.notStrictEqual(g.getDevice(d.serial).annotatedUser, before, 'the new grade did land');
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(g.getDevice(d.serial).annotatedUser, before, 'the old grade is back: ' + u.message);
});
