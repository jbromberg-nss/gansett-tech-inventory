// T49 (ADR-0005 rules 7-11): a deleted device has no user, no room and no loaner/station number;
// Google Admin's annotated user, location and Asset ID are blanked before it is deprovisioned;
// Undelete and Undo of a delete bring it back at its old school as a bare Spare; no path
// assigns a deleted device; the page says "Last assigned to ..." from history.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin
const WHEN = '2026-12-09T15:00:00.000Z';

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  let clock = Date.parse(WHEN);
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').filter((d) => d.serial === s);
  app.tx = (id) => app.rows('Log').filter((l) => l.txId === id);
  return app;
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const name = (app, email) => { const p = app.rows('People').find((x) => x.email === email); return p.firstName + ' ' + p.lastName; };

// An assigned Chromebook at NPS with a room (put in by hand: the save blanks the room of an assigned device), a library loaner with a number (both known to Google Admin),
// and a spare to assign things to.
function setup(app) {
  runCopies(app);
  const cb = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && app.g.getDevice(d.serial));
  // An assigned device has no room now (owner decision 2026-12-28), so the room is written into the record the way an older version left it:
  // a delete still clears whatever room a device holds.
  const sh = app.gas.book.getSheetByName('Devices'), head = sh.rows[0];
  sh.rows.find((r, i) => i > 0 && r[head.indexOf('Serial')] === cb.serial)[head.indexOf('Room')] = 'Room 12';
  const loaner = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'library loaner' && d.number && app.g.getDevice(d.serial));
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && app.g.getDevice(d.serial));
  const other = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
  return { cb: app.dev(cb.serial), loaner: app.dev(loaner.serial), spare: app.dev(spare.serial), other };
}

// --- rule 7: deleted means unassigned and nowhere -----------------------------------------

test('Delete: the Deleted_Devices row has no user, room or number; the Log keeps the old values; Last_Known says what it had', () => {
  const app = fresh();
  const { cb, loaner } = setup(app);
  const r = app.call('deleteDevice', cb.serial, 'lost: left on the bus').value;
  assert.strictEqual(r.ok, true);
  const row = app.gone(cb.serial)[0];
  assert.deepStrictEqual([row.person, row.room, row.number], ['', '', '']);
  assert.strictEqual(row.school, cb.school, 'the school stays');
  assert.strictEqual(row.role, cb.role, 'the role it had stays');
  const log = app.tx(r.txId).filter((l) => l.system === 'Record');
  const field = (f) => log.find((l) => l.field === f);
  assert.deepStrictEqual([field('person').old, field('person')['new']], [cb.person, '']);
  assert.deepStrictEqual([field('room').old, field('room')['new']], ['Room 12', '']);
  assert.strictEqual(field('inventory')['new'], 'deleted: lost: left on the bus');
  assert.ok(row.lastKnown.startsWith('Last had: user ' + cb.person + '; room Room 12'), row.lastKnown);
  assert.ok(row.lastKnown.indexOf('Google Admin: ') > 0, 'what Google Admin said follows');
  // a numbered device keeps its number in history, not on the row
  const r2 = app.call('deleteDevice', loaner.serial, 'broken: cracked', { warrantyOk: true }).value;
  assert.strictEqual(r2.ok, true);
  const row2 = app.gone(loaner.serial)[0];
  assert.strictEqual(row2.number, '');
  assert.ok(row2.lastKnown.startsWith('Last had: number ' + loaner.number), row2.lastKnown);
  assert.ok(app.tx(r2.txId).some((l) => l.field === 'number' && l.old === loaner.number && l['new'] === ''));
});

