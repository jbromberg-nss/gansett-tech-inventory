// Room lists (Rooms.js, owner request 2026-12-28): where a technician sets a room, a school that has a list takes only a room from it; a school
// with no list keeps free text exactly as before; a device that already holds a room the list does not have keeps it (nothing is rewritten).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

const fresh = () => makeApp({ as: ADMIN });
const device = (app, serial) => app.rows('Devices').find((d) => d.serial === serial);
const serialsAt = (app, school, role) => app.rows('Devices').filter((d) => d.school === school && d.role === role).map((d) => d.serial);
const list = (app, school, rooms) => { const r = app.call('saveRooms', school, { add: rooms }); assert.ok(r.value && r.value.ok, JSON.stringify(r)); return r.value; };

test('a school with no list keeps free text: any room is accepted as typed', () => {
  const app = fresh();
  const [k] = serialsAt(app, 'NPS', 'kiosk');
  const r = app.call('editDevice', k, { room: 'Mr Hamilton back corner' });
  assert.ok(r.value.ok, JSON.stringify(r));
  assert.strictEqual(device(app, k).room, 'Mr Hamilton back corner');
  assert.deepStrictEqual(plain(app.call('roomLists').value), {});
});

test('a room not on the school list is refused, says an admin can add it, and carries the list for the page', () => {
  const app = fresh();
  list(app, 'NPS', ['Room 101', 'Room 102']);
  const [k] = serialsAt(app, 'NPS', 'kiosk');
  const r = app.call('editDevice', k, { room: 'Room 999' }).value;
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(plain(r.roomNotListed), { school: 'NPS', room: 'Room 999', schoolName: r.roomNotListed.schoolName });
  assert.deepStrictEqual(plain(r.roomList), ['Room 101', 'Room 102']);
  assert.match(r.message, /not on NPS.s list of rooms/);
  assert.match(r.message, /An admin can add it under Management/);
  assert.strictEqual(device(app, k).room, '', 'nothing was written');
});

test('a room typed in another case is stored as the list spells it', () => {
  const app = fresh();
  list(app, 'NPS', ['Room 101']);
  const [k] = serialsAt(app, 'NPS', 'kiosk');
  assert.ok(app.call('editDevice', k, { room: '  room   101 ' }).value.ok);
  assert.strictEqual(device(app, k).room, 'Room 101');
});

test('every path that sets a room checks the list: Change role, Fill in, Add, Edit, and the same list answers for each', () => {
  const app = fresh();
  list(app, 'NPS', ['Room 101']);
  const [spare] = serialsAt(app, 'NPS', 'spare');
  let r = app.call('setRole', spare, 'equipment', '', { room: 'Room 5' }).value;
  assert.ok(r.roomNotListed, 'Change role to equipment with an off-list room');
  assert.ok(app.call('setRole', spare, 'equipment', '', { room: 'room 101' }).value.ok);
  assert.strictEqual(device(app, spare).room, 'Room 101');
  r = app.call('addDevice', { serial: 'FXROOMADD1', school: 'NPS', role: 'kiosk', room: 'Room 7', model: 'Dell 3120' }).value;
  assert.ok(r.roomNotListed, 'Add with an off-list room');
  assert.ok(app.call('addDevice', { serial: 'FXROOMADD1', school: 'NPS', role: 'kiosk', room: 'ROOM 101', model: 'Dell 3120' }).value.ok);
  assert.strictEqual(device(app, 'FXROOMADD1').room, 'Room 101');
  const blank = app.rows('Devices').find((d) => d.school === 'NPS' && !d.role);
  if (blank) {
    r = app.call('fillDevice', blank.serial, { school: 'NPS', role: 'kiosk', room: 'Nowhere 1' }).value;
    assert.ok(r.roomNotListed, 'Fill in with an off-list room');
  }
});

