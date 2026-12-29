// "Only what changed" (owner's decision D9, 2026-12-28; ADR-0004): when someone changes a device, the tool writes to Google Admin only the
// Google fields that change feeds. A value typed by hand in another field stays until someone settles its Audit finding. Add, Undelete and
// Delete cover the whole device by nature. The one mapping from record fields to Google fields is Plan.googleFieldsFor.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';

function fresh() {
  const app = runCopies(makeApp({ as: TECH }));
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  // The Google fields a transaction wrote, from the Log (system GAdmin, result done).
  app.wrote = (txId, serial) => app.rows('Log').filter((l) => l.txId === txId && l.serial === serial && l.system === 'GAdmin' && l.result === 'done').map((l) => l.field).sort();
  return app;
}
const active = (app, d) => { const x = app.g.getDevice(d.serial); return !!x && x.status === 'ACTIVE'; };
const assigned = (app) => app.rows('Devices').find((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && active(app, d));
const spare = (app) => app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS' && active(app, d));
const loaner = (app) => app.rows('Devices').find((d) => d.role === 'library loaner' && d.school === 'NPS' && d.number && !d.person && active(app, d));
const freeStudent = (app) => {
  const held = new Set(app.rows('Devices').filter((d) => d.person).map((d) => d.person));
  return app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && p.suspended !== 'yes' && !held.has(p.email));
};
// Someone types in Google Admin by hand on a device: the Asset ID, the annotated user and location, and the notes.
function typeByHand(app, serial) {
  app.g.patchDevice(serial, { annotatedAssetId: 'HAND-TYPED', annotatedUser: 'typed by hand', annotatedLocation: 'typed place', notes: 'typed note' });
  return app.g.getDevice(serial);
}
const same = (app, serial, before, fields) => fields.forEach((f) => assert.strictEqual(app.g.getDevice(serial)[f], before[f], f + ' was rewritten to "' + app.g.getDevice(serial)[f] + '"'));