test('Delete: a device with nothing to keep gets no "Last had" line; the other deletion paths bare it too', () => {
  const app = fresh(ADMIN);
  const { spare, cb } = setup(app);
  app.call('deleteDevice', spare.serial, 'other: spare parts');
  assert.ok(!/Last had/.test(app.gone(spare.serial)[0].lastKnown));
  // Bulk delete
  const b = app.call('runBulk', 'delete', 'broken: lab clear-out', cb.serial).value;
  assert.strictEqual(b.ok, true, b.message);
  const row = app.gone(cb.serial)[0];
  assert.deepStrictEqual([row.person, row.room], ['', '']);
  assert.ok(row.lastKnown.startsWith('Last had: user ' + cb.person), 'bulk delete saves what it had too: ' + row.lastKnown);
  assert.ok(app.tx(b.txId).some((l) => l.field === 'person' && l.old === cb.person && l['new'] === ''));
});

test('Delete frees the loaner/station number for a replacement at once', () => {
  const app = fresh();
  const { loaner, spare } = setup(app);
  const taken = app.call('setRole', spare.serial, 'library loaner', loaner.number).value;
  assert.ok(taken.taken, 'the number is held while the loaner is in inventory');
  app.call('deleteDevice', loaner.serial, 'e-waste', { warrantyOk: true });
  assert.strictEqual(app.ctx.Plan.nextFreeNumber('library loaner', 'NPS', app.rows('Devices')), loaner.number);
  const now = app.call('setRole', spare.serial, 'library loaner', loaner.number).value;
  assert.strictEqual(now.ok, true, JSON.stringify(now));
  assert.strictEqual(app.dev(spare.serial).number, loaner.number);
});

// --- rule 11: blank, then deprovision -------------------------------------------------------

test('Delete blanks the GAdmin annotated user, location and Asset ID, then deprovisions; the Log shows that order', () => {
  const app = fresh();
  const { loaner } = setup(app);
  const before = app.g.getDevice(loaner.serial);
  assert.ok(before.annotatedAssetId, 'the loaner has an Asset ID in Google Admin');
  const r = app.call('deleteDevice', loaner.serial, 'e-waste', { warrantyOk: true }).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.devices[0].gadmin, 'done');
  const g = app.g.getDevice(loaner.serial);
  assert.deepStrictEqual([g.annotatedUser, g.annotatedLocation, g.annotatedAssetId], [undefined, undefined, undefined]);
  assert.strictEqual(g.status, 'DEPROVISIONED');
  const rows = app.tx(r.txId).filter((l) => l.system === 'GAdmin' && l.result !== 'waiting'); // what was written, not the rows that said it waited
  const fields = rows.map((l) => l.field);
  ['annotatedUser', 'annotatedLocation', 'annotatedAssetId'].forEach((f) => {
    if (before[f]) {
      assert.ok(fields.indexOf(f) >= 0, f + ' was blanked: ' + fields.join());
      assert.ok(fields.indexOf(f) < fields.indexOf('deprovision'), f + ' blanked before it was deprovisioned: ' + fields.join());
    }
  });
  assert.ok(fields.indexOf('annotatedAssetId') >= 0, fields.join());
  const assetRow = rows.find((l) => l.field === 'annotatedAssetId');
  assert.deepStrictEqual([assetRow.old, assetRow['new'], assetRow.result], [before.annotatedAssetId, '', 'done']);
  assert.strictEqual(rows.find((l) => l.field === 'deprovision').result, 'done');
  // the nightly copy shows it at once
  assert.strictEqual(app.rows('GAdmin_Copy').find((c) => c.serial === loaner.serial).assetId, '');
});

test('Delete of an assigned Chromebook blanks the annotated user too', () => {
  const app = fresh();
  const { cb } = setup(app);
  assert.ok(app.g.getDevice(cb.serial).annotatedUser, 'it had an annotated user');
  app.call('deleteDevice', cb.serial, 'lost');
  const g = app.g.getDevice(cb.serial);
  assert.strictEqual(g.annotatedUser, undefined);
  assert.strictEqual(g.annotatedLocation, undefined);
  assert.strictEqual(g.status, 'DEPROVISIONED');
});

