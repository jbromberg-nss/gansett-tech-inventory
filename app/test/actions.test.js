// A technician's changes: one transaction each, record and Log together, then
// GAdmin per device with its result; undo; the writes switch; deleting.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin
const WHEN = '2026-12-09T15:00:00.000Z';

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  let clock = Date.parse(WHEN);
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 1000; };
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.tx = (id) => app.rows('Log').filter((l) => l.txId === id);
  return app;
}

// Two NPS students with assigned Chromebooks in different class years.
function twoStudents(app) {
  const people = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  const cbs = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person &&
    people[d.person] && people[d.person].role === 'student' && !people[d.person].transition && app.g.getDevice(d.serial) &&
    app.rows('Devices').filter((x) => x.person === d.person).length === 1);
  const a = cbs[0];
  const b = cbs.find((d) => people[d.person].grade !== people[a.person].grade);
  return { a, b, pa: people[a.person], pb: people[b.person] };
}

test('assign: the device becomes the user\'s, GAdmin gets the copies and a history line', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS' && app.g.getDevice(d.serial));
  const r = app.call('assignDevice', spare.serial, 'aalbon34@nssk12.org', { seen: { [spare.serial]: spare.updated } }).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.devices[0].gadmin, 'done');
  const d = app.dev(spare.serial);
  assert.deepStrictEqual([d.person, d.role, d.number, d.updated], ['aalbon34@nssk12.org', 'assigned', '', WHEN]);
  const g = app.g.getDevice(spare.serial);
  assert.strictEqual(g.annotatedUser, 'Alexander Albon (5) 999850 aalbon34@nssk12.org');
  assert.strictEqual(g.annotatedLocation, 'NPS (5th)');
  assert.strictEqual(g.orgUnitPath, '/NPS/Students/2034');
  assert.match(g.notes, /^--- history ---\n12\/09 Assigned Alexander Albon \(5\)(; .*)?, Stella$/);
  const log = app.tx(r.txId);
  assert.ok(log.some((l) => l.system === 'Record' && l.field === 'person' && l['new'] === 'aalbon34@nssk12.org'));
  assert.ok(log.some((l) => l.system === 'GAdmin' && l.field === 'orgUnitPath' && l.result === 'done'));
  assert.ok(log.every((l) => l.action === 'Assign' && l.tech === TECH));
});

test('unassign: an assigned device becomes a spare and GAdmin\'s annotated user is emptied', () => {
  const app = fresh();
  app.call('unassignDevice', 'FXVM0SD');
  const d = app.dev('FXVM0SD');
  assert.deepStrictEqual([d.person, d.role], ['', 'spare']);
  const g = app.g.getDevice('FXVM0SD');
  assert.strictEqual(g.annotatedUser, undefined);
  assert.strictEqual(g.annotatedLocation, 'NPS (Spare)');
  assert.strictEqual(g.orgUnitPath, '/NPS/Students/2034'); // no spare OU rule yet (T14): the OU stays
  assert.match(app.call('unassignDevice', 'FXVM0SD').value.message, /has no assigned user/);
});

test('simple swap: two devices trade users; each moves to its new user\'s class-year OU', () => {
  const app = fresh();
  const { a, b, pa, pb } = twoStudents(app);
  const r = app.call('swapDevices', a.serial, b.serial).value;
  assert.strictEqual(r.ok, true, r.message);
  assert.strictEqual(app.dev(a.serial).person, pb.email);
  assert.strictEqual(app.dev(b.serial).person, pa.email);
  const ga = app.g.getDevice(a.serial);
  assert.ok(ga.annotatedUser.endsWith(pb.email));
  assert.strictEqual(ga.orgUnitPath, '/NPS/Students/20' + pb.email.match(/(\d\d)@/)[1]);
  assert.strictEqual(app.tx(r.txId).filter((l) => l.system === 'Record' && l.field === 'person').length, 2);
});