test('a notes edit writes the notes and leaves a hand-typed Asset ID, annotated user, annotated location and OU alone', () => {
  const app = fresh();
  const d = assigned(app);
  const typed = typeByHand(app, d.serial);
  const ids = {}; ids[d.serial] = app.g.getDevice(d.serial).deviceId;
  assert.strictEqual(app.g.moveDevices([d.serial], '/NPS/Students/Spares', ids)[0].result, 'done'); // moved by hand
  const before = app.g.getDevice(d.serial);
  const r = app.call('editDevice', d.serial, { notes: 'charger missing' }, {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  same(app, d.serial, before, ['annotatedAssetId', 'annotatedUser', 'annotatedLocation', 'orgUnitPath']);
  assert.strictEqual(app.g.getDevice(d.serial).annotatedAssetId, typed.annotatedAssetId);
  assert.strictEqual(app.g.getDevice(d.serial).notes.split('\n')[0], 'charger missing', 'the notes edit is written');
  assert.deepStrictEqual(app.wrote(r.txId, d.serial), ['notes']);
});

test('a room edit writes only its history line: no annotated user, location, Asset ID or OU, and the device notes in Google Admin stay', () => {
  const app = fresh();
  const d = spare(app); // an assigned device has no room (owner decision 2026-12-28)
  const before = typeByHand(app, d.serial);
  const r = app.call('editDevice', d.serial, { room: '12' }, {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(app.wrote(r.txId, d.serial), ['notes']);
  same(app, d.serial, before, ['annotatedAssetId', 'annotatedUser', 'annotatedLocation', 'orgUnitPath']);
  const notes = app.g.getDevice(d.serial).notes;
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(notes), 'typed note', 'a note typed by hand stays: only the history gets its line');
  assert.match(notes, /--- history ---\n\d\d\/\d\d Room 12, Stella/);
});

test('an assign writes the person\'s annotated user, location, OU and the history, and leaves a hand-typed Asset ID alone', () => {
  const app = fresh();
  const s = spare(app), kid = freeStudent(app);
  app.g.patchDevice(s.serial, { annotatedAssetId: 'HAND-TYPED' });
  const r = app.call('assignDevice', s.serial, kid.email, { schoolMove: 'keep' }).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(app.wrote(r.txId, s.serial), ['annotatedLocation', 'annotatedUser', 'notes', 'orgUnitPath']);
  assert.strictEqual(app.g.getDevice(s.serial).annotatedAssetId, 'HAND-TYPED');
});

test('a number change writes the Asset ID and its history line, nothing else', () => {
  const app = fresh();
  const l = loaner(app);
  const before = typeByHand(app, l.serial);
  const r = app.call('setNumber', l.serial, '88', {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(app.wrote(r.txId, l.serial), ['annotatedAssetId', 'notes']);
  assert.strictEqual(app.g.getDevice(l.serial).annotatedAssetId, app.dev(l.serial).number);
  same(app, l.serial, before, ['annotatedUser', 'annotatedLocation', 'orgUnitPath']);
});

test('a school move writes the annotated location and OU, not the annotated user or the Asset ID', () => {
  const app = fresh();
  const s = spare(app);
  const before = typeByHand(app, s.serial);
  const r = app.call('editDevice', s.serial, { school: 'NHS' }, {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  const wrote = app.wrote(r.txId, s.serial);
  assert.ok(wrote.includes('annotatedLocation'), wrote.join());
  assert.ok(!wrote.includes('annotatedUser') && !wrote.includes('annotatedAssetId'), wrote.join());
  same(app, s.serial, before, ['annotatedUser', 'annotatedAssetId']);
});

test('a role change writes the annotated location and the annotated user (a spare\'s text goes with its role), not the Asset ID or the device notes text', () => {
  const app = fresh();
  const s = spare(app);
  app.g.patchDevice(s.serial, { annotatedAssetId: 'HAND-TYPED', notes: 'typed note' });
  const r = app.call('setRole', s.serial, 'lab station', '', {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  const wrote = app.wrote(r.txId, s.serial);
  assert.ok(wrote.includes('annotatedLocation') && wrote.includes('annotatedUser'), wrote.join());
});

test('a device notes text typed by hand survives a change to something else, and Audit finds it; "Put it back" then writes the notes alone', () => {
  const app = fresh();
  const d = spare(app); // an assigned device has no room (owner decision 2026-12-28), so a room edit is the change to something else
  assert.ok(app.call('resyncDevice', d.serial, {}).value.ok); // the tool has written this device's annotated fields before
  app.tick();
  assert.ok(app.call('editDevice', d.serial, { notes: 'from the record' }, {}).value.ok);
  app.tick();
  app.g.patchDevice(d.serial, { notes: 'typed in Google by hand' });
  runCopies(app, ['gadminDevices']);
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED' });
  app.tick();
  const r = app.call('editDevice', d.serial, { room: '14' }, {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(app.g.getDevice(d.serial).notes), 'typed in Google by hand');
  runCopies(app, ['gadminDevices']);
  const f = app.call('auditList', '').value.findings.find((x) => x.check === 'outside' && x.serial === d.serial);
  assert.ok(f, 'Audit has a finding for the hand-typed notes and Asset ID');
  assert.match(f.text, /notes is "typed in Google by hand"/);
  assert.match(f.text, /Asset ID is "HAND-TYPED"/);
  const put = f.fixes.find((x) => x.label === 'Put it back from the record');
  assert.deepStrictEqual(put.args[1].fields.sort(), ['annotatedAssetId', 'notes']);
  app.g.patchDevice(d.serial, { annotatedUser: 'typed user text' });
  const done = app.call('resyncDevice', put.args[0], Object.assign({}, put.args[1])).value;
  assert.ok(done.ok, JSON.stringify(done));
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(app.g.getDevice(d.serial).notes), 'from the record');
  assert.notStrictEqual(app.g.getDevice(d.serial).annotatedAssetId, 'HAND-TYPED');
  assert.strictEqual(app.g.getDevice(d.serial).annotatedUser, 'typed user text', 'the fix wrote the fields of its finding and no others');
});

test('Add writes the whole device: OU, annotated user, location, Asset ID and notes, over whatever Google Admin held', () => {
  const app = fresh();
  // FXJ4NP1 is in Google Admin and not in the record: its Asset ID, user and location were typed before the tool knew it
  app.g.patchDevice('FXJ4NP1', { annotatedAssetId: 'OLD-TAG', annotatedUser: 'typed by hand', annotatedLocation: 'typed place', notes: 'typed note' });
  const r = app.call('addDevice', { serial: 'FXJ4NP1', school: 'NPS', role: 'spare', model: 'Chromebook', notes: 'new in the record' }).value;
  assert.ok(r.ok, JSON.stringify(r));
  const g = app.g.getDevice('FXJ4NP1');
  assert.strictEqual(g.annotatedUser || '', '');
  assert.strictEqual(g.annotatedLocation, 'NPS (Spare)');
  assert.strictEqual(g.annotatedAssetId || '', '');
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(g.notes), 'new in the record');
  const wrote = app.wrote(r.txId, 'FXJ4NP1');
  ['annotatedAssetId', 'annotatedLocation', 'annotatedUser', 'notes'].forEach((f) => assert.ok(wrote.includes(f), f + ' not written: ' + wrote.join()));
});

test('Undelete writes the whole device back over what Google Admin still holds: user, location, Asset ID, notes and OU', () => {
  const app = fresh();
  app.schools(); // the F1 schools, with their role OUs: a spare belongs in its school's Spare OU
  const d = assigned(app);
  app.as(ADMIN).call('setGAdminWrites', false, 'test: hold the delete');
  assert.ok(app.call('deleteDevice', d.serial, 'e-waste: test').value.ok);
  app.call('rejectWaiting', [d.serial]); // Google Admin never saw the delete: still active, names the old person
  app.call('setGAdminWrites', true);
  app.as(TECH).tick();
  assert.ok(app.g.getDevice(d.serial).annotatedUser, 'Google Admin still holds the old user');
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED', notes: 'typed note' });
  const r = app.call('undeleteDevice', d.serial, {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  const g = app.g.getDevice(d.serial);
  assert.strictEqual(g.annotatedUser || '', '');
  assert.strictEqual(g.annotatedAssetId || '', '');
  assert.strictEqual(g.annotatedLocation, 'NPS (Spare)');
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(g.notes), '', 'the device notes come from the record too');
  const wrote = app.wrote(r.txId, d.serial);
  ['annotatedAssetId', 'annotatedLocation', 'annotatedUser', 'notes', 'orgUnitPath'].forEach((f) => assert.ok(wrote.includes(f), f + ' not written: ' + wrote.join()));
});

test('Delete blanks the annotated user, location and Asset ID and deprovisions, as it always did', () => {
  const app = fresh();
  const d = assigned(app);
  typeByHand(app, d.serial);
  const r = app.call('deleteDevice', d.serial, 'e-waste: test').value;
  assert.ok(r.ok, JSON.stringify(r));
  const g = app.g.getDevice(d.serial);
  assert.deepStrictEqual([g.annotatedUser || '', g.annotatedLocation || '', g.annotatedAssetId || '', g.status], ['', '', '', 'DEPROVISIONED']);
});
