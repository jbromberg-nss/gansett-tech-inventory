// Remove for good (T80, ADR-0005 rules 10 and 80): an admin takes a device deleted under a mistyped serial out of Deleted devices
// for good. The whole master record is copied first, one Log line says who removed which serial, and the serial can be added again.
// Admins only; a device in inventory, or one with a Google Admin write waiting, is refused.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

// A device with no Google Admin or PDQ record (so the delete needs no outside call), deleted as "other".
function deleted() {
  const app = makeApp({ as: ADMIN });
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'spare');
  assert.ok(d, 'a spare at NPS');
  assert.ok(app.call('deleteDevice', d.serial, 'other: typed the serial wrong', { warrantyOk: true }).value.ok);
  assert.ok(app.rows('Deleted_Devices').some((a) => a.serial === d.serial));
  return { app, serial: d.serial, record: d };
}
const copies = (app) => { const out = []; const it = app.gas.state.drive.root.getFoldersByName('Docs').next().getFoldersByName('tech-inventory-archives'); if (!it.hasNext()) return out; const f = it.next(); const files = f.getFiles(); while (files.hasNext()) out.push(files.next().getName()); return out; };

test('an admin removes a deleted device for good: a copy of the whole record first, the row leaves Deleted devices, one Log line says who and which serial', () => {
  const { app, serial } = deleted();
  const before = app.rows('Deleted_Devices').length;
  const r = app.call('removeForGood', serial.toLowerCase()).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.serial, serial);
  assert.strictEqual(r.copies.length, 1);
  assert.match(r.copies[0].name, new RegExp('^Inventory \\d{4}-\\d\\d-\\d\\d \\d{4} before Remove ' + serial + ' for good$'));
  assert.ok(copies(app).includes(r.copies[0].name), 'the copy is in the archives folder');
  assert.strictEqual(app.rows('Deleted_Devices').length, before - 1);
  assert.ok(!app.rows('Deleted_Devices').some((a) => a.serial === serial));
  const lines = app.rows('Log').filter((l) => l.action === 'Remove for good');
  assert.strictEqual(lines.length, 1, 'one Log line');
  assert.deepStrictEqual(plain([lines[0].tech, lines[0].serial, lines[0].field, lines[0].system, lines[0].txId]), [ADMIN, serial, 'removed for good', 'Setting', r.txId]);
  assert.ok(app.rows('Log').some((l) => l.serial === serial && l.action === 'Delete'), 'the earlier history stays in the Log');
});

test('the copy is made before the row goes: the copy still holds the deleted device', () => {
  const { app, serial } = deleted();
  const order = [];
  const copy = app.ctx.Archive.batchCopy;
  app.ctx.Archive.batchCopy = (...a) => { order.push('copy: row still there = ' + app.rows('Deleted_Devices').some((x) => x.serial === serial)); return copy.apply(app.ctx.Archive, a); };
  app.call('removeForGood', serial);
  assert.deepStrictEqual(order, ['copy: row still there = true']);
  const name = copies(app).find((n) => / before Remove /.test(n));
  const file = Object.values(app.gas.state.drive.files).find((f) => f.name === name);
  const book = app.ctx.SpreadsheetApp.openById(file.id);
  assert.ok(book.tab('Deleted_Devices').some((r) => r.includes(serial)), 'the copy holds the row');
});

test('no copy, no removal: when the copy fails the device stays and the message says why', () => {
  const { app, serial } = deleted();
  app.ctx.Archive.batchCopy = () => ({ kind: 'before', error: 'Drive is full' });
  const e = app.call('removeForGood', serial).error;
  assert.match(e, /No copy was made, so .* was not removed: Drive is full/);
  assert.ok(app.rows('Deleted_Devices').some((a) => a.serial === serial));
  assert.ok(!app.rows('Log').some((l) => l.action === 'Remove for good'));
});

test('the serial can be added again after it was removed for good, and not before', () => {
  const { app, serial, record } = deleted();
  assert.match(String(app.call('addDevice', { serial, school: 'NPS', role: 'spare' }).value.message), /was deleted before: undelete it instead/);
  assert.ok(app.call('removeForGood', serial).value.ok);
  const add = app.call('addDevice', { serial, school: 'NPS', role: 'spare', model: record.model }).value;
  assert.ok(add.ok, JSON.stringify(add));
  assert.ok(app.rows('Devices').some((d) => d.serial === serial), 'back in inventory as a new device');
  assert.ok(!app.rows('Deleted_Devices').some((a) => a.serial === serial));
});

test('refused for a technician who is not an admin, with a plain message, and nothing changes', () => {
  const { app, serial } = deleted();
  const before = app.rows('Log').length;
  assert.match(app.as(TECH).call('removeForGood', serial).error, /Only admins can do that/);
  assert.ok(app.rows('Deleted_Devices').some((a) => a.serial === serial));
  assert.strictEqual(app.rows('Log').length, before);
  assert.match(app.ctx.RemoveForGood.run ? (() => { try { app.ctx.RemoveForGood.run({ email: TECH, admin: false }, serial); } catch (e) { return e.message; } })() : '', /Only admins can remove a deleted device for good/, 'and the module refuses too, whoever calls it');
});

test('a device in inventory, an unknown serial, a nonsense serial and a serial with a Google Admin write waiting are refused', () => {
  const { app, serial } = deleted();
  const live = app.rows('Devices').find((d) => d.school === 'NPS');
  assert.match(app.call('removeForGood', live.serial).error, /is in inventory, not deleted\. Delete it first/);
  assert.match(app.call('removeForGood', 'FXNOSUCH1').error, /No deleted device with that serial\./);
  assert.match(app.call('removeForGood', 'x').error, /A serial is 4 to 30 letters/);
  app.ctx.Store.commit({ appends: [{ tab: 'Waiting', record: { serial, since: '2026-12-09T15:00:00.000Z', txId: 'tx-x', tech: ADMIN } }] });
  assert.match(app.call('removeForGood', serial).error, /Google Admin write for .* still waits/);
  assert.ok(app.rows('Deleted_Devices').some((a) => a.serial === serial));
  assert.strictEqual(app.rows('Log').filter((l) => l.action === 'Remove for good').length, 0);
});

test('an Undo of the old Delete is refused in plain words once the device was removed for good, and the Log still exports', () => {
  const { app, serial } = deleted();
  const del = app.rows('Log').find((l) => l.serial === serial && l.action === 'Delete');
  assert.ok(app.call('removeForGood', serial).value.ok);
  const p = app.call('undoPreview', del.txId).value;
  assert.ok(p.refused.length >= 1);
  assert.match(p.refused[0].text, /is not in the master record any more \(an Undo of its Add took it out, or an admin removed it for good\)/);
  assert.match(app.call('undoTransaction', del.txId).value.message, /removed it for good/);
  assert.ok(app.call('exportLog', 'full').value.csv.length > 100, 'the Log export copes with the new line');
  assert.ok(!app.call('logList').value.rows.some((r) => r.action === 'Remove for good' && r.undo), 'nothing to undo on the Log line');
});
