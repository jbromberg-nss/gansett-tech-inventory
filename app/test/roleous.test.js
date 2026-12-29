// T57 (ADR-0005 rules 37 and 38): every role except assigned has an OU per school. Unassign, a role change
// (device page, Audit fix, Bulk, Import) and Undelete move a Chromebook to its role OU in the same transaction;
// Undo moves it back; a blank box leaves the OU alone and says so; a Windows device is never moved and gets
// the "by hand" reminder. The OU names are the fake ones in fixtures/district.sample.json.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin

const SPARES = '/NPS/Students/Spares';
const LIBRARY = '/NPS/Students/Library Loaners';
const REPAIR = '/NPS/Students/Repair Loaners';
const KIOSKS = '/NPS/Students/Kiosks';

// The F1 copy with its nightly copies run and its fake role OUs in the Schools tab.
function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.schools();
  app.as(TECH);
  app.g = app.ctx.Services.gadmin();
  app.ou = (s) => app.g.getDevice(s).orgUnitPath;
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.cb = (pred) => app.rows('Devices').find((d) => app.g.getDevice(d.serial) && pred(d));
  return app;
}
const ouRows = (app, txId) => app.rows('Log').filter((l) => l.txId === txId && l.system === 'GAdmin' && l.field === 'orgUnitPath' && l.result !== 'waiting');

test('device page: Change role moves the Chromebook to its school\'s role OU in the same transaction; Undo moves it back', () => {
  const app = fresh();
  assert.strictEqual(app.ou('FXVM0SD'), '/NPS/Students/2034');
  const r = app.call('setRole', 'FXVM0SD', 'library loaner', '').value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.ou('FXVM0SD'), LIBRARY);
  const rows = ouRows(app, r.txId);
  assert.deepStrictEqual(rows.map((l) => [l.old, l['new'], l.result]), [['/NPS/Students/2034', LIBRARY, 'done']], 'one Log entry, in the role change\'s own transaction');
  assert.ok(!/OU not moved/.test(r.message), r.message);
  const u = app.call('undoTransaction', r.txId, '').value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.deepStrictEqual([app.dev('FXVM0SD').role, app.dev('FXVM0SD').person], ['assigned', 'aalbon34@nssk12.org']);
  assert.strictEqual(app.ou('FXVM0SD'), '/NPS/Students/2034', 'Undo put the OU back');
});

test('unassign: the device becomes a Spare and moves to its school\'s Spare OU; Undo moves it back', () => {
  const app = fresh();
  const r = app.call('unassignDevice', 'FXVM0SD').value;
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual([app.dev('FXVM0SD').role, app.dev('FXVM0SD').person], ['spare', '']);
  assert.strictEqual(app.ou('FXVM0SD'), SPARES);
  assert.strictEqual(ouRows(app, r.txId).length, 1);
  assert.strictEqual(app.call('undoTransaction', r.txId, '').value.ok, true);
  assert.strictEqual(app.ou('FXVM0SD'), '/NPS/Students/2034');
  assert.strictEqual(app.dev('FXVM0SD').person, 'aalbon34@nssk12.org');
});

test('a spare at a school with no Spare OU set stays where it is, and the result says so; so does a role with no OU setting', () => {
  const app = fresh();
  const nes = app.cb((d) => d.school === 'NES' && d.role === 'assigned');
  const before = app.ou(nes.serial);
  const r = app.call('unassignDevice', nes.serial).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(app.ou(nes.serial), before, 'the OU is left alone');
  assert.strictEqual(ouRows(app, r.txId).length, 0);
  assert.match(r.message, /OU not moved: no spare OU set for NES\./);
  assert.strictEqual(r.devices[0].ou.kind, 'blank');
  // A role that has no OU setting at all.
  const r2 = app.call('setRole', 'FXVM0SD', 'sub loaner', '').value;
  assert.strictEqual(r2.ok, true);
  assert.match(r2.message, /OU not moved: sub loaner devices have no OU setting\./);
  assert.strictEqual(app.ou('FXVM0SD'), '/NPS/Students/2034');
});

test('Undo moves a device back to where it was even when its old role has no OU set (a blank box)', () => {
  const app = fresh();
  const rl = app.cb((d) => d.school === 'NPS' && d.role === 'repair loaner');
  assert.strictEqual(app.ou(rl.serial), REPAIR);
  // The admin blanks the repair loaner box, then a technician makes the device a spare.
  app.as(ADMIN);
  const schools = app.call('schoolsState').value.schools;
  const nps = schools.find((s) => s.code === 'NPS');
  nps.roleOus['repair loaner'] = '';
  assert.strictEqual(app.call('saveSchools', schools).value.schools.find((s) => s.code === 'NPS').roleOus['repair loaner'], '');
  app.as(TECH);
  const r = app.call('setRole', rl.serial, 'spare', '').value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.ou(rl.serial), SPARES);
  const u = app.call('undoTransaction', r.txId, '').value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.strictEqual(app.dev(rl.serial).role, 'repair loaner');
  assert.strictEqual(app.ou(rl.serial), REPAIR, 'back where it was, though the record alone names no OU for it');
});

