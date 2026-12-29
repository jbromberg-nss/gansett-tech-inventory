// Undo may not break a rule (ADR-0005 rules 17 and 54), the school half: it never puts a device back at a school that
// has been retired since (rule 45), and never leaves one with no school or no role (rule 6). Such an Undo is refused as a
// whole (owner decision 2026-12-22), the preview says why, and nothing is written; fixing the field by hand first makes it
// a field "changed since", which Undo leaves alone while the rest goes back. The texts are in
// undo-refuses-when-a-rule-would-break.test.js.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';
const WHEN = '2026-12-09T15:00:00.000Z';

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  let clock = Date.parse(WHEN);
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').find((d) => d.serial === s);
  return app;
}
const skip = (pre, serial, field) => pre.devices.find((d) => d.serial === serial).skipped.find((s) => s.field === field);
const codes = (app) => app.call('schoolsState').value.schools.map((s) => s.code);
// A temporary school TMP, a device at it, the device moved to NPS, then TMP retired. Returns the Edit's transaction id.
function retiredAfterMove(app, extra) {
  app.schools();
  const st = () => app.call('schoolsState').value.schools;
  assert.ok(!app.call('saveSchools', st().concat([{ code: 'TMP', name: 'Temp school' }])).error);
  assert.ok(app.call('addDevice', { serial: 'RVWTMP01', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok);
  app.tick();
  const mv = app.call('editDevice', 'RVWTMP01', Object.assign({ school: 'NPS' }, extra || {}), {}).value;
  assert.ok(mv.ok, mv.message);
  app.tick();
  const ret = app.call('saveSchools', st().filter((s) => s.code !== 'TMP'));
  assert.ok(!ret.error, 'retire: ' + ret.error);
  assert.ok(!codes(app).includes('TMP'));
  app.tick();
  return mv.txId;
}

test('Undo of a move off a school that has been retired since is refused, and the preview says the school is gone (rules 45, 6, 54)', () => {
  const app = fresh(ADMIN);
  const tx = retiredAfterMove(app);
  const pre = app.call('undoPreview', tx).value;
  const s = skip(pre, 'RVWTMP01', 'school');
  assert.deepStrictEqual([s.why, s.want, s.now], ['school', 'TMP', 'NPS']);
  assert.deepStrictEqual(pre.devices[0].back, []);
  const u = app.call('undoTransaction', tx).value;
  assert.strictEqual(u.ok, false);
  assert.match(u.message, /^Nothing was undone/);
  assert.match(u.message, /RVWTMP01 would go back to the school TMP, which is not a school any more/);
  assert.strictEqual(app.dev('RVWTMP01').school, 'NPS', 'still at NPS: not at "TMP", which is not a school');
});

test('one refused field refuses the whole transaction (the room does not go back either); once the school is set by hand, the rest goes back', () => {
  const app = fresh(ADMIN);
  const tx = retiredAfterMove(app, { room: 'B12' });
  assert.strictEqual(app.dev('RVWTMP01').room, 'B12');
  const pre = app.call('undoPreview', tx).value;
  assert.deepStrictEqual(pre.devices[0].back.map((b) => [b.field, b.to]), [['room', '']]);
  assert.strictEqual(skip(pre, 'RVWTMP01', 'school').why, 'school');
  const u = app.call('undoTransaction', tx).value;
  assert.strictEqual(u.ok, false, 'refused as a whole');
  assert.strictEqual(app.dev('RVWTMP01').room, 'B12', 'the room stayed too');
  // fix first, as the message says: set the school by hand; it is a field changed since now, and the room goes back
  assert.ok(app.call('editDevice', 'RVWTMP01', { school: 'NHS' }, {}).value.ok);
  app.tick();
  const again = app.call('undoTransaction', tx).value;
  assert.ok(again.ok, again.message);
  assert.deepStrictEqual([app.dev('RVWTMP01').school, app.dev('RVWTMP01').room], ['NHS', '']);
});

test('Undo of a school change at a school that still exists goes back as before', () => {
  const app = fresh();
  const dev = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.number && !d.person);
  const mv = app.call('editDevice', dev.serial, { school: 'NHS' }, {}).value;
  assert.ok(mv.ok, mv.message);
  app.tick();
  const u = app.call('undoTransaction', mv.txId).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(app.dev(dev.serial).school, 'NPS');
});

test('Undo of the Set school of a device that had none is refused, so it never ends with no school (rules 6, 54)', () => {
  const app = fresh();
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person);
  app.byHand('Devices', d.serial, { school: '' }); // only a hand edit of the Sheet leaves a device without a school
  const f = app.call('fillDevice', d.serial, { school: 'NPS' }, {}).value;
  assert.ok(f.ok, f.message);
  app.tick();
  const pre = app.call('undoPreview', f.txId).value;
  const s = skip(pre, d.serial, 'school');
  assert.deepStrictEqual([s.why, s.now, s.want], ['required', 'NPS', '']);
  const u = app.call('undoTransaction', f.txId).value;
  assert.strictEqual(u.ok, false);
  assert.match(u.message, /Nothing was undone/);
  assert.strictEqual(app.dev(d.serial).school, 'NPS');
});

