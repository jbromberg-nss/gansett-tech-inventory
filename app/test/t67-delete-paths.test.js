// T67 (ADR-0005 rules 57, 58, 59, 52, and 5-9 and 17 on every path): every delete path warns on warranty
// and logs the confirm; Delete blanks before it deprovisions and a failed deprovision can be retried (Resync of a
// deleted device, and the Retry Google Admin fix on the deletedActive finding; a refused blank no longer stops the
// deprovision, rule 83, delete-deprovisions-after-a-refused-blank.test.js); the leaver, no-account and lost findings
// offer "Not returned: delete as lost"; the lost watch covers every lost reason; Undelete of a device Google
// Admin shows deprovisioned says to re-enroll it by hand.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').filter((d) => d.serial === s);
  app.tx = (id) => app.rows('Log').filter((l) => l.txId === id);
  app.audit = () => app.call('auditList', '').value;
  return app;
}
const find = (list, id) => list.findings.find((f) => f.id === id);
// An NPS Chromebook that Google Admin lists with an annotated user, location and Asset ID.
function named(app, role) {
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === (role || 'assigned') && (role ? true : x.person) && app.g.getDevice(x.serial));
  assert.ok(d, 'the fixtures have an NPS ' + (role || 'assigned') + ' Chromebook');
  app.g.patchDevice(d.serial, { annotatedUser: 'Someone Else 123', annotatedLocation: 'NPS (Spare)', annotatedAssetId: 'Z9' });
  runCopies(app, ['gadminDevices']);
  return app.dev(d.serial);
}
const spares = (app, school) => app.rows('Devices').filter((d) => d.school === (school || 'NPS') && d.role === 'spare' && !d.person && app.g.getDevice(d.serial));
const warrantyRow = (app, txId) => app.tx(txId).filter((l) => l.system === 'Record' && l.field === 'warranty');

// --- rule 57: one warranty rule on every delete path ----------------------------------------

