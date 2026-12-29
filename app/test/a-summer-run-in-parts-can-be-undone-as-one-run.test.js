// Review round 3, year part m8. A summer write step over more devices than one part holds is committed part by part, each part its own
// transaction "(run n of m)" with its own Undo, while the file header said "a run is one transaction with one Undo". Undoing the first part
// left the others done. The Undo preview says which part it is and offers to undo every part of the run (last part first).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';

test('the Undo of one part says "run 1 of 3", and "undo the whole run" takes every part back', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  app.ctx.Bulk.MAX = 10;
  const step = () => app.call('summerState', 'NHS').value.steps.find((s) => s.id === 'leavingSpares');
  const total = step().rows.filter((r) => !r.problem).length;
  const parts = Math.ceil(total / 10);
  assert.ok(parts >= 3, 'the F1 graduates need three parts: ' + total);
  const txIds = [];
  for (let i = 1; i <= parts; i++) { const r = app.call('runSummerWrite', 'leavingSpares', { school: 'NHS', part: i, of: parts }); drainQueue(app); txIds.push(r.value.txId); }
  assert.strictEqual(step().rows.filter((r) => !r.problem).length, 0, 'every part ran');

  const p = app.call('undoPreview', txIds[0], '').value;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.series)), { part: 1, of: parts, count: parts, txIds });
  assert.match(p.action, /\(run 1 of \d+\)$/);
  assert.strictEqual(app.call('undoPreview', txIds[1], '').value.series.part, 2);

  const r = app.call('undoTransaction', txIds[0], '', { wholeRun: true });
  drainQueue(app);
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.match(r.value.message, new RegExp('Undid ' + parts + ' of ' + parts + ' runs'));
  assert.strictEqual(step().rows.filter((x) => !x.problem).length, total, 'all the devices are assigned again');
});

test('a part that is not one of a series has no series, and an ordinary change has none either', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const dev = app.rows('Devices').find((d) => d.role === 'spare');
  const done = app.call('editDevice', dev.serial, { notes: 'x' }, {});
  const p = app.call('undoPreview', done.value.txId, '').value;
  assert.strictEqual(p.series, null);
});
