// "Only what changed" (D9, 2026-12-28) in Audit: the compare step leaves alone exactly the Google fields the tool itself has queued (a
// Waiting row's field list), so a hand change to any other field of a device with a write waiting is still found; a hand change an
// unrelated edit now leaves in place is found; and each fix writes the field its finding is about.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.audit = () => app.call('auditList', '').value;
  app.finding = (check, serial) => app.audit().findings.find((f) => f.check === check && f.serial === serial);
  app.refresh = () => runCopies(app, ['gadminDevices']);
  return app;
}
const active = (app, d) => { const x = app.g.getDevice(d.serial); return !!x && x.status === 'ACTIVE'; };
const assigned = (app, n) => app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && active(app, d))[n || 0];
// Moves a device to another OU in Google Admin, the way someone would by hand.
const moveByHand = (app, serial, ou) => {
  const ids = {}; ids[serial] = app.g.getDevice(serial).deviceId;
  assert.strictEqual(app.g.moveDevices([serial], ou, ids)[0].result, 'done');
};
const written = (app, d) => assert.ok(app.call('resyncDevice', d.serial, {}).value.ok); // the tool has written the annotated fields of this device

test('a hand-typed Asset ID that a notes edit leaves in place is an "outside" finding, and the fix writes the Asset ID and nothing else', () => {
  const app = fresh();
  const d = assigned(app);
  written(app, d);
  app.tick();
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED' });
  assert.ok(app.call('editDevice', d.serial, { notes: 'charger missing' }, {}).value.ok);
  app.refresh();
  const f = app.finding('outside', d.serial);
  assert.ok(f, 'Audit raises a finding: the edit left the hand change in place');
  assert.match(f.text, /Asset ID is "HAND-TYPED"/);
  const put = f.fixes.find((x) => x.label === 'Put it back from the record');
  assert.deepStrictEqual(put.args, [d.serial, { fields: ['annotatedAssetId'] }]);
  app.g.patchDevice(d.serial, { annotatedLocation: 'typed place' });
  assert.ok(app.call('resyncDevice', put.args[0], put.args[1]).value.ok);
  assert.strictEqual(app.g.getDevice(d.serial).annotatedAssetId || '', app.dev(d.serial).number || '');
  assert.strictEqual(app.g.getDevice(d.serial).annotatedLocation, 'typed place', 'a fix writes the field of its finding only');
});

test('a device with a notes write waiting still gets a finding for a hand-typed Asset ID, and none for the notes the tool has queued', () => {
  const app = fresh();
  const d = assigned(app);
  written(app, d);
  app.tick();
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED', notes: 'typed in Google' });
  app.call('setGAdminWrites', false, 'test: hold the writes');
  assert.ok(app.call('editDevice', d.serial, { notes: 'record words' }, {}).value.ok);
  app.refresh();
  const f = app.finding('outside', d.serial);
  assert.ok(f, 'the Asset ID is not queued: it is compared');
  assert.match(f.text, /Asset ID is "HAND-TYPED"/);
  assert.doesNotMatch(f.text, /notes/, 'the notes are queued: the tool is about to write them');
});

test('a person change waiting for approval makes no "behind" finding for the fields it will write', () => {
  const app = fresh();
  const d = assigned(app, 0), other = assigned(app, 1);
  written(app, d);
  app.tick();
  app.district({ needApproval: 'yes' });
  app.call('unassignDevice', d.serial, {});
  app.refresh();
  assert.ok(app.rows('Waiting').some((w) => w.serial === d.serial));
  assert.ok(!app.finding('behind', d.serial), 'the user and location are queued, not behind');
  assert.ok(!app.finding('outside', d.serial));
  assert.ok(other);
});

test('after an edit, a device the tool has written only notes on is a never-written device (the annotate list), not a hand change', () => {
  const app = fresh();
  const d = assigned(app);
  assert.ok(app.call('editDevice', d.serial, { notes: 'first thing the tool wrote here' }, {}).value.ok);
  app.refresh();
  assert.ok(!app.finding('outside', d.serial), 'no claim that someone changed the Asset ID by hand');
  assert.ok(!app.finding('behind', d.serial));
  const list = app.audit().findings.find((f) => f.check === 'annotate' && f.school === 'NPS');
  assert.ok(list.devices.includes(d.serial), 'it is still on the list of devices the tool has not annotated');
});

test('the Audit fix for a wrong OU writes the OU alone; the one for a device never annotated writes the annotated user, location and Asset ID', () => {
  const app = fresh();
  const d = assigned(app);
  written(app, d);
  app.tick();
  moveByHand(app, d.serial, '/NPS/Students/Spares');
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED' });
  app.refresh();
  const ou = app.finding('ou', d.serial);
  assert.ok(ou, 'Audit says it is in the wrong OU');
  assert.deepStrictEqual(ou.fixes[0].args, [d.serial, { fields: ['orgUnitPath'] }]);
  assert.ok(app.call('resyncDevice', ou.fixes[0].args[0], ou.fixes[0].args[1]).value.ok);
  assert.strictEqual(app.g.getDevice(d.serial).orgUnitPath, '/NPS/Students/2034');
  assert.strictEqual(app.g.getDevice(d.serial).annotatedAssetId, 'HAND-TYPED', 'the OU fix did not touch the Asset ID');
  const annotate = app.audit().findings.find((f) => f.check === 'annotate' && f.school === 'NPS');
  assert.deepStrictEqual(annotate.fixes[0].args[1], { fields: ['annotatedUser', 'annotatedLocation', 'annotatedAssetId'] });
});

test('the fix for a "Google Admin names someone else" finding writes the person\'s annotated user and location, not the Asset ID', () => {
  const app = fresh();
  const d = assigned(app), other = assigned(app, 1);
  written(app, d);
  app.tick();
  app.g.patchDevice(d.serial, { annotatedUser: other.person, annotatedAssetId: 'HAND-TYPED' });
  app.refresh();
  const f = app.finding('annotated', d.serial);
  assert.ok(f, 'Audit finds Google Admin naming someone else');
  assert.deepStrictEqual(f.fixes[0].args, [d.serial, { fields: ['annotatedUser', 'annotatedLocation'] }]);
  assert.ok(app.call('resyncDevice', f.fixes[0].args[0], f.fixes[0].args[1]).value.ok);
  assert.notStrictEqual(app.g.getDevice(d.serial).annotatedUser, other.person);
  assert.strictEqual(app.g.getDevice(d.serial).annotatedAssetId, 'HAND-TYPED');
});

test('the device page\'s own "write the record" button still writes the whole device', () => {
  const app = fresh();
  const d = assigned(app);
  written(app, d);
  app.tick();
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED', annotatedLocation: 'typed place', notes: 'typed note' });
  assert.ok(app.call('resyncDevice', d.serial, {}).value.ok);
  const g = app.g.getDevice(d.serial);
  assert.strictEqual(g.annotatedAssetId || '', app.dev(d.serial).number || '');
  assert.notStrictEqual(g.annotatedLocation, 'typed place');
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(g.notes), app.dev(d.serial).notes || '');
});