test('Delete with Google Admin writes off waits; the catch-up blanks, then deprovisions', () => {
  const app = fresh(ADMIN);
  const { loaner } = setup(app);
  app.call('setGAdminWrites', false, 'Google outage');
  const r = app.call('deleteDevice', loaner.serial, 'e-waste', { warrantyOk: true }).value;
  assert.strictEqual(r.devices[0].gadmin, 'waiting');
  assert.ok(app.g.getDevice(loaner.serial).annotatedAssetId, 'untouched while writes are off');
  assert.notStrictEqual(app.g.getDevice(loaner.serial).status, 'DEPROVISIONED');
  app.call('setGAdminWrites', true);
  const c = app.call('catchUpGAdmin').value;
  assert.strictEqual(c.ok, true, JSON.stringify(c));
  const g = app.g.getDevice(loaner.serial);
  assert.strictEqual(g.annotatedAssetId, undefined);
  assert.strictEqual(g.status, 'DEPROVISIONED');
});

// T67, rule 83: a refused blank no longer stops the deprovision; the names left are one Log note (delete-deprovisions-after-a-refused-blank.test.js).
test('Delete deprovisions even when blanking is refused, and says what is left in a note', () => {
  const app = fresh();
  const { loaner } = setup(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const r = app.call('deleteDevice', loaner.serial, 'e-waste', { warrantyOk: true }).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(app.g.getDevice(loaner.serial).status, 'DEPROVISIONED');
  assert.doesNotMatch(r.message, /check it in the Log/, 'a refused blank is no failed write once the deprovision took (rule 83)');
  assert.match(r.message, /deprovisioned anyway/);
  const rows = app.tx(r.txId).filter((l) => l.system === 'GAdmin' && l.result !== 'waiting'); // what was written, not the rows that said it waited
  assert.ok(rows.some((l) => l.field === 'annotatedAssetId' && l.result === 'refused'));
  assert.ok(rows.some((l) => l.field === 'deprovision' && l.result === 'done'), 'the deprovision was tried and took');
});

// --- rule 9: Undelete and Undo of a delete bring it back bare ---------------------------------

test('Undelete (a technician, not an admin) returns it at its old school as a spare with no user, room or number', () => {
  const app = fresh();
  const { cb, loaner } = setup(app);
  app.call('deleteDevice', cb.serial, 'lost');
  app.call('deleteDevice', loaner.serial, 'e-waste', { warrantyOk: true });
  app.tick(3600 * 1000);
  const r = app.call('undeleteDevice', cb.serial).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const d = app.dev(cb.serial);
  assert.deepStrictEqual([d.school, d.role, d.person, d.room, d.number], [cb.school, 'spare', '', '', '']);
  const r2 = app.call('undeleteDevice', loaner.serial).value;
  assert.strictEqual(r2.ok, true);
  const l = app.dev(loaner.serial);
  assert.deepStrictEqual([l.school, l.role, l.number], [loaner.school, 'spare', '']);
  // the Log entry says what it was and that it came back as a spare
  const inv = app.tx(r.txId).find((x) => x.field === 'inventory');
  assert.ok(inv.old.indexOf('last known: Last had: user ' + cb.person) >= 0, inv.old);
  assert.ok(app.tx(r.txId).some((x) => x.field === 'role' && x['new'] === 'spare'));
  assert.strictEqual(app.gone(cb.serial).length, 0);
});

test('Undelete of a row from before T49 (it still holds a user, room and number) brings it back bare too', () => {
  const app = fresh();
  const { cb } = setup(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const sh = app.gas.book.getSheetByName('Deleted_Devices');
  const head = app.ctx.Schema.tabs.Deleted_Devices;
  sh.rows[1][head.indexOf('Person')] = cb.person;
  sh.rows[1][head.indexOf('Room')] = 'Room 12';
  sh.rows[1][head.indexOf('Number')] = 'L9';
  const r = app.call('undeleteDevice', cb.serial).value;
  assert.strictEqual(r.ok, true);
  const d = app.dev(cb.serial);
  assert.deepStrictEqual([d.role, d.person, d.room, d.number], ['spare', '', '', '']);
});

test('Undo of a delete does the same: a bare spare, whatever the transaction logged', () => {
  const app = fresh();
  const { cb } = setup(app);
  const del = app.call('deleteDevice', cb.serial, 'lost').value;
  app.tick();
  const pre = app.call('undoPreview', del.txId).value;
  assert.strictEqual(pre.devices[0].inventory, 'restore');
  assert.deepStrictEqual(pre.devices[0].back, [], 'no user, room or number come back');
  const u = app.call('undoTransaction', del.txId).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  const d = app.dev(cb.serial);
  assert.deepStrictEqual([d.school, d.role, d.person, d.room, d.number], [cb.school, 'spare', '', '', '']);
  assert.strictEqual(app.gone(cb.serial).length, 0);
  assert.strictEqual(pre.knockOns.length, 0, 'nobody gets two devices from it');
});

test('Undo of a delete from before T49 (Log has only the inventory row) also comes back bare', () => {
  const app = fresh();
  const { cb } = setup(app);
  const del = app.call('deleteDevice', cb.serial, 'lost').value;
  // make the Log look like the old one: only the inventory row of that transaction
  const sh = app.gas.book.getSheetByName('Log');
  const head = app.ctx.Schema.tabs.Log;
  sh.rows = sh.rows.filter((r, i) => i === 0 || r[head.indexOf('Tx_Id')] !== del.txId || r[head.indexOf('Field')] === 'inventory' || r[head.indexOf('System')] === 'GAdmin');
  assert.strictEqual(app.call('undoTransaction', del.txId).value.ok, true);
  const d = app.dev(cb.serial);
  assert.deepStrictEqual([d.role, d.person, d.room], ['spare', '', '']);
});

test('Undo of the Delete after an Undelete does not hand the old user back to the device in inventory', () => {
  const app = fresh();
  const { cb } = setup(app);
  const del = app.call('deleteDevice', cb.serial, 'lost').value;
  app.tick();
  assert.strictEqual(app.call('undeleteDevice', cb.serial).value.ok, true);
  app.tick();
  const u = app.call('undoTransaction', del.txId);
  assert.match(refusal(u), /Nothing to undo/);
  assert.strictEqual(app.dev(cb.serial).person, '', 'still nobody');
});

test('Undo of the Undelete deletes it again, bare, keeping the original date and reason', () => {
  const app = fresh();
  const { cb } = setup(app);
  app.call('deleteDevice', cb.serial, 'broken: cracked', { warrantyOk: true });
  const first = app.gone(cb.serial)[0];
  app.tick(3600 * 1000);
  const un = app.call('undeleteDevice', cb.serial).value;
  app.tick(3600 * 1000);
  assert.strictEqual(app.call('undoTransaction', un.txId).value.ok, true);
  const again = app.gone(cb.serial)[0];
  assert.deepStrictEqual([again.deleted, again.reason, again.lastKnown, again.person, again.room, again.number],
    [first.deleted, first.reason, first.lastKnown, '', '', '']);
});

// --- rule 8: nothing assigns a deleted device ---------------------------------------------------

function gone(app) {
  const s = setup(app);
  const dead = s.spare;
  assert.strictEqual(app.call('deleteDevice', dead.serial, 'lost').value.ok, true);
  return Object.assign(s, { dead });
}
const refusal = (r) => (r.error || (r.value && (r.value.message || '')) || '');

test('every single-device path refuses a deleted device and says it is deleted', () => {
  const app = fresh();
  const { dead, other, cb } = gone(app);
  const seen = {};
  const tries = {
    assign: () => app.call('assignDevice', dead.serial, other.email),
    unassign: () => app.call('unassignDevice', dead.serial),
    swap: () => app.call('swapDevices', dead.serial, cb.serial),
    swapOut: () => app.call('swapOut', cb.person, cb.serial, dead.serial),
    triangle: () => app.call('triangleSwap', [{ serial: dead.serial, person: cb.person }, { serial: cb.serial, person: cb.person }, { serial: cb.serial, person: cb.person }]),
    number: () => app.call('setNumber', dead.serial, 'L77'),
    role: () => app.call('setRole', dead.serial, 'library loaner'),
    edit: () => app.call('editDevice', dead.serial, { room: 'Room 3' }),
    fill: () => app.call('fillDevice', dead.serial, { room: 'Room 3' }),
    notes: () => app.call('setDeviceNotes', dead.serial, 'hello'),
    delete: () => app.call('deleteDevice', dead.serial, 'lost')
  };
  Object.keys(tries).forEach((k) => {
    const msg = refusal(tries[k]());
    seen[k] = msg;
    assert.match(msg, /deleted/i, k + ': ' + msg);
    assert.ok(msg.indexOf(dead.serial) >= 0, k + ' names the device: ' + msg);
  });
  // T67: Resync of a deleted device is Retry Google Admin (rule 58): it writes to Google Admin only and gives the record nothing
  app.call('resyncDevice', dead.serial);
  const row = app.gone(dead.serial)[0];
  assert.deepStrictEqual([row.person, row.room, row.number], ['', '', ''], 'nothing changed');
  assert.strictEqual(app.dev(dead.serial), undefined);
});

test('a swap that includes a deleted device is refused whole', () => {
  const app = fresh();
  const { dead, cb } = gone(app);
  const before = app.dev(cb.serial).person;
  assert.match(refusal(app.call('swapDevices', cb.serial, dead.serial)), /deleted/);
  assert.strictEqual(app.dev(cb.serial).person, before);
});

test('Bulk: a deleted serial is a problem row that says it is deleted, and nothing runs', () => {
  const app = fresh(ADMIN);
  const { dead, loaner } = gone(app);
  const p = app.call('previewBulk', 'role', 'kiosk', dead.serial + ' ' + loaner.serial).value;
  const row = p.rows.find((r) => r.serial === dead.serial);
  assert.strictEqual(row.status, 'problem');
  assert.match(row.text, /deleted/i);
  const run = app.call('runBulk', 'school', 'NHS', dead.serial).value;
  assert.strictEqual(run.ok, false);
  assert.strictEqual(app.gone(dead.serial)[0].school, dead.school);
});

test('Import: a deleted serial is never assigned, even with a user on the row; ticked, it comes back a bare spare (the same as Undelete)', () => {
  const app = fresh(ADMIN);
  const { dead, other } = gone(app);
  const csv = 'Serial,School,Role,Email\r\n' + dead.serial + ',NPS,spare,' + other.email + '\r\n';
  const p = app.call('previewImport', csv, 'devices', {}).value;
  assert.strictEqual(p.rows[0].status, 'deleted');
  assert.match(p.rows[0].text, /Deleted before/i);
  const r = app.call('runImport', csv, 'devices', {}).value;
  assert.strictEqual(r.ok, false, 'nothing to import');
  assert.strictEqual(app.dev(dead.serial), undefined);
  assert.strictEqual(app.gone(dead.serial)[0].person, '');
  // ticked: a bare spare at its old school, nobody assigned
  const t = app.call('runImport', csv, 'devices', { 2: { undelete: true } }).value;
  assert.strictEqual(t.ok, true, JSON.stringify(t));
  const d = app.dev(dead.serial);
  assert.deepStrictEqual([d.school, d.role, d.person, d.room, d.number], [dead.school, 'spare', '', '', '']);
});

test('Audit fixes and the older Undo go through the same paths: an Undo that would assign a deleted device is refused and says so', () => {
  const app = fresh();
  const { cb } = setup(app);
  const un = app.call('unassignDevice', cb.serial).value;   // person -> nobody
  assert.strictEqual(un.ok, true);
  app.tick();
  assert.strictEqual(app.call('deleteDevice', cb.serial, 'lost').value.ok, true);
  app.tick();
  const pre = app.call('undoPreview', un.txId).value;
  assert.strictEqual(pre.devices[0].deleted, true, 'the preview says the device is deleted');
  assert.deepStrictEqual(pre.devices[0].back, []);
  const u = app.call('undoTransaction', un.txId);
  assert.match(refusal(u), /^Nothing was undone/);
  assert.match(refusal(u), new RegExp(cb.serial + ' is deleted now, and nothing may change a deleted device\\. Fix first: Undelete it on its page'));
  assert.strictEqual(app.gone(cb.serial)[0].person, '', 'still nobody');
  assert.strictEqual(app.dev(cb.serial), undefined);
});

test('an Undo of a swap that includes a deleted device is refused as a whole; the other device can be undone on its own', () => {
  const app = fresh();
  const { cb } = setup(app);
  const mate = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && d.person !== cb.person && app.g.getDevice(d.serial));
  const s = app.call('swapDevices', cb.serial, mate.serial, { roomOk: true }).value; // cb still holds an old room: the swap says it is cleared
  assert.strictEqual(s.ok, true);
  assert.strictEqual(app.call('deleteDevice', cb.serial, 'lost').value.ok, true);
  const pre = app.call('undoPreview', s.txId).value;
  assert.strictEqual(pre.devices.find((d) => d.serial === cb.serial).deleted, true);
  assert.deepStrictEqual(pre.refused.map((r) => [r.serial, r.why]), [[cb.serial, 'deleted']]);
  const u = app.call('undoTransaction', s.txId).value;
  assert.strictEqual(u.ok, false, JSON.stringify(u));
  assert.notStrictEqual(app.dev(mate.serial).person, mate.person, 'nothing was undone');
  const one = app.call('undoTransaction', s.txId, mate.serial).value;
  assert.strictEqual(one.ok, true, JSON.stringify(one));
  assert.strictEqual(app.dev(mate.serial).person, mate.person, 'the live device is put back, on its own');
  assert.strictEqual(app.gone(cb.serial)[0].person, '', 'the deleted one is not touched');
});

// --- one-time cleanup of the rows already there -------------------------------------------------

test('setup cleans the rows already in Deleted_Devices once: user, room and number move to history', () => {
  const app = fresh();
  const { cb, loaner } = setup(app);
  app.call('deleteDevice', cb.serial, 'lost');
  app.call('deleteDevice', loaner.serial, 'e-waste', { warrantyOk: true });
  const sh = app.gas.book.getSheetByName('Deleted_Devices');
  const head = app.ctx.Schema.tabs.Deleted_Devices;
  const put = (serial, f, v) => { const r = sh.rows.find((x) => x[0] === serial); r[head.indexOf(f)] = v; };
  // rows as T47 wrote them: the whole record, owner and number included, and no "Last had" line
  put(cb.serial, 'Person', cb.person); put(cb.serial, 'Room', 'Room 12'); put(cb.serial, 'Last_Known', 'Google Admin: OU /X');
  put(loaner.serial, 'Number', loaner.number);
  app.gas.state.active = app.gas.state.owner;
  assert.ok(!app.call('setupSheet').error);
  const a = app.gone(cb.serial)[0], b = app.gone(loaner.serial)[0];
  assert.deepStrictEqual([a.person, a.room, b.number], ['', '', '']);
  assert.strictEqual(a.lastKnown, 'Last had: user ' + cb.person + '; room Room 12 | Google Admin: OU /X');
  assert.ok(b.lastKnown.startsWith('Last had: number ' + loaner.number), b.lastKnown);
  // the Log has what was there, under one cleanup transaction naming the tool account
  const log = app.rows('Log').filter((l) => l.action === 'Clean deleted devices');
  assert.ok(log.length >= 3, log.length + ' rows');
  assert.ok(log.some((l) => l.serial === cb.serial && l.field === 'person' && l.old === cb.person && l['new'] === ''));
  assert.ok(log.some((l) => l.serial === loaner.serial && l.field === 'number' && l.old === loaner.number));
  assert.strictEqual(new Set(log.map((l) => l.txId)).size, 1);
  assert.strictEqual(app.rows('Deleted_Devices').length, 2, 'no row leaves');
  // a second setup changes nothing
  const snapshot = JSON.stringify([sh.rows, app.gas.book.getSheetByName('Log').rows.length]);
  app.call('setupSheet');
  assert.strictEqual(JSON.stringify([sh.rows, app.gas.book.getSheetByName('Log').rows.length]), snapshot);
});

// --- Search and the device page: "Last assigned to ..." from history ------------------------------

test('Search lists a deleted device with who it was last assigned to, from history; the row itself has no user', () => {
  const app = fresh(ADMIN);
  const { cb } = setup(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const d = app.call('searchList', '').value.deleted[0];
  assert.strictEqual(d.person, cb.person, 'history names the person, so a search for them finds it');
  assert.strictEqual(d.name, name(app, cb.person));
  assert.strictEqual(d.lastRoom, 'Room 12');
  assert.strictEqual(d.room, '', 'the device itself has no room');
  assert.strictEqual(d.number, '');
});

test('Search names a former user in the Deleted group, "Jane Doe (former)", still found by name', () => {
  const app = fresh(ADMIN);
  const { cb } = setup(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const owner = app.rows('People').find((p) => p.email === cb.person);
  // the person leaves the user list
  app.gas.book.getSheetByName('Former_People').rows.push(app.ctx.Schema.toRow('Former_People', { email: owner.email, firstName: owner.firstName, lastName: owner.lastName, role: owner.role, school: owner.school, grade: owner.grade, removed: '2026-12-10' }));
  const sh = app.gas.book.getSheetByName('People');
  sh.rows = sh.rows.filter((r) => r[0] !== owner.email);
  const d = app.call('searchList', '').value.deleted[0];
  assert.strictEqual(d.name, owner.firstName + ' ' + owner.lastName + ' (former)');
  assert.strictEqual(d.person, owner.email);
});

test('the device page of a deleted device carries "last assigned to" from history, and no owner on the record', () => {
  const app = fresh();
  const { cb } = setup(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const page = app.call('devicePage', cb.serial).value;
  assert.strictEqual(page.record.person, '');
  assert.strictEqual(page.person, null);
  assert.deepStrictEqual(plain(page.deleted.lastHad), { person: cb.person, room: 'Room 12', number: '' });
  assert.strictEqual(page.names[cb.person], name(app, cb.person));
  // a device with nothing to remember has no "last had"
  const none = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.room && !d.number);
  app.call('deleteDevice', none.serial, 'other: test');
  assert.strictEqual(app.call('devicePage', none.serial).value.deleted.lastHad, null);
});

test('the page text: a deleted device shows "Last assigned to" and no Edit buttons; Search shows "Last assigned to"', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
  assert.match(html, /Last assigned to/);
  assert.match(html, /<th>Last assigned to<\/th>/);
  assert.doesNotMatch(html, /<th>Owner<\/th><th>Model<\/th><th>Deleted<\/th>/, 'the Deleted group no longer says Owner');
  assert.match(html, /var edit = function \(f, title\) \{ return d\.inInventory \?/, 'the Edit buttons are drawn only for a device in inventory');
});

// --- exports -------------------------------------------------------

test('the Deleted devices export has no user on the row; the AI-safe file hides the last-assigned email inside Last_Known', () => {
  const app = fresh(ADMIN);
  const { cb } = setup(app);
  app.call('deleteDevice', cb.serial, 'lost');
  const full = app.call('exportTable', 'Deleted_Devices', 'full').value;
  assert.ok(full.csv.indexOf('Last had: user ' + cb.person) >= 0, 'the full file keeps it in history');
  const ai = app.call('exportTable', 'Deleted_Devices', 'ai').value;
  assert.ok(ai.csv.indexOf(cb.person) < 0, 'no email in the AI-safe file');
  assert.ok(ai.csv.indexOf('Last had') < 0 && /"<text, (up to 20|21 to 80|over 80) chars>"/.test(ai.csv), 'Last_Known is only its shape: ' + ai.csv.slice(0, 400));
});