test('Audit fix: accepting Unassign moves the device to the Spare OU; a spare in the wrong OU is a finding whose fix moves it', () => {
  const app = fresh();
  const audit = app.call('auditList', '').value;
  const leaver = audit.findings.find((f) => f.id === 'leaver:FXEVCMB');
  assert.deepStrictEqual(leaver.fixes.map((f) => f.fn), ['unassignDevice', 'deleteDevice']);
  const school = app.dev('FXEVCMB').school;
  const want = app.ctx.Core.roleOuFor(school, 'spare');
  assert.ok(want, 'the F1 schools give ' + school + ' a Spare OU');
  const r = app.call(leaver.fixes[0].fn, ...leaver.fixes[0].args).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.ou('FXEVCMB'), want);
  // A spare someone moved by hand: Audit says which OU it belongs in, and the fix moves it.
  const spare = app.cb((d) => d.school === 'NPS' && d.role === 'spare');
  app.g.moveDevices([spare.serial], KIOSKS);
  runCopies(app, ['gadminDevices']);
  const f = app.call('auditList', 'NPS').value.findings.find((x) => x.id === 'ou:' + spare.serial);
  assert.ok(f, 'a wrong-OU finding');
  assert.match(f.text, /sits in NPS\/Students\/Kiosks; the spare OU for NPS is NPS\/Students\/Spares\./);
  assert.strictEqual(app.call(f.fixes[0].fn, ...f.fixes[0].args).value.ok, true);
  assert.strictEqual(app.ou(spare.serial), SPARES);
});

test('Bulk: unassign and change role preview the OU line, move the devices in one transaction, and Undo moves them back', () => {
  const app = fresh();
  app.as(ADMIN);
  const nps = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && app.g.getDevice(d.serial) && d.person).slice(0, 2).map((d) => d.serial);
  const nes = app.cb((d) => d.school === 'NES' && d.role === 'assigned').serial;
  const was = Object.fromEntries(nps.concat(nes).map((s) => [s, app.ou(s)]));
  const p = app.call('previewBulk', 'unassign', '', nps.concat(nes).join(' ')).value;
  assert.strictEqual(p.ok, true);
  assert.deepStrictEqual(p.rows.map((r) => r.ou || ''), ['', '', 'OU not moved: no spare OU set for NES'], 'the blank box is said on its own row');
  assert.deepStrictEqual(p.ouLines, ['OU not moved: no spare OU set for NES.']);
  const r = app.call('runBulk', 'unassign', '', nps.concat(nes).join(' '), {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(nps.map(app.ou), [SPARES, SPARES]);
  assert.strictEqual(app.ou(nes), was[nes], 'no NES Spare OU: left alone');
  assert.match(r.message, /OU not moved: no spare OU set for NES\./);
  assert.strictEqual(ouRows(app, r.txId).length, 2, 'two moves in the bulk action\'s own transaction');
  const u = app.call('undoTransaction', r.txId, '').value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.deepStrictEqual(nps.map(app.ou), nps.map((s) => was[s]));
  // Change role to library loaner goes to the Library Loaners OU, and Undo puts it back.
  const k = app.call('runBulk', 'role', 'library loaner', nps[0], {}).value;
  assert.strictEqual(k.ok, true, JSON.stringify(k));
  assert.strictEqual(app.ou(nps[0]), LIBRARY);
  assert.strictEqual(app.call('undoTransaction', k.txId, '').value.ok, true);
  assert.strictEqual(app.ou(nps[0]), was[nps[0]]);
});

test('Import: a device Google Admin already lists takes its school\'s role OU; a blank box is said in the review', () => {
  const app = fresh();
  app.as(ADMIN);
  assert.ok(app.g.getDevice('FXJ4NP1'), 'in Google Admin');
  assert.ok(!app.dev('FXJ4NP1'), 'but not in the record');
  const csvNes = 'Serial,School,Role\nFXJ4NP1,NES,Spare\n';
  const pn = app.call('previewImport', csvNes, 'devices', {}).value;
  assert.strictEqual(pn.rows[0].ou, 'OU not moved: no spare OU set for NES');
  const csv = 'Serial,School,Role\nFXJ4NP1,NPS,Spare\n';
  const p = app.call('previewImport', csv, 'devices', {}).value;
  assert.strictEqual(p.rows[0].status, 'new');
  assert.ok(!p.rows[0].ou);
  const r = app.call('runImport', csv, 'devices', {}, '', { google: true }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.ou('FXJ4NP1'), SPARES);
  assert.strictEqual(ouRows(app, r.txId).length, 1);
});

test('Undelete: a device Google Admin lists again goes to its role OU (a device still deprovisioned is left alone)', () => {
  const app = fresh();
  const spare = app.cb((d) => d.school === 'NPS' && d.role === 'spare');
  assert.strictEqual(app.call('deleteDevice', spare.serial, 'other: test', { warrantyOk: true }).value.ok, true);
  // Still deprovisioned: nothing to move.
  let r = app.call('undeleteDevice', spare.serial).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(ouRows(app, r.txId).length, 0);
  assert.strictEqual(app.call('deleteDevice', spare.serial, 'other: again', { warrantyOk: true }).value.ok, true);
  // Re-enrolled by hand in the wrong OU, then undeleted.
  const fake = app.ctx.fakeData_(), g = fake.get('gadminDevices', spare.serial);
  Object.assign(g, { status: 'ACTIVE', orgUnitPath: KIOSKS });
  fake.put('gadminDevices', spare.serial, g);
  r = app.call('undeleteDevice', spare.serial).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev(spare.serial).role, 'spare');
  assert.strictEqual(app.ou(spare.serial), SPARES);
  assert.deepStrictEqual(ouRows(app, r.txId).map((l) => [l.old, l['new']]), [[KIOSKS, SPARES]]);
});