test('a school without a list is not held to another school list', () => {
  const app = fresh();
  list(app, 'NPS', ['Room 101']);
  const [k] = serialsAt(app, 'NHS', 'kiosk');
  assert.ok(app.call('editDevice', k, { room: 'Front lobby' }).value.ok);
  assert.strictEqual(device(app, k).room, 'Front lobby');
});

test('an unrelated edit of a device that holds an off-list room goes through and leaves the room as it was', () => {
  const app = fresh();
  const [k] = serialsAt(app, 'NPS', 'kiosk');
  assert.ok(app.call('editDevice', k, { room: 'rm 204 (old)' }).value.ok);
  list(app, 'NPS', ['Room 101']);
  const r = app.call('editDevice', k, { notes: 'new case' }).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(device(app, k).room, 'rm 204 (old)', 'not rewritten');
  const txRows = app.rows('Log').filter((x) => x.txId === r.txId);
  assert.deepStrictEqual(txRows.filter((x) => x.field === 'room'), [], 'no room line in the Log');
  assert.ok(app.call('editDevice', k, { room: 'rm 204 (old)' }).value.ok, 'typing the room it already holds is not a change');
  assert.ok(app.call('editDevice', k, { room: 'Room 101' }).value.ok, 'and it can move to a room on the list');
});

test('an admin gets the room on the list from the refusal: Add it to the list, then the same change goes through', () => {
  const app = fresh();
  list(app, 'NPS', ['Room 101']);
  const [k] = serialsAt(app, 'NPS', 'kiosk');
  assert.ok(app.call('editDevice', k, { room: 'Gym' }).value.roomNotListed);
  const added = app.call('addRoom', 'NPS', 'Gym').value;
  assert.ok(added.ok, JSON.stringify(added));
  assert.strictEqual(added.room, 'Gym');
  assert.ok(added.lists.NPS.indexOf('Gym') >= 0, 'the page learns the new list from the answer');
  assert.ok(app.call('editDevice', k, { room: 'gym' }).value.ok);
  assert.strictEqual(device(app, k).room, 'Gym');
  app.as(TECH);
  const denied = app.call('addRoom', 'NPS', 'Library');
  assert.match(denied.error, /Only admins/, 'a technician who is not an admin cannot add it');
});

test('moving a device that needs a room to a school with a list asks for a room there, and a device that needs none moves freely', () => {
  const app = fresh();
  const [k] = serialsAt(app, 'NPS', 'kiosk');
  assert.ok(app.call('editDevice', k, { room: 'Front lobby' }).value.ok);
  list(app, 'NHS', ['Room A1', 'Room A2']);
  const r = app.call('editDevice', k, { school: 'NHS' }).value;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.needRoom, true);
  assert.strictEqual(r.school, 'NHS');
  assert.deepStrictEqual(plain(r.roomList), ['Room A1', 'Room A2']);
  assert.match(r.message, /Pick a room at NHS/);
  assert.strictEqual(device(app, k).school, 'NPS', 'nothing was written');
  const both = app.call('editDevice', k, { school: 'NHS', room: 'room a2' }).value;
  assert.ok(both.ok || both.numberMove, JSON.stringify(both));
  const [loaner] = serialsAt(app, 'NPS', 'library loaner');
  const moved = app.call('editDevice', loaner, { school: 'NHS' }).value;
  assert.ok(moved.ok || moved.numberMove, 'a library loaner needs no room, so no question: ' + JSON.stringify(moved));
  assert.ok(!moved.needRoom);
});

