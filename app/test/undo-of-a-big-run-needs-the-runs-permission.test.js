// ADR-0005 rule 89 (jbromberg, 2026-12-22): any technician may undo a single-device or Search change at any age; undoing a Bulk, summer
// or Import run, or a batch fix, needs what the run needed (an admin, or the technician whose batch-fix box covers the move), and the
// refusal says which. One device of a big run can still be undone alone from its own page.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';   // Andrea Stella, NPS technician (boxes: in my schools, move between schools)
const find = (list, id) => list.findings.find((f) => f.id === id);

function bulkRun() {
  const app = makeApp({ as: ADMIN });
  const rooms = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'lab station').slice(0, 3).map((d) => d.serial);
  const r = app.call('runBulk', 'room', 'Room 77', rooms.join('\n')).value;
  assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
  return { app, rooms, r };
}
const roomOf = (app, s) => app.rows('Devices').find((d) => d.serial === s).room;

test('a Bulk run: a technician who is not an admin is refused, the message says an admin is needed, and nothing changes', () => {
  const { app, rooms, r } = bulkRun();
  app.as(TECH);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.strictEqual(u.ok, false);
  assert.match(u.message, /Undoing a bulk action needs an admin, because running it did/);
  assert.match(u.message, /Nothing was undone/);
  rooms.forEach((s) => assert.strictEqual(roomOf(app, s), 'Room 77'));
  assert.ok(!app.rows('Log').some((l) => /^Undo/.test(l.action)), 'nothing was logged');
});

test('a Bulk run: the preview says the same and offers no Undo button (blocked); an admin\'s preview does not', () => {
  const { app, r } = bulkRun();
  app.as(TECH);
  const p = app.call('undoPreview', r.txId, '').value;
  assert.match(p.blocked, /needs an admin/);
  app.as(ADMIN);
  assert.strictEqual(app.call('undoPreview', r.txId, '').value.blocked, '');
});

test('a Bulk run: an admin undoes it; a technician undoes one device of it alone from its own page', () => {
  const { app, rooms, r } = bulkRun();
  app.as(TECH);
  const one = app.call('undoTransaction', r.txId, rooms[0], {}).value;
  assert.strictEqual(one.ok, true, JSON.stringify(one));
  assert.notStrictEqual(roomOf(app, rooms[0]), 'Room 77');
  assert.strictEqual(roomOf(app, rooms[1]), 'Room 77', 'only that device went back');
  app.as(ADMIN);
  const all = app.call('undoTransaction', r.txId, '', {}).value;
  assert.strictEqual(all.ok, true, JSON.stringify(all));
  rooms.forEach((s) => assert.notStrictEqual(roomOf(app, s), 'Room 77'));
});

test('a single-device change is undone by any technician at any age, whoever made it', () => {
  const app = makeApp({ as: ADMIN });
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'lab station'); // an assigned device has no room
  const r = app.call('editDevice', d.serial, { room: 'Room 5' }).value;
  assert.ok(r.ok);
  clock += 400 * 86400000; // more than a year later
  app.as(TECH);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.strictEqual(roomOf(app, d.serial), d.room);
});

test('an Undo of an Undo of a Bulk run needs an admin too', () => {
  const { app, r } = bulkRun();
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.ok(u.ok);
  app.as(TECH);
  const again = app.call('undoTransaction', u.txId, '', {}).value;
  assert.strictEqual(again.ok, false);
  assert.match(again.message, /needs an admin/);
});

test('Import and a summer step name the same need (an admin); an ordinary action and Search changes name none', () => {
  const app = makeApp({ as: TECH });
  const tech = { email: TECH, admin: false, homeSchools: ['NPS'], batch: ['mine', 'move'] };
  const perm = (action) => app.ctx.Actions.undoPermission_(tech, action, [], '');
  assert.match(perm('Import assignments'), /Undoing an import needs an admin/);
  assert.match(perm('Summer: Advance grades'), /Undoing a summer rollover step needs an admin/);
  assert.match(perm('Summer: Devices of the leaving classes become spares (run 1 of 2)'), /needs an admin/);
  assert.match(perm('Bulk: Delete (run 2 of 3)'), /needs an admin/);
  ['Assign', 'Unassign', 'Swap', 'Delete', 'Undelete', 'Add device', 'Edit', 'Write records to Google Admin', 'Seen on the shelf'].forEach((a) => assert.strictEqual(perm(a), '', a));
  assert.strictEqual(app.ctx.Actions.undoPermission_(Object.assign({}, tech, { admin: true }), 'Bulk: Delete', [], ''), '', 'an admin may');
});

