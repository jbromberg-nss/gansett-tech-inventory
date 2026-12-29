// A setting that changes who may export every student's name, or what the Audit checks, was saved first and its Log row after, under the
// lock. A lock busy for 10 seconds answered "Busy: try again" with the setting already changed, and the second try found nothing to change
// and logged nothing (review 3, m2). Now the Log row and the setting are written together inside the lock, the row first.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

const cases = [
  ['setExports', () => ['admins'], 'FULL_EXPORTS'],
  ['saveArchive', () => [{ daily: true }], 'ARCHIVE'],
  ['saveAuditFlags', (app) => { const f = JSON.parse(JSON.stringify(app.ctx.Audit.flags())); f[0].on = !f[0].on; return [f]; }, 'AUDIT_FLAGS'],
  ['changeHashKey', () => [], 'HASH_KEY']
];

for (const [fn, argsOf, key] of cases) {
  test(fn + ': a save that answers "Busy" changes nothing, and the save that goes through leaves its Log row', () => {
    const app = makeApp({ as: ADMIN });
    app.gas.state.props.HASH_KEY = 'the-old-key'; // a key there already
    const args = argsOf(app), before = app.gas.state.props[key], rows = app.rows('Log').length;
    app.newExecution();
    app.gas.state.lockHeld = true;
    const busy = app.call(fn, ...args);
    app.gas.state.lockHeld = false;
    assert.match(busy.error, /Busy/, fn + ' answers busy');
    assert.strictEqual(app.gas.state.props[key], before, 'the setting did not move');
    assert.strictEqual(app.rows('Log').length, rows, 'nor was anything logged');
    app.newExecution();
    const ok = app.call(fn, ...args);
    assert.ok(!ok.error, ok.error);
    assert.notStrictEqual(app.gas.state.props[key], before, 'now it moved');
    assert.ok(app.rows('Log').slice(rows).some((r) => r.system === 'Setting'), 'and its Log row is there');
  });
}
