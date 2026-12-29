// T69 (ADR-0005 rules 66, 51, 38, 62 and 5-9 and 17): a new staff laptop is added and assigned in one step;
// Assign for staff asks what happens to their other device; a staff Chromebook in a student or Spare OU
// with the staff OU blank is left alone and says so; the history of an Add says "Added".
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';
const STAFF = 'tstallard@nssk12.org';   // NPS staff, no device
const TWO = 'hschmitz@nssk12.org';      // NES staff with FXQCN50 and FXP801M

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.audit = () => app.call('auditList', '').value;
  app.tx = (id) => app.rows('Log').filter((l) => l.txId === id);
  return app;
}
const find = (list, id) => list.findings.find((f) => f.id === id);
// A Windows laptop PDQ lists that the record does not have, named for a teacher.
function pdqLaptop(app, serial, host, lastUser) {
  app.ctx.Store.commit({ appends: [{ tab: 'PDQ_Copy', record: { serial, hostname: host, model: 'Latitude 5440', lastUser: lastUser || '', lastSeen: '2026-12-08T12:00:00Z', mac: '', localUser: '', dupes: '', copied: '2026-12-09T05:00:00Z', chassis: 'Notebook' } }] });
}

// --- Assign for staff asks about their other device ------------------------------------------

test('Assign to staff with "others: staffLoaner" turns their other devices into staff loaners; "spare" makes spares', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.school === 'NES' && d.role === 'spare' && !d.person);
  const before = app.rows('Devices').filter((d) => d.person === TWO).map((d) => d.serial).sort();
  assert.strictEqual(before.length, 2);
  const r = app.call('assignDevice', spare.serial, TWO, { others: 'staffLoaner' }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev(spare.serial).person, TWO);
  before.forEach((s) => { assert.strictEqual(app.dev(s).role, 'staff loaner'); assert.strictEqual(app.dev(s).person, ''); });
  assert.strictEqual(app.rows('Devices').filter((d) => d.person === TWO).length, 1, 'rule 4: one assigned device is left');
  const undo = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(undo.ok, true, JSON.stringify(undo));
  assert.deepStrictEqual(app.rows('Devices').filter((d) => d.person === TWO).map((d) => d.serial).sort(), before, 'one Undo gives both back (rule 17)');
});

test('"others: staffLoaner" is for staff only', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person);
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && app.rows('Devices').some((d) => d.person === p.email));
  const r = app.call('assignDevice', spare.serial, kid.email, { others: 'staffLoaner' });
  assert.ok(r.error || r.value.ok === false);
  assert.strictEqual(app.dev(spare.serial).person, '');
});

// --- Add (and assign) in one step; history says "Added" ------------------------------------------

const rec = (o) => Object.assign({ serial: 'FXT69L01', school: 'NPS', model: 'Latitude 5440' }, o);

test('Add with a person adds the device already assigned to them, in one transaction', () => {
  const app = fresh();
  const r = app.call('addDevice', rec({ role: 'assigned', person: STAFF })).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const d = app.dev('FXT69L01');
  assert.deepStrictEqual([d.person, d.role, d.number, d.school], [STAFF, 'assigned', '', 'NPS']);
  assert.strictEqual(app.tx(r.txId).filter((l) => l.system === 'Record' && l.field === 'person').length, 1);
});

test('Add without a person still refuses the role "assigned" (rule 4 stands: pick a role)', () => {
  const app = fresh();
  const r = app.call('addDevice', rec({ role: 'assigned' }));
  assert.match(r.error || r.value.message, /role/i);
  assert.ok(!app.dev('FXT69L01'));
});