test('a Windows device is never moved: the result line and its page say to move its Active Directory OU by hand', () => {
  const app = fresh();
  const pdq = new Set(app.rows('PDQ_Copy').map((w) => w.serial));
  const w = app.rows('Devices').find((d) => pdq.has(d.serial) && !app.g.getDevice(d.serial) && d.role === 'assigned' && d.person);
  assert.ok(w, 'an assigned Windows laptop in the F1 record');
  const page = app.call('devicePage', w.serial).value;
  assert.strictEqual(page.adOu, "Move this device's Active Directory OU by hand: assigned at " + w.school);
  const r = app.call('unassignDevice', w.serial).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.match(r.message, new RegExp("Move this device's Active Directory OU by hand: spare at " + w.school + '\\.'));
  assert.strictEqual(r.devices[0].ou.kind, 'ad');
  assert.strictEqual(app.rows('Log').filter((l) => l.txId === r.txId && l.system === 'GAdmin').length, 0, 'nothing is written to Google Admin');
  assert.strictEqual(app.call('devicePage', w.serial).value.adOu, "Move this device's Active Directory OU by hand: spare at " + w.school);
  // Reassigning from one person to another changes no AD OU: nothing is said.
  const back = app.call('assignDevice', w.serial, w.person).value;
  assert.match(back.message, /by hand: assigned at/);
  const other = app.rows('People').find((p) => p.role === 'staff' && p.email !== w.person);
  const again = app.call('assignDevice', w.serial, other.email).value;
  assert.ok(!/Active Directory/.test(again.message), again.message);
  // A Chromebook's page says nothing about it.
  assert.strictEqual(app.call('devicePage', 'FXVM0SD').value.adOu, '');
});

test('many Windows devices in one bulk action get one line that names them', () => {
  const app = fresh();
  app.as(ADMIN);
  const pdq = new Set(app.rows('PDQ_Copy').map((x) => x.serial));
  const ws = app.rows('Devices').filter((d) => pdq.has(d.serial) && !app.g.getDevice(d.serial) && d.role === 'assigned' && d.school === 'NPS').slice(0, 3).map((d) => d.serial);
  assert.strictEqual(ws.length, 3);
  const p = app.call('previewBulk', 'unassign', '', ws.join(' ')).value;
  assert.deepStrictEqual(p.ouLines.length, 1);
  assert.match(p.ouLines[0], /^Move these 3 devices' Active Directory OUs by hand: spare at NPS \(FX/);
  const r = app.call('runBulk', 'unassign', '', ws.join(' '), {}).value;
  assert.match(r.message, /Move these 3 devices' Active Directory OUs by hand: spare at NPS/);
});

test('Import device assignments: an unassign says the OU line on its row, and the run moves the Chromebook in the same transaction; Undo moves it back', () => {
  const app = fresh();
  app.as(ADMIN);
  const nps = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'assigned' && app.g.getDevice(d.serial) && d.person);
  const nes = app.cb((d) => d.school === 'NES' && d.role === 'assigned' && d.person);
  const was = { nps: app.ou(nps.serial), nes: app.ou(nes.serial) };
  const csv = 'Action,Serial\nunassign,' + nps.serial + '\nunassign,' + nes.serial + '\n';
  const p = app.call('previewImport', csv, 'assignments', {}).value;
  assert.strictEqual(p.ok, true, p.message);
  assert.deepStrictEqual(p.rows.map((r) => r.ou || ''), ['', 'OU not moved: no spare OU set for NES']);
  const r = app.call('runImport', csv, 'assignments', {}, '', { google: true }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.ou(nps.serial), SPARES);
  assert.strictEqual(app.ou(nes.serial), was.nes, 'no NES Spare OU: left alone');
  assert.match(r.message, /OU not moved: no spare OU set for NES\./);
  assert.strictEqual(ouRows(app, r.txId).length, 1, 'one move, in the import\'s own transaction');
  assert.strictEqual(app.call('undoTransaction', r.txId, '').value.ok, true);
  assert.strictEqual(app.ou(nps.serial), was.nps);
});
