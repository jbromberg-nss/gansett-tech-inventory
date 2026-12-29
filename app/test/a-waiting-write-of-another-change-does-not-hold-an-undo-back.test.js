// A Waiting row of another transaction never holds an Undo back (the drain writes the record as it is then). Since the owner's decision of
// 2026-12-28 a waiting write of the undone change itself does not either (an-undo-takes-the-waiting-write-out-of-the-queue.test.js).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }), ['gadminDevices']);
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.g = app.ctx.Services.gadmin();
  app.as(TECH);
  return app;
}
const owner = (app) => {
  const p = {}; app.rows('People').forEach((x) => { p[x.email] = x; });
  return app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && p[x.person] && p[x.person].role === 'student' &&
    app.rows('Devices').filter((y) => y.person === x.person).length === 1 && app.rows('GAdmin_Copy').some((c) => c.serial === x.serial));
};
const writes = (app, on) => { app.as(ADMIN); const r = on ? app.call('setGAdminWrites', true) : app.call('setGAdminWrites', false, 'testing'); app.as(TECH); return r.value; };

test('a Waiting row of another transaction does not block this Undo (the catch-up writes the record as it is then)', () => {
  const app = fresh();
  const dev = owner(app);
  const other = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.number && app.rows('GAdmin_Copy').some((c) => c.serial === d.serial));
  const e = app.call('editDevice', other.serial, { room: '12' }).value;
  assert.ok(e.ok, e.message);
  app.tick();
  writes(app, false);
  assert.ok(app.call('unassignDevice', dev.serial).value.ok);
  assert.ok(app.rows('Waiting').length >= 1);
  writes(app, true);
  const u = app.call('undoTransaction', e.txId).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(app.dev(other.serial).room, '');
});