test('Delete as broken or e-waste under warranty warns and writes nothing; "Delete anyway" deletes and the Log records the confirm', () => {
  const app = fresh();
  const [a, b] = spares(app);
  app.call('editDevice', a.serial, { warrantyEnd: '2027-06-30' });
  const w = app.call('deleteDevice', a.serial, 'broken: cracked screen').value;
  assert.strictEqual(w.ok, false);
  assert.strictEqual(w.warranty, '2027-06-30');
  assert.ok(app.dev(a.serial) && app.gone(a.serial).length === 0, 'the warning wrote nothing');
  const done = app.call('deleteDevice', a.serial, 'broken: cracked screen', { warrantyOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  const row = warrantyRow(app, done.txId);
  assert.strictEqual(row.length, 1, 'one Log line records the confirm');
  assert.strictEqual(row[0].serial, a.serial);
  assert.strictEqual(row[0].old, '2027-06-30');
  assert.match(row[0]['new'], /delete anyway/i);
  // a device with no warranty date, or one that ended, is not asked about, and logs no confirm
  const none = app.call('deleteDevice', b.serial, 'e-waste', { warrantyOk: true }).value;
  assert.strictEqual(none.ok, true);
  assert.strictEqual(warrantyRow(app, none.txId).length, 0, 'nothing to confirm, nothing logged');
});

test('Delete as lost or other under warranty asks nothing (only a broken or e-waste device is repaired free)', () => {
  const app = fresh();
  const [a, b] = spares(app);
  app.call('editDevice', a.serial, { warrantyEnd: '2027-06-30' });
  app.call('editDevice', b.serial, { warrantyEnd: '2027-06-30' });
  assert.strictEqual(app.call('deleteDevice', a.serial, 'lost: left on the bus').value.ok, true);
  const o = app.call('deleteDevice', b.serial, 'other: duplicate record').value;
  assert.strictEqual(o.ok, true);
  assert.strictEqual(warrantyRow(app, o.txId).length, 0);
});

test('Audit "deprovisioned" fix (Delete as e-waste) warns on warranty too, and deletes with "Delete anyway"', () => {
  const app = fresh();
  app.call('addDevice', { serial: 'FX3GV4E', school: 'NPS', role: 'spare' });
  app.call('editDevice', 'FX3GV4E', { warrantyEnd: '2027-06-30' });
  const f = find(app.call('auditList', 'NPS').value, 'deprovisioned:FX3GV4E');
  assert.deepStrictEqual(f.fixes.map((x) => x.fn), ['deleteDevice']);
  const w = app.call('deleteDevice', ...f.fixes[0].args, {}).value;
  assert.strictEqual(w.ok, false);
  assert.strictEqual(w.warranty, '2027-06-30');
  assert.ok(app.dev('FX3GV4E'), 'nothing written');
  const done = app.call('deleteDevice', ...f.fixes[0].args, { warrantyOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(warrantyRow(app, done.txId).length, 1);
});

test('Bulk delete: the preview names devices under warranty; a run without "Delete anyway" is refused and writes nothing; with it, each one is logged', () => {
  const app = fresh(ADMIN);
  const [a, b] = spares(app);
  app.call('editDevice', a.serial, { warrantyEnd: '2027-06-30' });
  const list = a.serial + ' ' + b.serial;
  const p = app.call('previewBulk', 'delete', 'e-waste pickup', list).value;
  assert.strictEqual(p.ok, true);
  const rowA = p.rows.find((r) => r.serial === a.serial), rowB = p.rows.find((r) => r.serial === b.serial);
  assert.strictEqual(rowA.warranty, '2027-06-30');
  assert.match(rowA.text, /warranty/i);
  assert.strictEqual(rowB.warranty, undefined);
  assert.deepStrictEqual(p.warranty, [{ serial: a.serial, date: '2027-06-30' }]);
  const logBefore = app.rows('Log').length;
  const refused = app.call('runBulk', 'delete', 'e-waste pickup', list).value;
  assert.strictEqual(refused.ok, false);
  assert.strictEqual(refused.warranty, '2027-06-30');
  assert.ok(app.dev(a.serial) && app.dev(b.serial), 'nothing was deleted');
  assert.strictEqual(app.rows('Log').length, logBefore, 'nothing was logged');
  const done = app.call('runBulk', 'delete', 'e-waste pickup', list, { warrantyOk: p.warranty.map((w) => w.serial) }).value; // the answer names the devices the preview named
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.ok(!app.dev(a.serial) && !app.dev(b.serial));
  const rows = warrantyRow(app, done.txId);
  assert.deepStrictEqual(rows.map((r) => r.serial), [a.serial], 'only the device that was under warranty logs the confirm');
});

test('Bulk delete: a reason that says lost asks nothing; a reason with no kind is treated as broken, so a warranty still asks', () => {
  const app = fresh(ADMIN);
  const [a, b, c] = spares(app);
  app.call('editDevice', a.serial, { warrantyEnd: '2027-06-30' });
  app.call('editDevice', b.serial, { warrantyEnd: '2027-06-30' });
  assert.strictEqual(app.call('previewBulk', 'delete', 'lost: cart 4 never came back', a.serial).value.warranty.length, 0);
  assert.strictEqual(app.call('runBulk', 'delete', 'lost: cart 4 never came back', a.serial).value.ok, true);
  assert.strictEqual(app.call('previewBulk', 'delete', 'old carts', b.serial).value.warranty.length, 1);
  assert.strictEqual(app.call('runBulk', 'delete', 'old carts', b.serial).value.ok, false);
  assert.strictEqual(app.call('runBulk', 'delete', 'old carts', c.serial).value.ok, true, 'no warranty date, no question');
});

test('Bulk delete stays admin-only (rule 18)', () => {
  const app = fresh();
  const [a] = spares(app);
  assert.match(app.call('runBulk', 'delete', 'lost: x', a.serial, { warrantyOk: true }).error, /admin/i);
  assert.ok(app.dev(a.serial));
});

test('Delete with a replacement is refused when the user is no longer in the user list (rule 5)', () => {
  const app = fresh();
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && app.g.getDevice(x.serial));
  const S = app.ctx.Store;
  S.commit({ updates: [{ tab: 'Devices', row: S.read('Devices').find((x) => x.serial === d.serial)._row, record: Object.assign({}, d, { person: 'gone.person@nssk12.org' }) }] });
  const [sp] = spares(app);
  const r = app.call('deleteDevice', d.serial, 'broken: dropped', { replacement: sp.serial }).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /no longer in the user list/);
  assert.ok(app.dev(d.serial) && !app.dev(sp.serial).person, 'nothing written');
});

// --- rule 58 (and 11): blank, then deprovision; retry ----------------------------------------

test('Delete of a device Google Admin already shows deprovisioned still blanks its user, location and Asset ID', () => {
  const app = fresh();
  const d = named(app);
  app.g.deprovisionDevice(d.serial, 'retiring_device');
  runCopies(app, ['gadminDevices']);
  const r = app.call('deleteDevice', d.serial, 'lost').value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.devices[0].gadmin, 'done', JSON.stringify(r.devices));
  const g = app.g.getDevice(d.serial);
  assert.deepStrictEqual([g.annotatedUser, g.annotatedLocation, g.annotatedAssetId], [undefined, undefined, undefined]);
  const rows = app.tx(r.txId).filter((l) => l.system === 'GAdmin');
  assert.ok(rows.some((l) => l.field === 'annotatedAssetId' && l.result === 'done'));
  assert.ok(!rows.some((l) => l.field === 'deprovision'), 'it is deprovisioned already: no second deprovision');
});

test('A deprovision that failed: the Log says so, the page-level finding offers Retry Google Admin, and the retry blanks first, then deprovisions', () => {
  const app = fresh();
  const d = named(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'deprovisionDevices', status: 500, times: 1 });
  const r = app.call('deleteDevice', d.serial, 'lost: left on the bus').value;
  assert.strictEqual(r.ok, true, 'the record is saved');
  assert.strictEqual(app.g.getDevice(d.serial).status, 'ACTIVE', 'the deprovision did not take');
  assert.match(r.message, /check it in the Log/);
  const rows = app.tx(r.txId).filter((l) => l.system === 'GAdmin');
  assert.ok(rows.some((l) => l.field === 'annotatedAssetId' && l.result === 'done'), 'the blank went first');
  assert.ok(rows.some((l) => l.field === 'deprovision' && l.result !== 'done'));
  assert.ok(!find(app.audit(), 'deletedActive:' + d.serial), 'while the delete waits in the queue it is no finding');
  // an admin gives up on the queued write; the finding offers the retry
  app.as(ADMIN); assert.ok(app.call('rejectWaiting', [d.serial]).value.ok); app.as(TECH);
  const f = find(app.audit(), 'deletedActive:' + d.serial);
  assert.ok(f, 'a deleted device still active in Google Admin is a finding');
  assert.strictEqual(f.fixes.length, 1);
  assert.match(f.fixes[0].label, /^Retry Google Admin$/);
  assert.strictEqual(f.fixes[0].fn, 'resyncDevice');
  assert.deepStrictEqual(f.fixes[0].args, [d.serial]);
  // run it
  const before = JSON.stringify(app.gone(d.serial));
  const t = app.call('resyncDevice', ...f.fixes[0].args, {}).value;
  assert.strictEqual(t.ok, true, JSON.stringify(t));
  const g = app.g.getDevice(d.serial);
  assert.strictEqual(g.status, 'DEPROVISIONED');
  assert.deepStrictEqual([g.annotatedUser, g.annotatedLocation, g.annotatedAssetId], [undefined, undefined, undefined]);
  const log = app.tx(t.txId);
  assert.strictEqual(log[0].action, 'Retry Google Admin');
  assert.ok(log.every((l) => l.system === 'GAdmin'), 'it changes nothing in the record');
  assert.strictEqual(JSON.stringify(app.gone(d.serial)), before, 'the Deleted_Devices row is untouched (rules 7, 8)');
  assert.ok(!app.dev(d.serial), 'it is still not in inventory');
  assert.ok(!find(app.audit(), 'deletedActive:' + d.serial), 'the finding is gone at once');
  assert.match(app.call('resyncDevice', d.serial, {}).value.message, /already matches/);
});