test('Bulk Change room checks every device against its own school list; Bulk Change school leaves the room and says so', () => {
  const app = fresh();
  const nps = serialsAt(app, 'NPS', 'lab station').slice(0, 2), nhs = serialsAt(app, 'NHS', 'lab station').slice(0, 1);
  list(app, 'NPS', ['Room 101']);
  const p = app.call('previewBulk', 'room', 'Room 101', nps.concat(nhs).join('\n')).value;
  const by = Object.fromEntries(p.rows.map((r) => [r.serial, r]));
  assert.strictEqual(by[nps[0]].status, 'change');
  assert.strictEqual(by[nhs[0]].status, 'change', 'NHS has no list: free text');
  const q = app.call('previewBulk', 'room', 'Room 9', nps.concat(nhs).join('\n')).value;
  const byQ = Object.fromEntries(q.rows.map((r) => [r.serial, r]));
  assert.strictEqual(byQ[nps[0]].status, 'problem');
  assert.match(byQ[nps[0]].text, /not on NPS.s list of rooms/);
  assert.strictEqual(byQ[nhs[0]].status, 'change');
  assert.ok(app.call('runBulk', 'room', 'room 101', nps.join('\n')).value.ok);
  assert.deepStrictEqual(nps.map((s) => device(app, s).room), ['Room 101', 'Room 101']);
  // Change school: the room stays; the preview names it.
  list(app, 'NHS', ['Room A1']);
  const mv = app.call('previewBulk', 'school', 'NHS', nps.join('\n')).value;
  assert.strictEqual(mv.rows[0].status, 'change');
  assert.match(mv.rows[0].text, /its room .Room 101. is not on NHS.s list of rooms \(Audit lists it\)/);
});

test('an import row with a room the school list does not have is a problem on the preview, with the list to pick from', () => {
  const app = fresh();
  list(app, 'NPS', ['Room 101', 'Room 102']);
  const csv = 'Service Tag,Model,School,Role,Room\n5CDROOM001,Dell 3120,NPS,kiosk,Room 999\n5CDROOM002,Dell 3120,NPS,kiosk,room 101\n5CDROOM003,Dell 3120,NHS,kiosk,Anything goes';
  const p = app.call('previewImport', csv, 'devices', {}).value;
  const rows = Object.fromEntries(p.rows.map((r) => [r.serial, r]));
  assert.strictEqual(rows['5CDROOM001'].status, 'problem');
  assert.match(rows['5CDROOM001'].problem, /not on NPS.s list of rooms/);
  assert.strictEqual(rows['5CDROOM001'].asks[0].kind, 'room');
  assert.deepStrictEqual(plain(rows['5CDROOM001'].asks[0].roomList), ['Room 101', 'Room 102']);
  assert.strictEqual(rows['5CDROOM002'].status, 'new');
  assert.strictEqual(rows['5CDROOM002'].room, 'Room 101', 'the list spelling');
  assert.strictEqual(rows['5CDROOM003'].status, 'new', 'NHS has no list');
  assert.strictEqual(p.blocking, 1);
  // The page's answer for the row (a room picked from the list) clears it.
  const fixed = app.call('previewImport', csv, 'devices', { 2: { room: 'Room 102' } }).value;
  assert.strictEqual(fixed.rows.find((r) => r.serial === '5CDROOM001').status, 'new');
  assert.strictEqual(fixed.blocking, 0);
});

test('Device assignments from a file: a new device arrives assigned, so a room on the row is refused, on the school\'s list or not', () => {
  const app = fresh();
  list(app, 'NPS', ['Room 101']);
  const email = app.rows('People').find((p) => p.school === 'NPS' && p.role === 'staff').email;
  const csv = 'Action,Serial,Email,School,Room\nadd,FXROOMASG1,' + email + ',NPS,Room 55\nadd,FXROOMASG2,' + email + ',NPS,room 101';
  const rows = app.call('previewImport', csv, 'assignments', {}).value.rows;
  rows.forEach((r) => {
    assert.strictEqual(r.status, 'problem');
    assert.ok(r.asks.some((a) => a.kind === 'noRoom' && a.text === 'An assigned device has no room.'), JSON.stringify(r.asks));
    assert.ok(!r.asks.some((a) => a.kind === 'room'), 'the list is not asked about: an assigned device has no room (owner decision 2026-12-28)');
  });
});
