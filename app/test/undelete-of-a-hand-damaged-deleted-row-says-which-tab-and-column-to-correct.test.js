// Rules 6 and 9: every device, in inventory and in Deleted devices, has a school that exists in Management → Schools, so Undelete asks
// nothing: a device comes back at the school it had. A Deleted_Devices row with no school (or a school that is gone) was typed over in
// the Sheet by hand, and Undelete says which tab and column to correct instead of asking the technician to pick one.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

// A spare at NPS, deleted through the tool: its Deleted_Devices row has the school it had.
function deleted() {
  const app = makeApp({ as: TECH });
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'spare' && !x.person);
  const del = app.call('deleteDevice', d.serial, 'other: test', {}).value;
  assert.ok(del && del.ok, JSON.stringify(del));
  return { app, d };
}

test('Undelete of a row whose School cell was blanked by hand is refused, names the tab and the column, asks no school question and writes nothing', () => {
  const { app, d } = deleted();
  app.byHand('Deleted_Devices', d.serial, { school: '' });
  const log = app.rows('Log').length;
  const r = app.call('undeleteDevice', d.serial, {}).value;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.needSchool, undefined, 'the page has no school question for Undelete any more');
  assert.strictEqual(r.message.indexOf(d.serial + ' cannot come back: the School cell of its row in the Deleted_Devices tab is blank'), 0, r.message);
  assert.match(r.message, /An admin types a school code from Management \u2192 Schools in the School column of that row, then it can be tried again\./);
  assert.ok(!app.rows('Devices').some((x) => x.serial === d.serial), 'still deleted');
  assert.strictEqual(app.rows('Log').length, log, 'nothing was logged');
});

test('a school typed in an old Undelete call is ignored: the row is what decides, so a hand-damaged row cannot be bypassed by asking for a school', () => {
  const { app, d } = deleted();
  app.byHand('Deleted_Devices', d.serial, { school: '' });
  const r = app.call('undeleteDevice', d.serial, { school: 'NPS' }).value;
  assert.strictEqual(r.ok, false, JSON.stringify(r));
  assert.ok(!app.rows('Devices').some((x) => x.serial === d.serial), 'still deleted');
});

test('Undelete of a row that names a school which is not in Management → Schools says which school, tab and column', () => {
  const { app, d } = deleted();
  app.byHand('Deleted_Devices', d.serial, { school: 'ZZZ' });
  const r = app.call('undeleteDevice', d.serial, {}).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, new RegExp(d.serial + ' cannot come back: the School cell of its row in the Deleted_Devices tab names ZZZ, which is not in Management \u2192 Schools'));
  assert.ok(!app.rows('Devices').some((x) => x.serial === d.serial), 'still deleted');
});

test('once the cell is corrected by hand, Undelete brings the device back at that school as a spare', () => {
  const { app, d } = deleted();
  app.byHand('Deleted_Devices', d.serial, { school: '' });
  assert.strictEqual(app.call('undeleteDevice', d.serial, {}).value.ok, false);
  app.byHand('Deleted_Devices', d.serial, { school: 'NHS' });
  const ok = app.call('undeleteDevice', d.serial, {}).value;
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  const back = app.rows('Devices').find((x) => x.serial === d.serial);
  assert.deepStrictEqual(plain([back.school, back.role, back.person]), ['NHS', 'spare', '']);
});

test('a device that had a school still comes back at it with no question', () => {
  const { app, d } = deleted();
  const r = app.call('undeleteDevice', d.serial, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.needSchool, undefined);
  assert.strictEqual(app.rows('Devices').find((x) => x.serial === d.serial).school, 'NPS');
});

test('Import\'s undelete line for a hand-damaged deleted row says the same, and the row is not undeleted', () => {
  const { app, d } = deleted();
  app.byHand('Deleted_Devices', d.serial, { school: '' });
  const csv = 'Serial,Model,School,Role\n' + d.serial + ',Dell 3120,NPS,Spare';
  app.as('sdomenicali@nssk12.org');
  const p = app.call('previewImport', csv, 'devices', { 2: { undelete: true } }).value;
  assert.strictEqual(p.rows[0].status, 'deleted', 'ticking it does not bring it back');
  assert.match(p.rows[0].text, /cannot come back: the School cell of its row in the Deleted_Devices tab is blank/);
  const run = app.call('runImport', csv, 'devices', { 2: { undelete: true } }).value;
  assert.ok(!app.rows('Devices').some((x) => x.serial === d.serial), 'still deleted after a run: ' + JSON.stringify(plain(run)).slice(0, 200));
});
