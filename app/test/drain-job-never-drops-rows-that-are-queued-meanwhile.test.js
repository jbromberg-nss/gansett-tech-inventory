// The Waiting queue's timed job ("gadmin-drain") is done only when a fresh read of Waiting finds nothing due. Rows saved while the
// last chunk is sending (back-to-back parts of a Bulk or of a summer step) are written by the same job; a chunk that finds another drain
// at work (a "Write them now…", or a second tick) waits for the next run instead of ending the job.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const setup = () => runCopies(makeApp({ as: ADMIN }));
function npsWithCopy(app, n, anyDevice) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && (anyDevice || d.person) && inCopy.has(d.serial)).slice(0, n);
}

// Devices a Change room run can change. An assigned device has no room (owner decision 2026-12-28), so the ones picked are made spares in the
// record first (no user), the way a bulk run would find a device that can hold a room.
function roomHolders(app, n, anyDevice) {
  const list = npsWithCopy(app, n, anyDevice);
  const sh = app.gas.book.getSheetByName('Devices'), head = sh.rows[0];
  list.forEach((d) => {
    const row = sh.rows.find((r, i) => i > 0 && r[head.indexOf('Serial')] === d.serial);
    row[head.indexOf('Role')] = 'spare';
    row[head.indexOf('Person')] = '';
  });
  return app.rows('Devices').filter((d) => list.some((x) => x.serial === d.serial));
}
const trigger = (app) => app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
const tick = (app) => app.call('jobTick', { triggerUid: trigger(app).getUniqueId() });

test('rows queued while the last chunk is sending are written by the same job', () => {
  const app = setup();
  const all = roomHolders(app, 60, true);
  const a = all.slice(0, 30), b = all.slice(30, 60);
  assert.ok(app.call('runBulk', 'room', 'Room 9', a.map((d) => d.serial).join(' ')).value.ok);
  const Q = app.ctx.GAdminQueue, orig = Q.run_;
  let once = false, r2 = null;
  Q.run_ = function (serials, by) {
    if (!once) { once = true; r2 = app.call('runBulk', 'room', 'Room 10', b.map((d) => d.serial).join(' ')).value; }
    return orig.call(Q, serials, by);
  };
  drainQueue(app);
  Q.run_ = orig;
  assert.ok(r2 && r2.ok, r2 && r2.message);
  assert.strictEqual(app.rows('Waiting').length, 0, 'the second part was written too');
  b.forEach((d) => assert.match(app.ctx.Services.gadmin().getDevice(d.serial).notes, /Room 10/i, d.serial));
});

test('a chunk that finds another drain at work leaves the job alive for the next run', () => {
  const app = setup();
  const list = npsWithCopy(app, 150);
  assert.ok(app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value.ok);
  assert.strictEqual(app.rows('Waiting').length, 150);
  app.ctx.Settings.set('GADMIN_DRAINING', app.ctx.now_().toISOString()); // another execution is mid-chunk
  assert.ok(!tick(app).error);
  const job = app.ctx.Jobs.load('gadmin-drain');
  assert.ok(app.ctx.Jobs.live(job), 'the job is still going');
  assert.ok(trigger(app), 'and a tick is scheduled to try again');
  assert.strictEqual(app.rows('Waiting').length, 150, 'nothing was written by the busy chunk');
  // the other execution lets go; the next tick writes the lot
  app.ctx.Settings.set('GADMIN_DRAINING', '');
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
});

test('a catch-up that holds the claim, then lets go, does not strand the rest of the queue', () => {
  const app = setup();
  const list = npsWithCopy(app, 150);
  assert.ok(app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value.ok);
  app.ctx.Settings.set('GADMIN_DRAINING', app.ctx.now_().toISOString());
  assert.ok(!tick(app).error);
  app.ctx.Settings.set('GADMIN_DRAINING', '');
  app.ctx.GAdminQueue.drain({ limit: 100 }); // the other execution's one chunk of 100
  assert.strictEqual(app.rows('Waiting').length, 50);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0, 'the job was still alive to write the last 50');
});
