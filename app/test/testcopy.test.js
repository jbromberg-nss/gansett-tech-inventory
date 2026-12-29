// The test copy's one-time setup (T23), run here over the fakes before it
// runs in Google: test-copy/TestCopy.js with the fixtures as FixtureData.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeApp, fixtures } = require('../local/app');

const OWNER = 'gti-tool@nssk12.org';

function testCopy() {
  const app = makeApp({ seed: false });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'test-copy', 'TestCopy.js'), 'utf8'), app.ctx, { filename: 'TestCopy.js' });
  const fx = fixtures.load();
  app.ctx.__files__ = { FixtureData: JSON.stringify({ fakes: fx.fakes, rows: { techs: fx.rows.techs, devices: fx.rows.devices } }) };
  return { app, fx };
}

test('setupTestCopy: fakes in a new fake-data Sheet, F1 techs and devices, the owner an admin, copies started', () => {
  const { app, fx } = testCopy();
  assert.match(app.as('astella@nssk12.org').call('setupTestCopy').error, /Only the tool account/);
  const r = app.as(OWNER).call('setupTestCopy');
  assert.ok(!r.error, r.error);
  assert.match(r.value, new RegExp('^Test copy ready: fakes seeded, ' + fx.rows.devices.length + ' devices loaded'));
  const props = app.gas.state.props;
  assert.strictEqual(props.SERVICES, 'fake');
  assert.ok(app.gas.books[props.FAKE_DATA_SHEET_ID].getSheetByName('gadminDevices'));
  const techs = app.rows('Techs');
  assert.ok(techs.some((t) => t.email === OWNER && t.role === 'admin'));
  assert.strictEqual(techs.length, fx.rows.techs.length + 1);
  assert.strictEqual(app.rows('Devices').length, fx.rows.devices.length);
  const handlers = app.gas.state.triggers.map((t) => t.getHandlerFunction()).sort();
  assert.deepStrictEqual(handlers, ['jobTick', 'nightly']);

  // The copies finish on their ticks, then the page works for an F1 tech.
  for (let i = 0; i < 60 && app.ctx.Jobs.running().length; i++) {
    const trig = app.gas.state.triggers.find((t) => t.getHandlerFunction() === 'jobTick');
    app.call('jobTick', { triggerUid: trig.getUniqueId() });
  }
  assert.strictEqual(app.rows('People').length, fx.fakes.gadminUsers.length);
  const list = app.as('astella@nssk12.org').call('searchList', 'NPS').value;
  assert.ok(list.devices.find((d) => d.serial === 'FXVM0SD').model);
});

test('setupTestCopy again re-seeds the fakes and keeps the master record', () => {
  const { app } = testCopy();
  app.as(OWNER).call('setupTestCopy');
  app.as('astella@nssk12.org').call('editDevice', 'FXVM0SD', { notes: 'front desk' }); // not a room: an assigned device has none
  const again = app.as(OWNER).call('setupTestCopy');
  assert.match(again.value, /, 0 devices loaded/);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === 'FXVM0SD').notes, 'front desk');
  assert.strictEqual(app.gas.state.triggers.filter((t) => t.getHandlerFunction() === 'nightly').length, 1);
});

test('setupTestCopy refuses a copy whose SERVICES is real', () => {
  const { app } = testCopy();
  app.gas.state.props.SERVICES = 'real';
  assert.match(app.as(OWNER).call('setupTestCopy').error, /not the test copy/);
});
