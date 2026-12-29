// Real Google Sheets refuses to delete every row under a frozen header, and the fake Google now does too (the-fake-google-sheets-refuses-...).
// The Waiting tab starts with 999 empty grid rows; each queued write uses one up and its delete takes one away, so after about 999 queued
// writes in all (one day-one fleet write) the commit that would empty the queue is refused whole unless the commit adds a spare grid row
// first. Volume matters: no small test reaches it, so this queues 1,200 writes in all.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN })).schools();
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.trigger = () => app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
  // One run of the timed job, in an execution of its own (as Apps Script does).
  app.tickOnce = () => {
    const t = app.trigger();
    if (!t) return null;
    app.newExecution();
    app.ctx.now_ = () => new Date(clock);
    const who = app.gas.state.active;
    app.as(app.gas.state.owner);
    const r = app.call('jobTick', { triggerUid: t.getUniqueId() });
    app.as(who);
    clock += 10000;
    return r;
  };
  return app;
}

test('the drain empties the Waiting queue after more than 999 queued writes in all', () => {
  const app = fresh();
  const inCopy = new Set(app.rows('GAdmin_Copy').filter((c) => c.status !== 'DEPROVISIONED').map((c) => c.serial));
  const list = app.rows('Devices').filter((d) => inCopy.has(d.serial)).slice(0, 300).map((d) => d.serial);
  assert.strictEqual(list.length, 300);
  let queued = 0;
  for (let round = 1; round <= 6; round++) { // the same 300 devices to another school and back: about 270 queued writes each time
    const r = app.call('runBulk', 'school', round % 2 ? 'NES' : 'NPS', list.join('\n'));
    assert.ok(r.value && r.value.ok, JSON.stringify(r).slice(0, 300));
    queued += app.rows('Waiting').length;
    for (let i = 0; i < 12 && app.trigger(); i++) app.tickOnce();
    const left = app.rows('Waiting').length, job = app.ctx.Jobs.load('gadmin-drain');
    assert.strictEqual(left, 0, 'after ' + queued + ' queued writes in all, ' + left + ' rows cannot leave Waiting (grid ' + app.gas.book.getSheetByName('Waiting').getMaxRows() + ' rows). Job: ' + (job && ('failed=' + job.failed + ' "' + job.error + '"')));
  }
  assert.ok(queued > 999, 'the test queued ' + queued + ' writes: enough to use up the grid');
});

test('"Reject all" empties the queue whatever the tab\'s history', () => {
  const app = fresh();
  const inCopy = new Set(app.rows('GAdmin_Copy').filter((c) => c.status !== 'DEPROVISIONED').map((c) => c.serial));
  const list = app.rows('Devices').filter((d) => inCopy.has(d.serial)).slice(0, 300).map((d) => d.serial);
  app.district({ needApproval: 'yes' });
  for (let round = 1; round <= 4; round++) {
    const r = app.call('runBulk', 'school', round % 2 ? 'NES' : 'NPS', list.join('\n'));
    assert.ok(r.value && r.value.ok, JSON.stringify(r).slice(0, 300));
    const j = app.call('rejectWaiting', null);
    assert.ok(j.value && j.value.ok, 'round ' + round + ': ' + JSON.stringify(j).slice(0, 300));
    assert.strictEqual(app.rows('Waiting').length, 0, 'round ' + round);
  }
});
