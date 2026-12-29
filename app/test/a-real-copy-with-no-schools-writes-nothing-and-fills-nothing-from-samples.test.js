// A copy on the real services whose Management -> Schools tab is empty runs on the made-up sample schools (no role OUs). That is right for the
// demo and the test copy (their services are the fakes). On the real services it would write a Chromebook's OU on made-up schools, and every
// Audit OU check would be wrong. So such a copy writes nothing to Google Admin, imports nothing and starts no nightly copy: each refuses with
// the same one message, and Management -> Status shows it. Fill Management -> Schools and it all works again.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const FILL = /Management \u2192 Schools is empty.*Fill in Management \u2192 Schools first/;

// The real services' setting over the fake Google Admin, with an empty Schools tab (SETUP steps before the schools are filled in).
function realWithoutSchools() {
  const app = runCopies(makeApp({ as: ADMIN })); // copies first: the Schools tab of a made test copy is empty too
  app.ctx.RealServices = app.ctx.FakeServices;
  app.gas.state.props.SERVICES = 'real';
  app.ctx.Services.reset();
  app.ctx.District.forget();
  app.ctx.District.save({ email: ADMIN }, { studentDigits: '6' });
  return app;
}
const spareWithUser = (app) => {
  const inCopy = new Set(app.rows('GAdmin_Copy').filter((c) => c.status !== 'DEPROVISIONED').map((c) => c.serial));
  return app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && inCopy.has(x.serial));
};

test('an approved change on the sample schools does not reach Google Admin, and Status says why', () => {
  const app = realWithoutSchools();
  assert.strictEqual(app.call('status').value.schools.source, 'sample');
  const d = spareWithUser(app);
  const g = () => app.ctx.Services.gadmin().getDevice(d.serial);
  const before = JSON.stringify(g());
  const r = app.call('unassignDevice', d.serial, {});
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  assert.match(r.value.message, /Google Admin waits: writes are off/);
  const ap = app.call('approveWaiting', [d.serial]);
  drainQueue(app);
  assert.match(ap.error || '', FILL);
  assert.strictEqual(JSON.stringify(g()), before, 'Google Admin was written on made-up schools');
  const s = app.call('status').value;
  assert.strictEqual(s.writes.on, false);
  assert.match(s.writes.why, FILL);
  assert.match(s.schools.refusal, FILL);
});

test('turning the switch on does not get round it', () => {
  const app = realWithoutSchools();
  const r = app.call('setGAdminWrites', true);
  assert.strictEqual(app.call('status').value.writes.on, false, JSON.stringify(r));
});

test('an import and a nightly copy refuse with the same message', () => {
  const app = realWithoutSchools();
  const rec = app.rows('Devices').length;
  const imp = app.call('runImport', 'Serial,School,Role\nFXNEW0001,NPS,spare\n', 'devices', {}, '');
  assert.match(imp.error || '', FILL);
  assert.strictEqual(app.rows('Devices').length, rec);
  const copy = app.call('runCopy', 'gadminDevices');
  assert.match(copy.error || '', FILL);
  assert.strictEqual(app.ctx.Jobs.running().length, 0);
});

test('the same copy writes and imports once its schools are filled in', () => {
  const app = realWithoutSchools();
  app.schools(); // what Management -> Schools does: the F1 schools into the tab
  app.newExecution();
  assert.strictEqual(app.call('status').value.schools.source, 'tab');
  assert.strictEqual(app.call('status').value.writes.on, true);
  assert.strictEqual(app.call('status').value.schools.refusal, '');
});

test('a copy on the fakes keeps the samples: nothing refuses', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.Schools.forget();
  assert.strictEqual(app.ctx.Settings.servicesMode(), 'fake');
  assert.strictEqual(app.ctx.Schools.refusal(), '');
  assert.strictEqual(app.ctx.Actions.writes().on, true);
});