test('Retry Google Admin on a deleted device Google Admin does not know says so, and a serial that was never deleted is refused', () => {
  const app = fresh();
  app.call('addDevice', { serial: 'NOTINGOOGLE1', school: 'NPS', role: 'spare' });
  assert.strictEqual(app.call('deleteDevice', 'NOTINGOOGLE1', 'other: typo').value.ok, true);
  const r = app.call('resyncDevice', 'NOTINGOOGLE1', {}).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /not in Google Admin/);
  assert.match(app.call('resyncDevice', 'NEVERSEEN1', {}).error, /^No device with that serial in inventory\.$/);
});

test('A deprovisioned device that still names a user, location or Asset ID is no finding (rule 83); Retry Google Admin still blanks it', () => {
  const app = fresh();
  const d = named(app);
  app.g.deprovisionDevice(d.serial, 'retiring_device');
  runCopies(app, ['gadminDevices']);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  assert.strictEqual(app.call('deleteDevice', d.serial, 'e-waste').value.ok, true);
  assert.ok(!find(app.audit(), 'deletedActive:' + d.serial), 'what is left on it is a Log note, not a finding');
  const t = app.call('resyncDevice', d.serial, {}).value;
  assert.strictEqual(t.ok, true, JSON.stringify(t));
  assert.strictEqual(app.g.getDevice(d.serial).annotatedAssetId, undefined, 'a retry still blanks it');
});