test('Undo of a role filled in for a device that had none is refused, so it never ends with no role (rules 6, 54)', () => {
  const app = fresh();
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'spare' && !x.person && !x.number);
  app.byHand('Devices', d.serial, { role: '' }); // only a hand edit of the Sheet leaves a device without a role
  assert.strictEqual(app.dev(d.serial).role, '');
  const f = app.call('fillDevice', d.serial, { role: 'spare' }, {}).value;
  assert.ok(f.ok, f.message);
  app.tick();
  const pre = app.call('undoPreview', f.txId).value;
  assert.deepStrictEqual([skip(pre, d.serial, 'role').why, skip(pre, d.serial, 'role').want], ['required', '']);
  assert.strictEqual(app.call('undoTransaction', f.txId).value.ok, false);
  assert.strictEqual(app.dev(d.serial).role, 'spare');
});

test('Undo of the school move of a retiring school\'s deleted device: refused while deleted; once undeleted, the retired school is not put back', () => {
  const app = fresh(ADMIN);
  app.schools();
  const st = () => app.call('schoolsState').value.schools;
  assert.ok(!app.call('saveSchools', st().concat([{ code: 'TMP', name: 'Temp school' }])).error);
  assert.ok(app.call('addDevice', { serial: 'RVWTMP02', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok);
  assert.ok(app.call('deleteDevice', 'RVWTMP02', 'e-waste: cracked', {}).value.ok);
  app.tick();
  const out = app.call('saveSchools', st().filter((s) => s.code !== 'TMP'), { deletedTo: 'NPS' });
  assert.ok(!out.error, out.error);
  const tx = app.rows('Log').find((r) => r.action === 'School settings' && r.system === 'Record' && r.serial === 'RVWTMP02').txId;
  // the device is deleted: nothing on it is changed by an older transaction (rule 8)
  assert.strictEqual(app.call('undoTransaction', tx, '', {}).value.ok, false);
  assert.strictEqual(app.gone('RVWTMP02').school, 'NPS');
  // undeleted, it is in inventory at NPS: Undo of the retire must not move it to the school that no longer exists
  app.tick();
  assert.ok(app.call('undeleteDevice', 'RVWTMP02', {}).value.ok);
  assert.strictEqual(app.dev('RVWTMP02').school, 'NPS');
  const pre = app.call('undoPreview', tx).value;
  assert.deepStrictEqual(pre.devices.filter((d) => d.back.length), [], JSON.stringify(pre.devices));
  const u = app.call('undoTransaction', tx, '', {}).value;
  assert.strictEqual(u.ok, false, JSON.stringify(u));
  assert.strictEqual(app.dev('RVWTMP02').school, 'NPS');
});

test('Undo of a delete is refused when the device would come back at a school that is not one (its row names a school that is gone)', () => {
  const app = fresh(ADMIN);
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.number);
  const del = app.call('deleteDevice', spare.serial, 'other: test', {}).value;
  assert.ok(del.ok, del.message);
  // a row left behind by a school retired before rule 68 moved deleted devices, or typed over by hand: the save never writes one
  app.byHand('Deleted_Devices', spare.serial, { school: 'ZZZ' });
  app.tick();
  const pre = app.call('undoPreview', del.txId).value;
  assert.strictEqual(pre.devices[0].inventory, null, 'not restored');
  const s = skip(pre, spare.serial, 'inventory');
  assert.deepStrictEqual([s.why, s.want], ['school', 'ZZZ']);
  const u = app.call('undoTransaction', del.txId).value;
  assert.strictEqual(u.ok, false);
  assert.strictEqual(app.dev(spare.serial), undefined, 'still deleted');
});

test('Undo of a delete at a school that exists restores it as before (rule 9)', () => {
  const app = fresh(ADMIN);
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.number);
  const del = app.call('deleteDevice', spare.serial, 'other: test', {}).value;
  app.tick();
  const pre = app.call('undoPreview', del.txId).value;
  assert.strictEqual(pre.devices[0].inventory, 'restore');
  assert.ok(app.call('undoTransaction', del.txId).value.ok);
  assert.strictEqual(app.dev(spare.serial).school, 'NPS');
});
