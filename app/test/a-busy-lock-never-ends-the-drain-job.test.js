// A drain chunk takes the script lock three times (the claim, the save, the job's own save), each with a ten-second wait. A bulk save or an
// import can hold it longer. A chunk that meets a busy lock pauses and the next run goes on; it never ends the job for the night, and the
// results of writes that already went out are saved on a second try.
'use strict';

const assert = require('assert');
const { fresh, assigned } = require('./writes-helpers');

const busy = (a) => a.ctx.Debug.userError('Busy: another change is being saved. Try again.');

test('a save that meets a busy lock once is tried again at once, so the Log keeps what was written', () => {
  const app = fresh();
  const list = assigned(app, 250);
  app.ok('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
  let n = 0;
  app.starts.push((a) => { const save = a.ctx.GAdminQueue.save_; a.ctx.GAdminQueue.save_ = function (jobs) { if (n++ === 0) throw busy(a); return save.call(this, jobs); }; });
  app.drain();
  assert.strictEqual(app.waiting().length, 0);
  list.forEach((d) => assert.strictEqual(app.google(d.serial).annotatedUser, ''));
  const done = app.rows('Log').filter((l) => l.system === 'GAdmin' && l.field === 'orgUnitPath' && l.result === 'done');
  assert.strictEqual(done.length, 250, 'every move is in the Log');
});

test('a chunk that meets a busy lock leaves the job running: it pauses and the next run goes on', () => {
  const app = fresh();
  const list = assigned(app, 250);
  app.ok('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
  let n = 0;
  app.starts.push((a) => { const drain = a.ctx.GAdminQueue.drain; a.ctx.GAdminQueue.drain = function (o) { if (n++ < 2) throw busy(a); return drain.call(this, o); }; });
  app.drain();
  assert.strictEqual(app.waiting().length, 0, 'the queue is empty: the job carried on after two busy locks');
  const job = app.ctx.Jobs.load('gadmin-drain');
  assert.strictEqual(job.failed, false);
  assert.strictEqual(job.done, true);
});

test('a lock that stays busy for many runs in a row does end the job, with its error', () => {
  const app = fresh();
  const list = assigned(app, 30);
  app.ok('runBulk', 'unassign', '', list.map((d) => d.serial).join(' '));
  app.starts.push((a) => { a.ctx.GAdminQueue.drain = function () { throw busy(a); }; });
  app.drain();
  const job = app.ctx.Jobs.load('gadmin-drain');
  assert.strictEqual(job.failed, true);
  assert.match(job.error, /Busy/);
  assert.strictEqual(app.waiting().length, 30, 'nothing is lost: the rows wait for the next kick');
});