test('swap out: the user gets another device, the old one becomes a spare; trade gives it to the other user', () => {
  const app = fresh();
  const { a, b, pa, pb } = twoStudents(app);
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS');
  app.call('swapOut', pa.email, a.serial, spare.serial);
  assert.strictEqual(app.dev(spare.serial).person, pa.email);
  assert.deepStrictEqual([app.dev(a.serial).person, app.dev(a.serial).role], ['', 'spare']);
  app.call('swapOut', pa.email, spare.serial, b.serial, { trade: true });
  assert.strictEqual(app.dev(b.serial).person, pa.email);
  assert.strictEqual(app.dev(spare.serial).person, pb.email);
});

test('a device changed since the technician looked is refused, naming who changed it', () => {
  const app = fresh();
  const seen = { FXVM0SD: app.dev('FXVM0SD').updated };
  app.as(ADMIN).call('setDeviceNotes', 'FXVM0SD', 'Sticky key');
  app.tick();
  const r = app.as(TECH).call('unassignDevice', 'FXVM0SD', { seen }).value;
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual([r.stale[0].serial, r.stale[0].by, r.stale[0].action], ['FXVM0SD', ADMIN, 'Edit device notes']);
  assert.strictEqual(app.dev('FXVM0SD').person, 'aalbon34@nssk12.org');
});

test('number: the role\'s prefix, a taken number names its device, and a number move frees it', () => {
  const app = fresh();
  const loaners = app.rows('Devices').filter((d) => d.role === 'library loaner' && d.school === 'NPS' && /^L\d+$/.test(d.number));
  const [x, y] = loaners;
  const r = app.call('setNumber', x.serial, y.number.slice(1)).value;
  assert.deepStrictEqual(r.taken, { number: y.number, serial: y.serial });
  const moved = app.call('setNumber', x.serial, y.number, { move: true }).value;
  assert.strictEqual(moved.ok, true);
  assert.strictEqual(app.dev(x.serial).number, y.number);
  assert.strictEqual(app.dev(y.serial).number, '');
  const free = app.ctx.Plan.nextFreeNumber('library loaner', 'NPS', app.rows('Devices'));
  assert.match(free, /^L\d+$/);
  assert.ok(!app.rows('Devices').some((d) => d.school === 'NPS' && d.number === free));
});

test('role change: a loaner gets the next free number; a non-assigned role has no user', () => {
  const app = fresh();
  const r = app.call('setRole', 'FXVM0SD', 'library loaner', '').value;
  assert.strictEqual(r.ok, true, r.message);
  const d = app.dev('FXVM0SD');
  assert.strictEqual(d.person, '');
  assert.match(d.number, /^L\d+$/);
  assert.strictEqual(app.g.getDevice('FXVM0SD').annotatedAssetId, d.number);
  assert.match(app.call('setRole', 'FXVM0SD', 'assigned').value.message, /Assign a user/);
  assert.match(app.call('setRole', 'FXVM0SD', 'toaster').error, /Unknown device role/);
});

test('delete: into Deleted_Devices and deprovisioned; broken under warranty warns first; undelete brings it back as a bare spare', () => {
  const app = fresh();
  app.call('editDevice', 'FXVM0SD', { warrantyEnd: '2027-06-30' });
  const warn = app.call('deleteDevice', 'FXVM0SD', 'broken').value;
  assert.deepStrictEqual([warn.ok, warn.warranty], [false, '2027-06-30']);
  const r = app.call('deleteDevice', 'FXVM0SD', 'broken', { warrantyOk: true }).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(app.dev('FXVM0SD'), undefined);
  const a = app.rows('Deleted_Devices').find((x) => x.serial === 'FXVM0SD');
  assert.deepStrictEqual([a.reason, a.person, a.txId], ['broken', '', r.txId]); // no user of its own (T49)
  assert.ok(a.lastKnown.startsWith('Last had: user aalbon34@nssk12.org'), a.lastKnown);
  assert.strictEqual(app.g.getDevice('FXVM0SD').status, 'DEPROVISIONED');
  const page = app.call('devicePage', 'FXVM0SD').value;
  assert.strictEqual(page.inInventory, false);
  assert.strictEqual(page.deleted.reason, 'broken');
  assert.strictEqual(app.call('undeleteDevice', 'FXVM0SD').value.ok, true);
  assert.deepStrictEqual([app.dev('FXVM0SD').person, app.dev('FXVM0SD').role], ['', 'spare']); // back bare (T49)
  assert.strictEqual(app.rows('Deleted_Devices').length, 0);
  assert.strictEqual(app.g.getDevice('FXVM0SD').status, 'DEPROVISIONED'); // re-enrolls nothing
});

