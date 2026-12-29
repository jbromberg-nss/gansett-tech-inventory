// Dell warranty lookup (T36), on the fake Dell API.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const app0 = () => { const app = runCopies(makeApp({ as: ADMIN })); app.as('astella@nssk12.org'); return app; };

test('the latest end date across entitlements wins', () => {
  const app = makeApp({ seed: false });
  const best = app.ctx.Warranty.latest({ entitlements: [{ endDate: '2027-08-14T23:59:59Z', serviceLevelDescription: 'Basic' }, { endDate: '2028-08-14T23:59:59Z', serviceLevelDescription: 'ProSupport' }, { endDate: 'x' }] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(best)), { end: '2028-08-14', level: 'ProSupport' });
});

test('Check at Dell: a Dell device gets Dell\'s date as one undoable change; a non-Dell says so', () => {
  const app = app0();
  const models = Object.fromEntries(app.rows('GAdmin_Copy').map((c) => [c.serial, c.model]));
  const dell = app.rows('Devices').find((d) => app.ctx.Warranty.isDell(d.model || models[d.serial]));
  const other = app.rows('Devices').find((d) => !app.ctx.Warranty.isDell(d.model || models[d.serial]) && !d.model.match(/dell/i));
  const r = app.call('checkWarranty', dell.serial).value;
  assert.ok(r.ok, r.message);
  assert.match(r.message, /^Dell says \d{4}-\d\d-\d\d \(.+\)/);
  const now = app.rows('Devices').find((d) => d.serial === dell.serial).warrantyEnd;
  assert.match(now, /^\d{4}-08-14$/);
  if (r.txId) {
    assert.ok(app.call('undoTransaction', r.txId).value.ok);
    assert.strictEqual(app.rows('Devices').find((d) => d.serial === dell.serial).warrantyEnd, dell.warrantyEnd);
  }
  if (other) assert.match(app.call('checkWarranty', other.serial).value.message, /Not a Dell/);
});

test('Check all: admins only; one transaction; a second run changes nothing', () => {
  const app = app0();
  assert.match(app.call('checkAllWarranties').error, /Only admins/);
  app.as(ADMIN);
  const r = app.call('checkAllWarranties').value;
  assert.ok(r.ok, r.message);
  assert.ok(r.checked > 10 && r.changed > 0, r.message);
  assert.match(app.call('checkAllWarranties').value.message, /; 0 dates changed\.$/);
});

test('the real Dell layer refuses test serials and more than 100 tags', () => {
  const app = makeApp({ seed: false, props: { SERVICES: 'real' } });
  assert.throws(() => app.ctx.Services.dell().getWarranties(['FXVM0SD']), /refuses a test serial/);
  assert.throws(() => app.ctx.Services.dell().getWarranties(Array.from({ length: 101 }, (_, i) => 'A' + i)), /at most 100/);
});
