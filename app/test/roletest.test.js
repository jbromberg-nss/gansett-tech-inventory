// The role test (T22), run here against the fake Google Admin: every call is
// tried, every value is put back, and the output names nobody.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function setUp() {
  const app = makeApp({ as: ADMIN });
  const g = app.ctx.Services.gadmin();
  const devices = plain(g.listDevices({ maxResults: 300 }).chromeosdevices);
  const spare = devices.find((d) => d.status === 'ACTIVE' && d.annotatedUser && /\/Students\//.test(d.orgUnitPath));
  const other = devices.find((d) => d.orgUnitPath !== spare.orgUnitPath && d.status === 'ACTIVE');
  const retire = devices.find((d) => d.status === 'ACTIVE' && d.serialNumber !== spare.serialNumber && d.serialNumber !== other.serialNumber);
  const user = plain(g.listUsers({ maxResults: 1 }).users[0]).primaryEmail;
  return { app, g, spare, other, retire, user };
}

test('roleTest: only the tool account; it needs ROLE_TEST_SERIAL', () => {
  const { app } = setUp();
  assert.match(app.call('roleTest').error, /Only the tool account/);
  app.as(app.gas.state.owner);
  assert.match(app.call('roleTest').error, /Set ROLE_TEST_SERIAL/);
});

test('roleTest: reads, writes and puts back, moves there and back, reads a user; names nobody', () => {
  const { app, g, spare, other, user } = setUp();
  const props = app.gas.state.props;
  props.ROLE_TEST_SERIAL = spare.serialNumber.toLowerCase();
  props.ROLE_TEST_OU = other.orgUnitPath;
  props.ROLE_TEST_USER = user;
  app.as(app.gas.state.owner);
  const out = app.call('roleTest').value;
  assert.ok(out, 'ran');
  assert.match(out, /^Role test on the FAKE Google Admin/);
  ['Read the test device', 'Write annotated user, location, Asset ID and notes', 'Put the four fields back',
    'Move to ROLE_TEST_OU', 'Move back to its own OU', 'Read one user'].forEach((s) => assert.match(out, new RegExp('^PASS ' + s, 'm'), s));
  assert.match(out, /^SKIP Deprovision/m);
  assert.match(out, /^PASS Read the organizational units: \d+ read/m);
  assert.match(out, /7 passed, 0 failed, 2 skipped\.$/);
  const now = plain(g.getDevice(spare.serialNumber));
  ['annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes', 'orgUnitPath'].forEach((k) => assert.strictEqual(now[k] || '', spare[k] || '', k + ' put back'));
  assert.ok(!out.includes(spare.serialNumber) && !/@/.test(out), 'no serial or email in the output');
});

test('roleTest: outside device, deprovision only an e-waste device, OU read', () => {
  const { app, g, spare, other, retire } = setUp();
  const props = app.gas.state.props;
  props.ROLE_TEST_SERIAL = spare.serialNumber;
  props.ROLE_TEST_OUTSIDE_SERIAL = other.serialNumber;
  props.ROLE_TEST_DEPROVISION = spare.serialNumber;
  app.as(app.gas.state.owner);
  let out = app.call('roleTest').value;
  assert.match(out, /^FAIL Deprovision: refused: ROLE_TEST_DEPROVISION must be an e-waste device/m);
  assert.strictEqual(plain(g.getDevice(spare.serialNumber)).status, 'ACTIVE');
  // The fake grants everything, so the outside write is reported as a failure.
  assert.match(out, /^NOTE Outside device is readable/m);
  assert.match(out, /^FAIL Outside device accepted a write/m);

  props.ROLE_TEST_DEPROVISION = retire.serialNumber;
  delete props.ROLE_TEST_OUTSIDE_SERIAL;
  out = app.call('roleTest').value;
  assert.match(out, /^PASS Deprovision the e-waste device: status now DEPROVISIONED/m);
  assert.match(out, /^PASS Read the organizational units: \d+ read/m);
  assert.ok(!/Create an OU|Role test \(delete me\)/.test(out), 'the role test creates nothing');
  assert.ok(!out.includes(retire.serialNumber));
});

test('Status says which account the page runs as', () => {
  const { app } = setUp();
  assert.strictEqual(app.call('status').value.runsAs, app.gas.state.owner);
});