test('Retry Google Admin with Google Admin writes off waits; the catch-up then blanks and deprovisions', () => {
  const app = fresh(ADMIN);
  const d = named(app);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'deprovisionDevice', status: 500, times: 1 });
  app.call('deleteDevice', d.serial, 'lost');
  app.call('setGAdminWrites', false, 'Google outage');
  const t = app.call('resyncDevice', d.serial, {}).value;
  assert.strictEqual(t.devices[0].gadmin, 'waiting');
  assert.strictEqual(app.g.getDevice(d.serial).status, 'ACTIVE');
  app.call('setGAdminWrites', true);
  assert.strictEqual(app.call('catchUpGAdmin').value.ok, true);
  assert.strictEqual(app.g.getDevice(d.serial).status, 'DEPROVISIONED');
  assert.strictEqual(app.g.getDevice(d.serial).annotatedAssetId, undefined);
});

// --- rule 59: not returned: delete as lost -----------------------------------------------------

test('Leaver finding: "Collected: unassign" and "Not returned: delete as lost"; the second deletes it as lost, bare, blanked and deprovisioned', () => {
  const app = fresh();
  const f = find(app.audit(), 'leaver:FXEVCMB');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Collected: unassign', 'Not returned: delete as lost']);
  assert.deepStrictEqual(f.fixes.map((x) => x.fn), ['unassignDevice', 'deleteDevice']);
  assert.match(f.fixes[1].args[1], /^lost: /);
  assert.ok(!/@|efittipaldi|Emerson/i.test(f.fixes[1].args[1]), 'the reason names nobody');
  const r = app.call('deleteDevice', ...f.fixes[1].args, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(!app.dev('FXEVCMB'));
  const row = app.gone('FXEVCMB')[0];
  assert.match(row.reason, /^lost/);
  assert.deepStrictEqual([row.person, row.room, row.number], ['', '', ''], 'rule 7: nowhere');
  assert.ok(row.lastKnown.indexOf('Last had: user efittipaldi31@nssk12.org') === 0, row.lastKnown);
  assert.strictEqual(app.g.getDevice('FXEVCMB').status, 'DEPROVISIONED');
  assert.ok(!find(app.audit(), 'leaver:FXEVCMB'));
});

test('No-account finding: both variants offer "Collected: unassign" and "Not returned: delete as lost"', () => {
  const app = fresh();
  const S = app.ctx.Store;
  const setPerson = (serial, email) => { const d = S.read('Devices').find((x) => x.serial === serial); S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, { person: email }) }] }); };
  // an address that was never an account
  setPerson('FXN51LR', 'nobody.here@nssk12.org');
  let f = find(app.audit(), 'noAccount:FXN51LR');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Collected: unassign', 'Not returned: delete as lost']);
  assert.deepStrictEqual(f.fixes.map((x) => x.fn), ['unassignDevice', 'deleteDevice']);
  assert.match(f.fixes[1].args[1], /^lost: /);
  // the email changed: assign to the new address, or one of the two
  const q = app.rows('People').find((p) => p.role === 'student' && p.suspended !== 'yes' && p.school === 'NPS');
  const stem = q.email.split('@')[0].replace(/\d+$/, '');
  setPerson('FXN51LR', stem + '00@nssk12.org');
  f = find(app.audit(), 'noAccount:FXN51LR');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Assign to ' + q.email, 'Collected: unassign', 'Not returned: delete as lost']);
  assert.strictEqual(app.call('deleteDevice', ...f.fixes[2].args, {}).value.ok, true);
  assert.match(app.gone('FXN51LR')[0].reason, /^lost/);
});