test('add a device by hand; a serial in the Archive must be undeleted instead', () => {
  const app = fresh();
  const r = app.call('addDevice', { serial: 'fxpanel01', school: 'NPS', role: 'equipment', room: '104', model: 'Promethean ActivPanel 9' }).value;
  assert.strictEqual(r.ok, true, r.message);
  assert.strictEqual(r.devices[0].gadmin, 'none');
  assert.deepStrictEqual([app.dev('FXPANEL01').room, app.dev('FXPANEL01').model], ['104', 'Promethean ActivPanel 9']);
  app.call('deleteDevice', 'FXPANEL01', 'e-waste');
  assert.match(app.call('addDevice', { serial: 'FXPANEL01', school: 'NPS', role: 'equipment' }).value.message, /undelete it/);
});

test('undo puts the record back, GAdmin follows, and it is a transaction of its own', () => {
  const app = fresh();
  const { a, b, pa, pb } = twoStudents(app);
  const before = app.g.getDevice(a.serial).annotatedUser;
  const s = app.call('swapDevices', a.serial, b.serial).value;
  app.tick();
  const pre = app.call('undoPreview', s.txId).value;
  assert.strictEqual(pre.devices.length, 2);
  assert.deepStrictEqual(pre.devices[0].back.map((x) => x.field), ['person']);
  const u = app.call('undoTransaction', s.txId).value;
  assert.strictEqual(u.ok, true);
  assert.notStrictEqual(u.txId, s.txId);
  assert.strictEqual(app.dev(a.serial).person, pa.email);
  assert.strictEqual(app.dev(b.serial).person, pb.email);
  assert.ok(app.g.getDevice(a.serial).annotatedUser.endsWith(pa.email));
  assert.ok(before === undefined || app.g.getDevice(a.serial).annotatedUser !== '');
  assert.match(app.g.getDevice(a.serial).notes, /Undo: Assigned/);
  assert.ok(app.tx(u.txId).every((l) => l.action === 'Undo Swap'));
});

test('undo skips a field changed since and says who changed it; knock-on offers to unassign', () => {
  const app = fresh();
  const { a, b, pa } = twoStudents(app);
  const s = app.call('unassignDevice', a.serial).value; // pa loses a
  app.tick();
  app.as(ADMIN).call('assignDevice', b.serial, pa.email); // pa now has b
  app.tick();
  const pre = app.as(TECH).call('undoPreview', s.txId).value;
  const item = pre.devices[0];
  assert.deepStrictEqual(item.back.map((x) => x.field), ['person', 'role']);
  assert.deepStrictEqual(item.skipped, []);
  assert.strictEqual(pre.knockOns.length, 1);
  assert.strictEqual(pre.knockOns[0].serial, b.serial);
  app.call('undoTransaction', s.txId, '', { alsoUnassign: [b.serial] });
  assert.strictEqual(app.dev(a.serial).person, pa.email);
  assert.strictEqual(app.dev(b.serial).person, '');
});

test('undo of a field someone changed since leaves it alone', () => {
  const app = fresh();
  const s = app.call('editDevice', 'FXVM0SD', { notes: 'first' }).value; // notes: an assigned device has no room
  app.tick();
  app.as(ADMIN).call('editDevice', 'FXVM0SD', { notes: 'second' });
  app.tick();
  const pre = app.as(TECH).call('undoPreview', s.txId).value;
  assert.deepStrictEqual(pre.devices[0].skipped.map((x) => [x.field, x.now, x.by]), [['notes', 'second', ADMIN]]);
  assert.match(app.call('undoTransaction', s.txId).value.message, /Nothing to undo/);
  assert.strictEqual(app.dev('FXVM0SD').notes, 'second');
});

