// "Only what changed" (D9, 2026-12-28): Plan.googleFieldsFor is the one place that says which Google Admin fields a change writes, from the
// record fields it changed. Pure: no sheet, no Google.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const Plan = makeApp({ seed: false }).ctx.Plan;
const plain = (x) => JSON.parse(JSON.stringify(x));
const changed = (...names) => names.map((f) => ({ field: f, old: 'a', 'new': 'b' }));
const device = { serial: 'FX1' };
const fieldsFor = (change) => plain(Plan.googleFieldsFor(Object.assign({ before: device, after: device }, change)));

test('every record field a change can touch has a place in the mapping, and room, model, warranty, MAC, name feed no Google field', () => {
  Plan.RECORD_FIELDS.forEach((f) => {
    const feeds = Plan.GOOGLE_FEEDS[f];
    if (['room', 'model', 'warrantyEnd', 'mac', 'name', 'deliberateSpare'].includes(f)) assert.strictEqual(feeds, undefined, f + ' feeds no Google field of its own');
    else assert.ok(Array.isArray(feeds) && feeds.length, f + ' feeds some Google field');
  });
});

test('a change writes the Google fields its record fields feed, and always the notes (the history line)', () => {
  assert.deepStrictEqual(fieldsFor({ fields: changed('number') }).fields, ['annotatedAssetId', 'notes']);
  assert.deepStrictEqual(fieldsFor({ fields: changed('room') }).fields, ['notes']);
  assert.deepStrictEqual(fieldsFor({ fields: changed('person') }).fields, ['orgUnitPath', 'annotatedUser', 'annotatedLocation', 'notes']);
  assert.deepStrictEqual(fieldsFor({ fields: changed('school') }).fields, ['orgUnitPath', 'annotatedLocation', 'notes']);
  assert.deepStrictEqual(fieldsFor({ fields: changed('model', 'warrantyEnd', 'mac', 'name') }).fields, ['notes']);
});

test('a Google field built from several record fields is written when any one of them changed', () => {
  ['person', 'role'].forEach((f) => assert.ok(fieldsFor({ fields: changed(f) }).fields.includes('annotatedUser'), f + ' feeds the annotated user'));
  ['person', 'role', 'school'].forEach((f) => {
    assert.ok(fieldsFor({ fields: changed(f) }).fields.includes('annotatedLocation'), f + ' feeds the annotated location');
    assert.ok(fieldsFor({ fields: changed(f) }).fields.includes('orgUnitPath'), f + ' feeds the OU');
  });
  assert.deepStrictEqual(fieldsFor({ fields: changed('person', 'number') }).fields, ['orgUnitPath', 'annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes']);
});

test('the device notes text goes from the record only when the record\'s notes changed', () => {
  assert.strictEqual(fieldsFor({ fields: changed('notes') }).text, true);
  assert.strictEqual(fieldsFor({ fields: changed('person') }).text, false);
  assert.strictEqual(fieldsFor({ fields: changed('room') }).text, false);
});

test('Add and Undelete (no record before) cover the whole device', () => {
  const w = plain(Plan.googleFieldsFor({ before: null, after: device, fields: changed('inventory') }));
  assert.deepStrictEqual(w, { fields: ['orgUnitPath', 'annotatedUser', 'annotatedLocation', 'annotatedAssetId', 'notes'], text: true, whole: true });
});

test('a resync is the whole device unless an Audit fix names the fields of its finding', () => {
  assert.strictEqual(fieldsFor({ resync: true, fields: [] }).whole, true);
  assert.strictEqual(fieldsFor({ resync: true, fields: [], only: [] }).whole, true);
  assert.deepStrictEqual(fieldsFor({ resync: true, fields: [], only: ['orgUnitPath'] }), { fields: ['orgUnitPath'], text: false, whole: false });
  assert.deepStrictEqual(fieldsFor({ resync: true, fields: [], only: ['annotatedAssetId', 'notes', 'nonsense'] }), { fields: ['annotatedAssetId', 'notes'], text: true, whole: false });
  assert.strictEqual(fieldsFor({ resync: true, fields: [], only: ['nonsense'] }).whole, true, 'no field the tool writes: the whole device, as a plain resync');
});

test('a leaving-class spare always writes its annotated user, and an Undo that moves the OU back writes the OU', () => {
  assert.ok(fieldsFor({ fields: changed('role'), spareFrom: 2027 }).fields.includes('annotatedUser'));
  assert.ok(fieldsFor({ fields: changed('number'), restoreOu: { from: '/A', to: '/B' } }).fields.includes('orgUnitPath'));
});

test('an Advance grades row is for the annotated user and location, in the grade alone', () => {
  assert.deepStrictEqual(plain(Plan.GOOGLE_FEEDS.grade), ['annotatedUser', 'annotatedLocation']);
});
