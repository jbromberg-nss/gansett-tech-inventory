// "Only what changed" (D9, 2026-12-28): an Undo writes to Google Admin the Google fields of what it puts back, and no others. A hand-typed
// value in another field stays, as it does for any other change.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';

function fresh() {
  const app = runCopies(makeApp({ as: TECH }));
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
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

test('the Undo of a notes edit writes the notes back and leaves a hand-typed Asset ID, annotated user and location alone', () => {
  const app = fresh();
  const d = assigned(app);
  const edit = app.call('editDevice', d.serial, { notes: 'charger missing' }, {}).value;
  assert.ok(edit.ok, JSON.stringify(edit));
  app.tick();
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED', annotatedUser: 'typed by hand', annotatedLocation: 'typed place' });
  const undo = app.call('undoTransaction', edit.txId).value;
  assert.ok(undo.ok, JSON.stringify(undo));
  assert.strictEqual(app.dev(d.serial).notes, '', 'the record has its old notes');
  const g = app.g.getDevice(d.serial);
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(g.notes), '', 'the notes went back in Google Admin');
  assert.strictEqual(g.annotatedAssetId, 'HAND-TYPED');
  assert.strictEqual(g.annotatedUser, 'typed by hand');
  assert.strictEqual(g.annotatedLocation, 'typed place');
  assert.deepStrictEqual(app.wrote(undo.txId, d.serial), ['notes']);
});

test('the Undo of an assign puts the person\'s fields back in Google Admin and leaves a hand-typed Asset ID alone', () => {
  const app = fresh();
  const s = spare(app), kid = freeStudent(app);
  const assign = app.call('assignDevice', s.serial, kid.email, { schoolMove: 'keep' }).value;
  assert.ok(assign.ok, JSON.stringify(assign));
  app.tick();
  app.g.patchDevice(s.serial, { annotatedAssetId: 'HAND-TYPED' });
  const undo = app.call('undoTransaction', assign.txId).value;
  assert.ok(undo.ok, JSON.stringify(undo));
  assert.strictEqual(app.dev(s.serial).person, '');
  const wrote = app.wrote(undo.txId, s.serial);
  ['annotatedUser', 'annotatedLocation', 'notes'].forEach((f) => assert.ok(wrote.includes(f), f + ' not written: ' + wrote.join()));
  assert.ok(!wrote.includes('annotatedAssetId'), wrote.join());
  assert.strictEqual(app.g.getDevice(s.serial).annotatedAssetId, 'HAND-TYPED');
  assert.ok(!app.g.getDevice(s.serial).annotatedUser, 'the person is gone from the annotated user');
});

test('the Undo of a number change writes the Asset ID back, and nothing about the person', () => {
  const app = fresh();
  const l = loaner(app);
  const was = l.number;
  const set = app.call('setNumber', l.serial, '88', {}).value;
  assert.ok(set.ok, JSON.stringify(set));
  app.tick();
  app.g.patchDevice(l.serial, { annotatedUser: 'typed by hand', annotatedLocation: 'typed place' });
  const undo = app.call('undoTransaction', set.txId).value;
  assert.ok(undo.ok, JSON.stringify(undo));
  assert.strictEqual(app.dev(l.serial).number, was);
  assert.strictEqual(app.g.getDevice(l.serial).annotatedAssetId, was);
  assert.deepStrictEqual(app.wrote(undo.txId, l.serial), ['annotatedAssetId', 'notes']);
  assert.strictEqual(app.g.getDevice(l.serial).annotatedUser, 'typed by hand');
});

test('the Undo of a room edit writes only the history line', () => {
  const app = fresh();
  const d = spare(app); // an assigned device has no room (owner decision 2026-12-28)
  const edit = app.call('editDevice', d.serial, { room: '12' }, {}).value;
  assert.ok(edit.ok, JSON.stringify(edit));
  app.tick();
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED' });
  const undo = app.call('undoTransaction', edit.txId).value;
  assert.ok(undo.ok, JSON.stringify(undo));
  assert.deepStrictEqual(app.wrote(undo.txId, d.serial), ['notes']);
  assert.strictEqual(app.g.getDevice(d.serial).annotatedAssetId, 'HAND-TYPED');
});