test('Add and assign asks the assign questions: suspended account, student at another school; nothing is written while one is open', () => {
  const app = fresh();
  let r = app.call('addDevice', rec({ role: 'assigned', person: 'efittipaldi31@nssk12.org' })).value;
  assert.ok(r.suspended, JSON.stringify(r));
  assert.ok(!app.dev('FXT69L01'));
  r = app.call('addDevice', rec({ role: 'assigned', person: 'efittipaldi31@nssk12.org' }), { suspendedOk: true }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  r = app.call('addDevice', rec({ serial: 'FXT69L02', role: 'assigned', person: 'asutil39@nssk12.org' })).value;
  assert.ok(r.school && r.school.from === 'NPS' && r.school.to === 'NES', JSON.stringify(r));
  assert.ok(!app.dev('FXT69L02'));
  r = app.call('addDevice', rec({ serial: 'FXT69L02', role: 'assigned', person: 'asutil39@nssk12.org' }), { schoolMove: 'move' }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev('FXT69L02').school, 'NES');
});

test('Add and assign to someone not in the user list is refused (rule 5)', () => {
  const app = fresh();
  const r = app.call('addDevice', rec({ role: 'assigned', person: 'ghost@nssk12.org' }), { suspendedOk: true, schoolMove: 'move' });
  assert.ok(r.error || r.value.ok === false);
  assert.ok(!app.dev('FXT69L01'));
});

test('Add and assign takes the person\'s other devices through the same old-laptop question (rule 66)', () => {
  const app = fresh();
  const before = app.rows('Devices').filter((d) => d.person === TWO).map((d) => d.serial);
  const r = app.call('addDevice', rec({ school: 'NES', role: 'assigned', person: TWO }), { others: 'staffLoaner' }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  before.forEach((s) => assert.strictEqual(app.dev(s).role, 'staff loaner'));
  const undo = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(undo.ok, true, JSON.stringify(undo));
  assert.ok(!app.dev('FXT69L01'), 'the added device goes');
  before.forEach((s) => assert.strictEqual(app.dev(s).person, TWO, 'Undo gives the old devices back'));
});

test('a deleted serial is never added, with or without a person (rules 7, 8)', () => {
  const app = fresh();
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'spare' && !x.person);
  assert.strictEqual(app.call('deleteDevice', d.serial, 'lost: gone', {}).value.ok, true);
  const r = app.call('addDevice', rec({ serial: d.serial, role: 'assigned', person: STAFF })).value;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.deleted, d.serial);
  assert.ok(!app.dev(d.serial));
});

test('the Google Admin history of an Added device says "Added", not "Now spare"', () => {
  const app = fresh();
  const r = app.call('addDevice', { serial: 'FXJ4NP1', school: 'NPS', role: 'spare', model: 'Chromebook' }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const notes = app.g.getDevice('FXJ4NP1').notes || '';
  assert.match(notes, /\d\d\/\d\d Added, Stella/);
  assert.doesNotMatch(notes, /Now spare/);
  // Add and assign: "Added and assigned to <name>"
  const r2 = app.call('addDevice', rec({ role: 'assigned', person: STAFF })).value;
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(app.ctx.Plan.phrase('Add device', [{ field: 'person', old: '', 'new': STAFF }, { field: 'role', old: '', 'new': 'assigned' }], { [STAFF]: { firstName: 'Tina', lastName: 'Stallard', role: 'staff' } }, true), 'Added and assigned to Tina Stallard (Staff)');
});

// --- the PDQ-not-in-the-record finding offers "Add and assign to <teacher>" ---------------------------

test('a PDQ laptop named for one staff member offers "Add and assign to <teacher>" first, and the fix does both in one step', () => {
  const app = fresh();
  pdqLaptop(app, 'FXT69P01', 'NPS-STALLARD14', 'tstallard');
  const f = find(app.audit(), 'pdqMissing:FXT69P01');
  assert.ok(f, 'the finding');
  assert.match(f.fixes[0].label, /^Add and assign to Tina Stallard$|^Add and assign to .* Stallard$/);
  assert.strictEqual(f.fixes[0].fn, 'addDevice');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(f.fixes[0].args[0])), { serial: 'FXT69P01', school: 'NPS', model: 'Latitude 5440', role: 'assigned', person: STAFF });
  assert.match(f.fixes[1].label, /^Add FXT69P01 as/, 'the plain Add stays');
  const r = app.call(f.fixes[0].fn, ...f.fixes[0].args).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev('FXT69P01').person, app.dev('FXT69P01').role], [STAFF, 'assigned']);
  assert.ok(!find(app.audit(), 'pdqMissing:FXT69P01'), 'the finding is gone');
});

