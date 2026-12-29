// A device is given to someone while the drain is sending its older unassign. Whichever of the two saves last, the next round reads Google
// Admin as it is (the drain's older value landed last), sees it differs from the record and writes the record again; it never says "already
// matched" because the copy was behind. (Two executions are played out in one: the assign's last save is held until the drain's save is done.)
'use strict';

const assert = require('assert');
const { fresh, assigned, show, TECH, ADMIN } = require('./writes-helpers');

test('a device assigned while the drain sends its unassign ends up with the new user, whichever of the two calls saves last', () => {
  const app = fresh();
  const list = assigned(app, 30), x = list[0].serial;
  app.ok('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
  const has = new Set(app.rows('Devices').map((d) => d.person));
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && p.suspended !== 'yes' && !has.has(p.email) && p.orgUnit && p.orgUnit.indexOf('/NPS/') === 0);
  const c = app.ctx, g = c.Services.gadmin(), many = g.patchDevices, get = c.Services.gadmin;
  let held = null, done = false;
  const w = Object.assign({}, g, { patchDevices(items) {
    if (!done) {
      done = true;
      const flush = c.Actions.flushLog;
      c.Actions.flushLog = (tx) => { held = () => flush.call(c.Actions, tx); }; // the technician's call has written Google; its last save is still to come
      app.as(TECH); c.assignDevice(x, kid.email, { schoolMove: 'keep', personalOk: true, suspendedOk: true }); app.as(ADMIN);
      c.Actions.flushLog = flush;
    }
    return many(items); // the drain's older patch lands after it
  } });
  c.Services.gadmin = () => w;
  const save = c.GAdminQueue.save_;
  c.GAdminQueue.save_ = function (jobs) { save.call(this, jobs); if (held) { const h = held; held = null; h(); } };
  const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  c.jobTick({ triggerUid: trig.getUniqueId() });
  app.drain();
  assert.strictEqual(app.dev(x).person, kid.email);
  const user = app.google(x).annotatedUser;
  assert.ok(user.includes(kid.email), 'record: the new user; Google Admin annotated user: "' + user + '"; Waiting rows ' + app.waiting(x).length + '; findings now ' + show(app.findings(x).filter((f) => f.check !== 'annotate')));
});
