// ADR-0005 rules 6, 45 and 68: every device, in inventory and in Deleted devices, holds a school that exists. So Management → Schools
// refuses to retire a school that a device in inventory holds (naming the count), refuses one that only deleted devices hold until the
// admin says which school those rows go to, and moves those rows in the same save: no row is ever left at a school that is gone.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

function withTemp() {
  const app = makeApp({ as: ADMIN });
  app.schools();
  const st = () => app.call('schoolsState').value.schools;
  assert.ok(!app.call('saveSchools', st().concat([{ code: 'TMP', name: 'Temp school' }])).error);
  return { app, st, without: (code) => st().filter((s) => s.code !== code) };
}
const everySchoolExists = (app) => {
  const codes = app.call('schoolsState').value.schools.map((s) => s.code);
  ['Devices', 'Deleted_Devices'].forEach((tab) => app.rows(tab).forEach((r) => assert.ok(codes.includes(r.school), tab + ' ' + r.serial + ' is at "' + r.school + '", which is not a school')));
};

test('a school that a device in inventory holds cannot be retired: the refusal counts the devices and nothing changes', () => {
  const { app, st, without } = withTemp();
  assert.ok(app.call('addDevice', { serial: 'HOLDTMP01', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok);
  assert.ok(app.call('addDevice', { serial: 'HOLDTMP02', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok);
  const before = JSON.stringify(st());
  const r = app.call('saveSchools', without('TMP'));
  assert.match(r.error, /^TMP still holds 2 devices, so it cannot be retired\. Move or delete the devices in Management → Bulk actions/);
  assert.strictEqual(JSON.stringify(st()), before, 'the school is still there');
  assert.strictEqual(app.call('schoolHolds', 'TMP').value.devices, 2);
  everySchoolExists(app);
});

test('a school that only deleted devices hold cannot be retired until the admin says where their rows go, and the count is in the refusal', () => {
  const { app, without } = withTemp();
  assert.ok(app.call('addDevice', { serial: 'HOLDTMP03', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok);
  assert.ok(app.call('deleteDevice', 'HOLDTMP03', 'e-waste: cracked', {}).value.ok);
  assert.match(app.call('saveSchools', without('TMP')).error, /^TMP still holds 1 deleted device, so it cannot be retired yet\. Say which school its deleted devices go to\./);
  assert.match(app.call('saveSchools', without('TMP'), { deletedTo: 'TMP' }).error, /being retired|not a school/, 'not to the school being retired');
  // A thrown message never repeats what the page sent (rule 24): the refusal says the school is not one, without the code that was typed.
  const typed = app.call('saveSchools', without('TMP'), { deletedTo: 'XXX' }).error;
  assert.match(typed, /not a school/);
  assert.ok(!typed.includes('XXX'), typed);
  assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === 'HOLDTMP03').school, 'TMP', 'nothing moved while it was refused');
});

test('with a school named, the deleted rows move in the same save, so no row is left at the school that is gone', () => {
  const { app, without } = withTemp();
  ['HOLDTMP04', 'HOLDTMP05'].forEach((s) => {
    assert.ok(app.call('addDevice', { serial: s, school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok);
    assert.ok(app.call('deleteDevice', s, 'e-waste: cracked', {}).value.ok);
  });
  const out = app.call('saveSchools', without('TMP'), { deletedTo: 'NPS' });
  assert.ok(!out.error, out.error);
  ['HOLDTMP04', 'HOLDTMP05'].forEach((s) => assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === s).school, 'NPS', s));
  everySchoolExists(app);
});

test('a school added in the same save can be where the deleted rows of a retired school go', () => {
  const { app, st, without } = withTemp();
  assert.ok(app.call('addDevice', { serial: 'HOLDTMP06', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok);
  assert.ok(app.call('deleteDevice', 'HOLDTMP06', 'e-waste: cracked', {}).value.ok);
  const out = app.call('saveSchools', without('TMP').concat([{ code: 'NEW', name: 'New school' }]), { deletedTo: 'NEW' });
  assert.ok(!out.error, out.error);
  assert.ok(st().some((s) => s.code === 'NEW'));
  assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === 'HOLDTMP06').school, 'NEW');
  everySchoolExists(app);
});