test('GAdmin refusing or timing out: the record is saved, the Log says refused or unknown, the message says check it', () => {
  const app = fresh();
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const r = app.call('editDevice', 'FXVM0SD', { notes: 'x' }).value;
  assert.strictEqual(r.devices[0].gadmin, 'refused');
  assert.match(r.message, /Google Admin refused FXVM0SD/);
  assert.strictEqual(app.dev('FXVM0SD').notes, 'x');
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 'timeout', times: 1 });
  const t = app.call('editDevice', 'FXVM0SD', { notes: 'y' }).value;
  assert.strictEqual(t.devices[0].gadmin, 'unknown');
  assert.ok(app.tx(t.txId).some((l) => l.system === 'GAdmin' && l.result === 'unknown'));
});

test('a Windows device has no GAdmin half', () => {
  const app = runCopies(fresh()); // PDQ's copy says it is a Windows device: nothing is queued for Google Admin
  const r = app.call('editDevice', 'FXAQMQL', { notes: '210' }).value;
  assert.strictEqual(r.devices[0].gadmin, 'none');
  assert.ok(app.tx(r.txId).every((l) => l.system === 'Record'));
});

test('writes off: changes go to the record and Log, GAdmin waits; catch-up writes every waiting device', () => {
  const app = fresh(ADMIN);
  assert.match(app.call('setGAdminWrites', false, '').error, /Say why/);
  app.call('setGAdminWrites', false, 'Google outage');
  const r = app.call('unassignDevice', 'FXVM0SD').value;
  assert.match(r.message, /Google Admin waits: writes are off\./);
  assert.strictEqual(app.g.getDevice('FXVM0SD').annotatedUser, 'astella@nssk12.org'); // untouched
  assert.strictEqual(app.rows('Waiting').length, 1);
  const st = app.call('status').value;
  assert.deepStrictEqual([st.writes.on, st.writes.why, st.writes.by, st.waiting], [false, 'Google outage', ADMIN, 1]);
  assert.match(app.call('catchUpGAdmin').error, /Turn Google Admin writes on first/);
  app.call('setGAdminWrites', true);
  const c = app.call('catchUpGAdmin').value;
  assert.deepStrictEqual([c.done, c.left], [1, 0]);
  assert.strictEqual(app.g.getDevice('FXVM0SD').annotatedUser, undefined);
  assert.strictEqual(app.g.getDevice('FXVM0SD').annotatedLocation, 'NPS (Spare)');
  assert.ok(app.rows('Log').some((l) => l.action === 'Google Admin writes off' && l['new'] === 'off: Google outage'));
});

test('GAdmin notes keep the device notes on top and the newest history within 500 characters', () => {
  const { Plan } = fresh().ctx;
  const lines = Array.from({ length: 40 }, (_, i) => '12/' + String(i).padStart(2, '0') + ' Assigned Someone Long-Named (6), Stella');
  const n = Plan.notesWithHistory('Cracked hinge', lines);
  assert.ok(n.length <= 500);
  assert.ok(n.startsWith('Cracked hinge\n\n--- history ---\n12/00 '));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(Plan.parseHistory(n).slice(0, 2))), lines.slice(0, 2));
  assert.strictEqual(Plan.deviceNotesPart(n), 'Cracked hinge');
  const big = Plan.notesWithHistory('n'.repeat(600), ['12/09 Assigned X, Stella']);
  assert.ok(big.length <= 500 && big.endsWith('12/09 Assigned X, Stella'));
});

test('technicians: add, change, keep one admin, never remove yourself', () => {
  const app = fresh(ADMIN);
  assert.strictEqual(app.call('saveTech', 'cwolff@nssk12.org', 'tech', 'NHS NPS').value.ok, true);
  assert.deepStrictEqual(app.call('listTechs').value.find((t) => t.email === 'cwolff@nssk12.org'), { email: 'cwolff@nssk12.org', role: 'tech', homeSchools: 'NHS NPS', batch: ['mine', 'move'] });
  assert.match(app.call('saveTech', 'mchilton33@nssk12.org', 'tech', 'NPS').error, /student account/);
  assert.match(app.call('removeTech', ADMIN).error, /Another admin/);
  assert.strictEqual(app.call('removeTech', 'cwolff@nssk12.org').value.ok, true);
  assert.ok(!app.call('listTechs').value.some((t) => t.email === 'cwolff@nssk12.org'));
});