test('no "Add and assign" when two staff share the surname, when nobody matches, or when the teacher is suspended', () => {
  const app = fresh();
  pdqLaptop(app, 'FXT69P02', 'NPS-STALLARD14');
  pdqLaptop(app, 'FXT69P03', 'NPS-NOBODYHERE1');
  const S = app.ctx.Store;
  const base = S.read('People').find((p) => p.email === STAFF);
  S.commit({ appends: [{ tab: 'People', record: Object.assign({}, base, { email: 'jstallard@nssk12.org', firstName: 'Jo', secondId: '' }) }] });
  let a = app.audit();
  assert.ok(!find(a, 'pdqMissing:FXT69P02').fixes.some((x) => /Add and assign/.test(x.label)), 'two Stallards');
  assert.ok(!find(a, 'pdqMissing:FXT69P03').fixes.some((x) => /Add and assign/.test(x.label)), 'no match');
  const both = S.read('People').filter((p) => /stallard@/.test(p.email));
  S.commit({ updates: [{ tab: 'People', row: both[1]._row, record: Object.assign({}, both[1], { suspended: 'yes' }) }] });
  a = app.audit();
  assert.match(find(a, 'pdqMissing:FXT69P02').fixes[0].label, /^Add and assign to/, 'the suspended Stallard does not count');
  S.commit({ updates: [{ tab: 'People', row: both[0]._row, record: Object.assign({}, both[0], { suspended: 'yes' }) }] });
  assert.ok(!find(app.audit(), 'pdqMissing:FXT69P02').fixes.some((x) => /Add and assign/.test(x.label)), 'both suspended: nobody to give it to');
});

// --- a staff Chromebook in a student or Spare OU, with the staff OU blank -------------------------

function withSchools() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.schools();
  app.as(TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.audit = () => app.call('auditList', '').value;
  app.spareCb = (school) => app.rows('Devices').find((d) => d.school === school && d.role === 'spare' && !d.person && app.g.getDevice(d.serial));
  return app;
}

test('assigning a Chromebook that sits in Spares to staff at a school with no staff OU leaves the OU alone and says so', () => {
  const app = withSchools();
  const d = app.spareCb('NPS');
  assert.strictEqual(app.g.getDevice(d.serial).orgUnitPath, '/NPS/Students/Spares');
  const r = app.call('assignDevice', d.serial, STAFF, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.match(r.message, /OU left alone: it is in Spares, move it by hand\./);
  assert.strictEqual(app.g.getDevice(d.serial).orgUnitPath, '/NPS/Students/Spares', 'not moved');
  assert.strictEqual(r.devices[0].ou.kind, 'staffou');
});

test('a school with a staff OU moves the staff Chromebook there, with no note', () => {
  const app = withSchools();
  const d = app.spareCb('NES');
  const r = app.call('assignDevice', d.serial, 'lmekies@nssk12.org', {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.g.getDevice(d.serial).orgUnitPath, '/NES/Faculty');
  assert.doesNotMatch(r.message, /OU left alone/);
});

test('a student\'s Assign never says "OU left alone" (the student OU follows the class year)', () => {
  const app = withSchools();
  const d = app.spareCb('NPS');
  const r = app.call('assignDevice', d.serial, 'mchilton33@nssk12.org', {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.doesNotMatch(r.message, /OU left alone/);
});

test('Audit raises an `ou` Check for a staff Chromebook that sits in Spares or a student OU while the staff OU is blank, and not otherwise', () => {
  const app = withSchools();
  const d = app.spareCb('NPS');
  app.call('assignDevice', d.serial, STAFF, {});
  runCopies(app, ['gadminDevices']);
  const f = find(app.audit(), 'ou:' + d.serial);
  assert.ok(f, 'the finding');
  assert.strictEqual(f.level, 'check');
  assert.match(f.text, /Spares/);
  assert.match(f.text, /the staff OU for NPS is blank/);
  assert.deepStrictEqual(f.fixes, [], 'nothing the tool can do: by hand');
  // moved by hand into any other OU: the finding goes
  assert.strictEqual(app.g.moveDevices([d.serial], '/NES/Faculty')[0].result, 'done');
  runCopies(app, ['gadminDevices']);
  assert.ok(!find(app.audit(), 'ou:' + d.serial), 'gone once it is somewhere else');
});
