// Round 2 architecture review, minor 3. The People copy reads one page of Google users per chunk and joined it with ALL of IIQ,
// read again for every page: a dozen reads of everyone a night at 6,000 people. A tick that works several chunks of one run now reads
// IIQ once; the next tick (an execution of its own), or the next night's run, reads it afresh.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
// IIQ reads are not counted by the fakes: count them here (a new execution gets a fresh Services, so count again after newExecution).
// clock: when given, each read moves it on one minute, so a tick whose budget is a second ends after the chunk that read IIQ, however
// fast or slow the machine is (a budget of one real millisecond made this test depend on the load).
function countIiq(app, clock) {
  const n = { reads: 0 }, orig = app.ctx.Services.iiqUsers;
  app.ctx.Services.iiqUsers = function () { const s = orig.apply(this, arguments); return { listUserRecords: (o) => { n.reads++; if (clock) clock.ms += 60000; return s.listUserRecords(o); } }; };
  return n;
}

function tickOnce(app) {
  const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  return app.as(app.gas.state.owner).call('jobTick', { triggerUid: trig.getUniqueId() });
}

test('several chunks of one run in one tick read IIQ once; every user is still joined with their IIQ record', () => {
  const app = makeApp({ as: ADMIN }).schools();
  app.ctx.Copies.start('people');
  const n = countIiq(app);
  assert.ok(!tickOnce(app).error);
  const job = app.ctx.Jobs.load('copy-people');
  assert.ok(job.done && job.chunks >= 2, 'the fixture\'s users take more than one page: ' + job.chunks + ' chunks');
  assert.strictEqual(n.reads, 1, 'IIQ was read once for all of them');
  assert.ok(app.rows('People').filter((p) => p.inIiq === 'yes').length > 100, 'and the people carry their IIQ records');
});

test('a tick of its own, and the next run, read IIQ afresh (nothing is carried between executions or runs)', () => {
  const app = makeApp({ as: ADMIN }).schools();
  const clock = { ms: Date.parse('2027-01-10T08:00:00Z') };
  app.ctx.now_ = () => new Date(clock.ms);
  app.ctx.Copies.start('people');
  // the budget allows one chunk: the run goes on in the next tick, which is a new execution
  app.ctx.Jobs.BUDGET_MS = app.ctx.Jobs.CHUNK_MARGIN_MS + 1000;
  let n = countIiq(app, clock);
  assert.ok(!tickOnce(app).error);
  assert.strictEqual(n.reads, 1);
  app.newExecution();
  app.ctx.Jobs.BUDGET_MS = app.ctx.Jobs.CHUNK_MARGIN_MS + 1000;
  n = countIiq(app, clock);
  assert.ok(!tickOnce(app).error);
  assert.strictEqual(n.reads, 1, 'the second tick read IIQ itself');
  assert.ok(app.ctx.Jobs.load('copy-people').done);
  // a new run in the same execution: its own read, not the last run's
  app.ctx.Copies.start('people');
  n = countIiq(app, clock);
  assert.ok(!tickOnce(app).error);
  assert.strictEqual(n.reads, 1, 'the next night\'s run does not use the last one\'s IIQ');
});