test('Lost finding: the first fix gives the owner the spare and deletes the lost device (reason lost), one transaction, one Undo', () => {
  const app = fresh();
  const f = find(app.audit(), 'lost:FXEG1TH');
  assert.strictEqual(f.fixes.length, 2);
  assert.strictEqual(f.fixes[0].fn, 'deleteDevice');
  assert.match(f.fixes[0].label, /^Give .+ spare FXCDBVT and delete lost FXEG1TH$/);
  assert.deepStrictEqual(f.fixes[0].args.slice(0, 2), ['FXEG1TH', 'lost: disabled in Google Admin']);
  assert.deepStrictEqual(f.fixes[0].args[2], { replacement: 'FXCDBVT' });
  assert.deepStrictEqual(f.fixes[0].serials, ['FXEG1TH', 'FXCDBVT']);
  assert.match(f.fixes[1].label, /^Delete lost FXEG1TH$/);
  const owner = app.dev('FXEG1TH').person;
  const r = app.call('deleteDevice', ...f.fixes[0].args.slice(0, 2), Object.assign({}, f.fixes[0].args[2], {})).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(!app.dev('FXEG1TH'));
  assert.match(app.gone('FXEG1TH')[0].reason, /^lost/);
  const n = app.dev('FXCDBVT');
  assert.deepStrictEqual([n.person, n.role], [owner, 'assigned']);
  const log = app.tx(r.txId).filter((l) => l.system === 'Record');
  assert.ok(log.some((l) => l.serial === 'FXEG1TH') && log.some((l) => l.serial === 'FXCDBVT'), 'one transaction names both');
  assert.ok(!find(app.audit(), 'lost:FXEG1TH'));
  // Undo: the spare is a spare again, the lost device is back as a bare spare (rule 9)
  const u = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.deepStrictEqual([app.dev('FXCDBVT').person, app.dev('FXCDBVT').role], ['', 'spare']);
  const back = app.dev('FXEG1TH');
  assert.deepStrictEqual([back.person, back.role, back.number], ['', 'spare', '']);
});

test('Undo of the lost fix is refused while the spare was deleted since (rules 8, 17); undone one device at a time, the lost device still comes back and the spare stays deleted', () => {
  const app = fresh();
  const f = find(app.audit(), 'lost:FXEG1TH');
  const r = app.call('deleteDevice', 'FXEG1TH', 'lost: disabled in Google Admin', { replacement: 'FXCDBVT' }).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(app.call('deleteDevice', 'FXCDBVT', 'e-waste').value.ok, true);
  const whole = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(whole.ok, false, JSON.stringify(whole));
  assert.match(whole.message, /FXCDBVT is deleted now, and nothing may change a deleted device/);
  assert.ok(!app.dev('FXEG1TH'), 'nothing was undone');
  const u = app.call('undoTransaction', r.txId, 'FXEG1TH').value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.ok(app.dev('FXEG1TH'), 'the lost device is restored');
  assert.ok(!app.dev('FXCDBVT') && app.gone('FXCDBVT').length === 1, 'the deleted spare is not touched by an older transaction');
  assert.ok(f);
});

test('Lost finding: a spare at another school cannot be the replacement (rule 56), so only "Delete lost" is offered', () => {
  const app = fresh();
  assert.strictEqual(app.call('editDevice', 'FXCDBVT', { school: 'NPS' }).value.ok, true);
  const f = find(app.audit(), 'lost:FXEG1TH');
  assert.deepStrictEqual(f.fixes.map((x) => x.label), ['Delete lost FXEG1TH']);
});

// --- the lost watch covers every lost reason ----------------------------------------------------

