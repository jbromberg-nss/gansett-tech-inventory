// installTriggers (run once in the editor, SETUP) makes the nightly copies and the weekly Dell check. The page cannot show a wrong schedule:
// a daily trigger made weekly just means the copies are a week old, and the Audit reads them. Running it twice must not double them.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const mine = (app, fn) => app.gas.state.triggers.filter((t) => t.getHandlerFunction() === fn);

test('the nightly copies run every day at 2 a.m.; the Dell warranty check runs on Sundays at 3 a.m.', () => {
  const app = makeApp({});
  app.as(app.gas.state.owner);
  const r = app.call('installTriggers');
  assert.ok(!r.error, r.error);
  const nightly = mine(app, 'nightly'), weekly = mine(app, 'weeklyWarranty');
  assert.strictEqual(nightly.length, 1);
  assert.strictEqual(weekly.length, 1);
  assert.deepStrictEqual([nightly[0].everyDays, nightly[0].atHour], [1, 2], 'nightly: every day at 2');
  assert.deepStrictEqual([weekly[0].weekDay, weekly[0].atHour, weekly[0].everyDays], ['SUNDAY', 3, undefined], 'weeklyWarranty: Sundays at 3, not daily');
  assert.match(r.value, /2 a\.m\..*Sundays at 3 a\.m\./);
});

test('running it again leaves one of each, and leaves the timed job\'s own triggers alone', () => {
  const app = makeApp({});
  app.as(app.gas.state.owner);
  app.ctx.ScriptApp.newTrigger('jobTick').timeBased().after(10000).create();
  app.call('installTriggers');
  app.call('installTriggers');
  assert.strictEqual(mine(app, 'nightly').length, 1);
  assert.strictEqual(mine(app, 'weeklyWarranty').length, 1);
  assert.strictEqual(mine(app, 'jobTick').length, 1, 'a running job keeps its follow-up trigger');
});
