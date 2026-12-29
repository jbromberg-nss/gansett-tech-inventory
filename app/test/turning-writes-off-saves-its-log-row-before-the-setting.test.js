// The writes switch and its Log row are saved inside one lock, the row first: a save that fails leaves the switch as it was, and the switch
// never changes without a row saying who changed it and why.
'use strict';

const assert = require('assert');
const { fresh } = require('./writes-helpers');

test('a Log save that fails leaves writes on', () => {
  const app = fresh();
  app.starts.push((a) => { const commit = a.ctx.Store.commit; a.ctx.Store.commit = function () { throw new Error('Service Spreadsheets failed'); }; });
  const r = app.call('setGAdminWrites', false, 'test');
  app.starts.length = 0;
  assert.ok(r.error, 'the call fails');
  assert.strictEqual(app.ctx.Actions.writes().on, true);
});

test('a switch that saves has its Log row with the reason', () => {
  const app = fresh();
  app.ok('setGAdminWrites', false, 'Google outage');
  assert.strictEqual(app.ctx.Actions.writes().on, false);
  assert.ok(app.rows('Log').some((l) => l.system === 'Setting' && l.field === 'gadminWrites' && l['new'] === 'off: Google outage'));
});