function seenAgain(app, serial) {
  const st = app.ctx.fakeData_();
  const mac = app.rows('GAdmin_Copy').find((r) => r.serial === serial).wifiMac;
  const key = st.keys('merakiClients').find((k) => st.get('merakiClients', k).mac === mac);
  const cl = st.get('merakiClients', key);
  cl.records[0].lastSeen = Math.floor(app.ctx.now_().getTime() / 1000) + 7200;
  st.put('merakiClients', key, cl);
  runCopies(app, ['merakiLoaners']);
}

test('lostOnline watches a bulk lost delete and an "other" delete, not broken ones, and shows the reason on the row', () => {
  const app = fresh(ADMIN);
  app.call('runBulk', 'delete', 'lost: left on the bus', 'FXCBUPS');
  app.call('deleteDevice', 'FXRQDPC', 'other: gone from the cart');
  app.call('deleteDevice', 'FXAXKG5', 'broken: cracked', { warrantyOk: true });
  ['FXCBUPS', 'FXRQDPC', 'FXAXKG5'].forEach((s) => seenAgain(app, s));
  const a = app.audit();
  const bulk = find(a, 'lostOnline:FXCBUPS');
  assert.ok(bulk, 'bulk: lost is watched');
  assert.match(bulk.text, /^Lost device FXCBUPS \(deleted .*\) was on the \w+ network on /);
  assert.match(bulk.text, /bulk: lost: left on the bus/, 'the reason shows');
  const other = find(a, 'lostOnline:FXRQDPC');
  assert.ok(other, 'other is watched');
  assert.match(other.text, /other: gone from the cart/);
  assert.ok(!find(a, 'lostOnline:FXAXKG5'), 'a broken device is not watched');
  // Meraki is asked about all of them, so the watch has something to read
  assert.ok(app.rows('Meraki_Copy').some((r) => r.serial === 'FXCBUPS') && app.rows('Meraki_Copy').some((r) => r.serial === 'FXRQDPC'));
});

// --- Undelete of a device Google Admin shows deprovisioned ---------------------------------------

test('Undelete of a device Google Admin shows deprovisioned says to re-enroll it by hand; Undo of the delete says it too', () => {
  const app = fresh();
  const [a, b] = spares(app);
  assert.strictEqual(app.call('deleteDevice', a.serial, 'lost').value.ok, true);
  const u = app.call('undeleteDevice', a.serial).value;
  assert.strictEqual(u.ok, true);
  assert.match(u.message, /re-enroll it in Google Admin by hand/);
  assert.match(u.message, /cannot/i);
  assert.ok(app.dev(a.serial), 'it is back in inventory, bare (rule 9)');
  assert.deepStrictEqual([app.dev(a.serial).role, app.dev(a.serial).person], ['spare', '']);
  const del = app.call('deleteDevice', b.serial, 'lost').value;
  const un = app.call('undoTransaction', del.txId).value;
  assert.strictEqual(un.ok, true);
  assert.match(un.message, /re-enroll it in Google Admin by hand/);
  // a device Google Admin does not know gets no such line
  app.call('addDevice', { serial: 'NOTINGOOGLE2', school: 'NPS', role: 'spare' });
  app.call('deleteDevice', 'NOTINGOOGLE2', 'other: typo');
  assert.ok(!/re-enroll/.test(app.call('undeleteDevice', 'NOTINGOOGLE2').value.message));
});

test('The deprovisioned finding of an undeleted device says to re-enroll it by hand and no longer offers Delete; an ordinary one still does', () => {
  const app = fresh();
  app.call('addDevice', { serial: 'FX3GV4E', school: 'NPS', role: 'spare' });
  let f = find(app.call('auditList', 'NPS').value, 'deprovisioned:FX3GV4E');
  assert.deepStrictEqual(f.fixes.map((x) => x.fn), ['deleteDevice'], 'never undeleted: Delete stays');
  app.call('deleteDevice', 'FX3GV4E', 'e-waste');
  app.call('undeleteDevice', 'FX3GV4E');
  f = find(app.call('auditList', 'NPS').value, 'deprovisioned:FX3GV4E');
  assert.ok(f, 'still a finding');
  assert.match(f.text, /re-enroll it in Google Admin by hand/);
  assert.deepStrictEqual(f.fixes, [], 'no delete-it-again nudge');
});