test('an Import run by an admin cannot be undone by a technician; the admin can', () => {
  const app = makeApp({ as: ADMIN });
  const csv = 'Service Tag,Model,School,Role,Room\n5CDRULE1,Dell 3120,NPS,spare,101';
  const r = app.call('runImport', csv, 'devices', {}).value;
  assert.ok(r.ok, r.message);
  app.as(TECH);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.strictEqual(u.ok, false);
  assert.match(u.message, /Undoing an import needs an admin/);
  assert.ok(app.rows('Devices').some((d) => d.serial === '5CDRULE1'));
  app.as(ADMIN);
  assert.ok(app.call('undoTransaction', r.txId, '', {}).value.ok);
});

// --- a batch fix: an admin, or the technician whose box covers the move ----------------------------

function batch() {
  const app = runCopies(makeApp({ as: ADMIN }));
  const S = app.ctx.Store;
  const people = Object.fromEntries(S.read('People').map((p) => [p.email, p]));
  const byYear = {};
  S.read('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && people[d.person] && /^\/NPS\/Students\/\d{4}$/.test(people[d.person].orgUnit)).forEach((d) => {
    const cy = people[d.person].orgUnit.slice(-4);
    (byYear[cy] = byYear[cy] || []).push(d);
  });
  const cy = Object.keys(byYear).find((k) => byYear[k].length >= 3);
  const picked = byYear[cy].slice(0, 3);
  picked.forEach((d) => S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, { school: 'NES' }) }] }));
  app.call('saveAuditFlags', [{ id: 'batchSchool', n: 3 }]);
  const id = 'batchSchool:' + cy + ':NES:NPS';
  assert.ok(find(app.call('auditList', '').value, id), 'the batch finding is there');
  const r = app.call('batchFix', id, {}).value;
  assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
  return { app, picked, r };
}
const school = (app, s) => app.rows('Devices').find((d) => d.serial === s).school;

test('a batch fix is named for itself in the Log, and a technician with the move box ticked for it (the default) may undo it', () => {
  const { app, picked, r } = batch();
  assert.ok(app.rows('Log').filter((l) => l.txId === r.txId).every((l) => /^Batch fix: Change school$/.test(l.action)));
  app.as(TECH); // home school NPS, "Move between schools" ticked: NES -> NPS enters NPS
  assert.strictEqual(app.call('undoPreview', r.txId, '').value.blocked, '');
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  picked.forEach((d) => assert.strictEqual(school(app, d.serial), 'NES'));
});

test('a batch fix: a technician without the box that covers the move is refused, and the message names the box', () => {
  const { app, picked, r } = batch();
  app.as(ADMIN);
  app.call('saveTech', TECH, 'tech', 'NPS', 'mine'); // In my schools alone covers no move
  app.as(TECH);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.strictEqual(u.ok, false);
  assert.match(u.message, /same permission as running it/);
  assert.match(u.message, /Move between schools/);
  assert.match(u.message, /Anywhere in the district/);
  picked.forEach((d) => assert.strictEqual(school(app, d.serial), 'NPS'), 'nothing was undone');
  // a technician whose home school is neither end of the move is refused with the default boxes too
  app.as(ADMIN);
  app.call('saveTech', TECH, 'tech', 'NHS');
  app.as(TECH);
  assert.strictEqual(app.call('undoTransaction', r.txId, '', {}).value.ok, false);
  // "Anywhere in the district" covers it; so does an admin
  app.as(ADMIN);
  app.call('saveTech', TECH, 'tech', 'NHS', 'district');
  app.as(TECH);
  assert.strictEqual(app.call('undoTransaction', r.txId, '', {}).value.ok, true);
});

test('a batch fix: one device of it can be undone alone by any technician', () => {
  const { app, picked, r } = batch();
  app.as(ADMIN);
  app.call('saveTech', TECH, 'tech', 'NPS', 'none');
  app.as(TECH);
  const u = app.call('undoTransaction', r.txId, picked[0].serial, {}).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.strictEqual(school(app, picked[0].serial), 'NES');
  assert.strictEqual(school(app, picked[1].serial), 'NPS');
});
