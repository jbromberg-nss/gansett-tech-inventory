// Room lists (Rooms.js): Management → Rooms. An admin adds one room or pastes many, renames, takes a room off the list and puts it back; every
// save is one logged transaction with an Undo; a rename can change the devices that hold the room in the same transaction; a button fills the
// list from the rooms devices already hold and points out near-duplicates without merging them.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

const fresh = () => makeApp({ as: ADMIN });
const device = (app, serial) => app.rows('Devices').find((d) => d.serial === serial);
const labs = (app, school) => app.rows('Devices').filter((d) => d.school === school && d.role === 'lab station').map((d) => d.serial);
const rooms = (app, school) => app.rows('Rooms').filter((r) => r.school === school).map((r) => [r.room, r.inUse]);
const save = (app, school, changes) => app.call('saveRooms', school, changes).value;
// Devices that hold a room typed before any list existed (free text).
function holding(app, school, spec) {
  const serials = labs(app, school);
  let i = 0;
  Object.keys(spec).forEach((room) => { for (let n = 0; n < spec[room]; n++) assert.ok(app.call('editDevice', serials[i++], { room }).value.ok); });
  return serials.slice(0, i);
}

test('a copy set up before the Rooms tab existed works as free text, and the first saved list makes the tab', () => {
  const app = fresh();
  app.gas.book.sheets = app.gas.book.sheets.filter((x) => x.name !== 'Rooms');
  assert.deepStrictEqual(plain(app.ctx.Rooms.rows()), []);
  assert.deepStrictEqual(plain(app.call('roomLists').value), {});
  const [k] = labs(app, 'NPS');
  assert.ok(app.call('editDevice', k, { room: 'Anywhere' }).value.ok);
  assert.strictEqual(app.call('roomsState', 'NPS').value.rooms.length, 0);
  const r = save(app, 'NPS', { add: ['Room 101'] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(plain(app.gas.book.getSheetByName('Rooms').rows[0]), plain(app.ctx.Schema.tabs.Rooms));
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Room 101', 'yes']]);
});

test('setup adds the Rooms tab to a copy made before it existed', () => {
  const app = fresh();
  app.gas.book.sheets = app.gas.book.sheets.filter((x) => x.name !== 'Rooms');
  app.gas.state.active = app.gas.state.owner;
  const r = app.call('setupSheet');
  assert.ok(r.value || !r.error, r.error);
  assert.deepStrictEqual(plain(app.gas.book.getSheetByName('Rooms').rows[0]), ['School', 'Room', 'In_Use']);
});

test('pasting many rooms adds one per line, once each, in one logged transaction', () => {
  const app = fresh();
  const r = save(app, 'NPS', { add: ['Room 101\r\n  room  102 \n\nROOM 101\nGym\nLibrary'] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.message, /4 rooms added/);
  assert.deepStrictEqual(rooms(app, 'NPS').map((x) => x[0]), ['Room 101', 'room 102', 'Gym', 'Library']);
  const txs = [...new Set(app.rows('Log').filter((x) => /^Rooms at/.test(x.action)).map((x) => x.txId))];
  assert.strictEqual(txs.length, 1);
  const lines = app.rows('Log').filter((x) => x.txId === r.txId);
  assert.deepStrictEqual(lines.map((x) => [x.field, x.new, x.system, x.serial]), [['room added', 'Room 101', 'Record', ''], ['room added', 'room 102', 'Record', ''], ['room added', 'Gym', 'Record', ''], ['room added', 'Library', 'Record', '']]);
  assert.strictEqual(lines[0].action, 'Rooms at NPS');
});

test('a name over 60 characters and a school that does not exist are refused, and nothing is written', () => {
  const app = fresh();
  const long = save(app, 'NPS', { add: ['x'.repeat(61)] });
  assert.strictEqual(long.ok, false);
  assert.match(long.message, /up to 60 characters/);
  assert.match(app.call('saveRooms', 'ZZZ', { add: ['Room 1'] }).error, /No such school/);
  assert.deepStrictEqual(rooms(app, 'NPS'), []);
  assert.strictEqual(app.rows('Log').filter((x) => /^Rooms at/.test(x.action)).length, 0);
});

test('only an admin keeps the lists, but any technician reads them', () => {
  const app = fresh();
  save(app, 'NPS', { add: ['Room 101'] });
  app.as(TECH);
  assert.deepStrictEqual(plain(app.call('roomLists').value), { NPS: ['Room 101'] });
  ['roomsState', 'previewRooms', 'saveRooms', 'addRoom', 'roomsFromDevices'].forEach((fn) => {
    assert.match(app.call(fn, 'NPS', { add: ['x'] }).error, /Only admins/, fn);
  });
});

test('a list change can be undone by an admin and not by a technician, and the preview says what goes back', () => {
  const app = fresh();
  const r = save(app, 'NPS', { add: ['Room 101', 'Room 102'] });
  app.as(TECH);
  const pv = app.call('undoPreview', r.txId, '').value;
  assert.ok(pv.blocked && /needs an admin/.test(pv.blocked), pv.blocked);
  assert.ok(app.call('undoTransaction', r.txId, '', {}).value.denied);
  app.as(ADMIN);
  const pa = app.call('undoPreview', r.txId, '').value;
  assert.strictEqual(pa.blocked, '');
  assert.deepStrictEqual(plain(pa.records.map((x) => x.text)), ['\u201cRoom 101\u201d: taken off the list again', '\u201cRoom 102\u201d: taken off the list again']);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.ok(u.ok, JSON.stringify(u));
  assert.deepStrictEqual(rooms(app, 'NPS'), []);
  const own = app.rows('Log').filter((x) => x.txId === u.txId);
  assert.strictEqual(own[0].action, 'Undo Rooms at NPS');
  assert.deepStrictEqual(own.map((x) => x.field), ['room taken off', 'room taken off']);
  // The Undo has its own Undo: the rooms come back.
  assert.ok(app.call('undoTransaction', u.txId, '', {}).value.ok);
  assert.deepStrictEqual(rooms(app, 'NPS').map((x) => x[0]), ['Room 101', 'Room 102']);
});

test('taking a room off the list keeps the device rooms as they are, and putting it back is one click', () => {
  const app = fresh();
  const [a] = holding(app, 'NPS', { 'Room 101': 1 });
  save(app, 'NPS', { add: ['Room 101', 'Room 102'] });
  const off = save(app, 'NPS', { off: ['room 101'] });
  assert.ok(off.ok);
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Room 101', 'no'], ['Room 102', 'yes']]);
  assert.strictEqual(device(app, a).room, 'Room 101', 'the device keeps its room');
  assert.deepStrictEqual(plain(app.call('roomLists').value), { NPS: ['Room 102'] });
  const state = app.call('roomsState', 'NPS').value;
  assert.deepStrictEqual(plain(state.rooms.map((x) => [x.room, x.inUse, x.devices])), [['Room 101', false, 1], ['Room 102', true, 0]]);
  assert.ok(save(app, 'NPS', { back: ['Room 101'] }).ok);
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Room 101', 'yes'], ['Room 102', 'yes']]);
  // Adding a name that is off the list puts it back rather than making a second row.
  save(app, 'NPS', { off: ['Room 102'] });
  assert.ok(save(app, 'NPS', { add: ['room 102'] }).ok);
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Room 101', 'yes'], ['Room 102', 'yes']]);
});

test('taking every room off returns the school to free text', () => {
  const app = fresh();
  save(app, 'NPS', { add: ['Room 101'] });
  const [k] = labs(app, 'NPS');
  assert.ok(app.call('editDevice', k, { room: 'Somewhere else' }).value.roomNotListed);
  save(app, 'NPS', { off: ['Room 101'] });
  assert.ok(app.call('editDevice', k, { room: 'Somewhere else' }).value.ok);
});

test('renaming a room alone renames it on the list, logs it, and Undo renames it back', () => {
  const app = fresh();
  save(app, 'NPS', { add: ['Rm 204', 'Room 205'] });
  const r = save(app, 'NPS', { rename: [{ from: 'Rm 204', to: 'Room 204' }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Room 204', 'yes'], ['Room 205', 'yes']]);
  const line = app.rows('Log').filter((x) => x.txId === r.txId);
  assert.deepStrictEqual(line.map((x) => [x.field, x.old, x.new]), [['room renamed', 'Rm 204', 'Room 204']]);
  assert.ok(app.call('undoTransaction', r.txId, '', {}).value.ok);
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Rm 204', 'yes'], ['Room 205', 'yes']]);
});

test('renaming offers the devices that hold the room: ticked, they change in the same transaction, with one Undo for both', () => {
  const app = fresh();
  const held = holding(app, 'NPS', { 'Rm 204': 3, 'Room 205': 1 });
  save(app, 'NPS', { add: ['Rm 204', 'Room 205'] });
  const pv = app.call('previewRooms', 'NPS', { rename: [{ from: 'Rm 204', to: 'Room 204', devices: true }] }).value;
  assert.ok(pv.ok);
  assert.deepStrictEqual(plain(pv.renames), [{ from: 'Rm 204', to: 'Room 204', devices: 3, merge: false }]);
  assert.strictEqual(pv.devices, 3);
  assert.strictEqual(rooms(app, 'NPS')[0][0], 'Rm 204', 'a preview writes nothing');
  const r = save(app, 'NPS', { rename: [{ from: 'Rm 204', to: 'Room 204', devices: true }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.message, /3 devices changed too/);
  assert.deepStrictEqual(held.slice(0, 3).map((s) => device(app, s).room), ['Room 204', 'Room 204', 'Room 204']);
  assert.strictEqual(device(app, held[3]).room, 'Room 205');
  const own = app.rows('Log').filter((x) => x.txId === r.txId);
  assert.strictEqual(new Set(own.map((x) => x.action)).size, 1);
  assert.strictEqual(own[0].action, 'Rooms at NPS');
  assert.strictEqual(own.filter((x) => x.system === 'Record' && !x.serial && x.field === 'room renamed').length, 1, 'the list row is in the same transaction');
  assert.strictEqual(own.filter((x) => x.serial && x.field === 'room').length, 3);
  // One Undo takes both back.
  const pu = app.call('undoPreview', r.txId, '').value;
  assert.strictEqual(pu.devices.length, 3);
  assert.deepStrictEqual(plain(pu.records.map((x) => x.text)), ['\u201cRoom 204\u201d: renamed back to \u201cRm 204\u201d']);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.ok(u.ok, JSON.stringify(u));
  assert.deepStrictEqual(held.slice(0, 3).map((s) => device(app, s).room), ['Rm 204', 'Rm 204', 'Rm 204']);
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Rm 204', 'yes'], ['Room 205', 'yes']]);
});

test('renaming without ticking the devices leaves them as they are, and Audit lists them', () => {
  const app = fresh();
  const held = holding(app, 'NPS', { 'Rm 204': 2 });
  save(app, 'NPS', { add: ['Rm 204'] });
  assert.ok(save(app, 'NPS', { rename: [{ from: 'Rm 204', to: 'Room 204', devices: false }] }).ok);
  assert.deepStrictEqual(held.map((s) => device(app, s).room), ['Rm 204', 'Rm 204']);
  const f = app.call('auditList', 'NPS').value.findings.filter((x) => x.check === 'roomOffList');
  assert.strictEqual(f.length, 1);
  assert.deepStrictEqual(plain(f[0].devices).sort(), held.slice().sort());
});

test('a rename of many devices follows the rules for many devices: runs of Bulk.MAX, each with its own Undo, the list change in the first', () => {
  const app = fresh();
  const held = holding(app, 'NPS', { 'Rm 204': 5 });
  save(app, 'NPS', { add: ['Rm 204'] });
  app.ctx.Bulk.MAX = 2;
  const r = save(app, 'NPS', { rename: [{ from: 'Rm 204', to: 'Room 204', devices: true }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.parts, 3);
  assert.match(r.message, /Saved in 3 runs; each has its own Undo/);
  assert.deepStrictEqual(held.map((s) => device(app, s).room), Array(5).fill('Room 204'));
  const acts = [...new Set(app.rows('Log').filter((x) => /^Rooms at NPS \(run/.test(x.action)).map((x) => x.action))];
  assert.deepStrictEqual(acts, ['Rooms at NPS (run 1 of 3)', 'Rooms at NPS (run 2 of 3)', 'Rooms at NPS (run 3 of 3)']);
  const listRows = app.rows('Log').filter((x) => x.field === 'room renamed');
  assert.strictEqual(listRows.length, 1);
  assert.strictEqual(listRows[0].action, 'Rooms at NPS (run 1 of 3)');
});

test('renaming onto a room that is already on the list joins them: the old name goes off the list, and the devices may follow', () => {
  const app = fresh();
  const held = holding(app, 'NPS', { 'Rm 204': 2, 'Room 204': 1 });
  save(app, 'NPS', { add: ['Rm 204', 'Room 204'] });
  const pv = app.call('previewRooms', 'NPS', { rename: [{ from: 'Rm 204', to: 'room 204', devices: true }] }).value;
  assert.match(pv.lines[0], /^Join .Rm 204. to .Room 204./);
  assert.strictEqual(pv.renames[0].merge, true);
  const r = save(app, 'NPS', { rename: [{ from: 'Rm 204', to: 'room 204', devices: true }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Rm 204', 'no'], ['Room 204', 'yes']]);
  assert.deepStrictEqual(held.map((s) => device(app, s).room), ['Room 204', 'Room 204', 'Room 204']);
  assert.ok(app.call('undoTransaction', r.txId, '', {}).value.ok);
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Rm 204', 'yes'], ['Room 204', 'yes']]);
  assert.deepStrictEqual(held.map((s) => device(app, s).room), ['Rm 204', 'Rm 204', 'Room 204']);
});

test('an Undo of a rename is refused whole when the old name is on the list again, and leaves what changed since alone', () => {
  const app = fresh();
  save(app, 'NPS', { add: ['Rm 204'] });
  const r = save(app, 'NPS', { rename: [{ from: 'Rm 204', to: 'Room 204' }] });
  assert.ok(save(app, 'NPS', { add: ['Rm 204'] }).ok);
  const pv = app.call('undoPreview', r.txId, '').value;
  assert.strictEqual(pv.refused.length, 1);
  assert.match(pv.refused[0].text, /is on NPS.s list again/);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.strictEqual(u.ok, false);
  assert.strictEqual(u.refused.length, 1);
  assert.deepStrictEqual(rooms(app, 'NPS').map((x) => x[0]), ['Room 204', 'Rm 204']);
  // A room renamed again since stays as it is.
  const app2 = fresh();
  save(app2, 'NPS', { add: ['Rm 204'] });
  const r2 = save(app2, 'NPS', { rename: [{ from: 'Rm 204', to: 'Room 204' }] });
  save(app2, 'NPS', { rename: [{ from: 'Room 204', to: 'Room 204A' }] });
  const u2 = app2.call('undoTransaction', r2.txId, '', {}).value;
  assert.strictEqual(u2.ok, false);
  assert.match(u2.message, /Nothing to undo/);
});

test('one change to a room at a time: the same room twice in one save is refused', () => {
  const app = fresh();
  save(app, 'NPS', { add: ['Room 101'] });
  const r = save(app, 'NPS', { off: ['Room 101'], rename: [{ from: 'room 101', to: 'Room 1' }] });
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /twice/);
  assert.deepStrictEqual(rooms(app, 'NPS'), [['Room 101', 'yes']]);
});

test('a list is made from the rooms devices hold: reviewed first, spellings counted together, near-duplicates pointed out and never merged', () => {
  const app = fresh();
  holding(app, 'NPS', { 'Rm 204': 2, 'rm 204': 1, '204': 1, 'Room 204': 1, 'Gym': 1, 'Mr Hamilton back': 1 });
  const [odd] = labs(app, 'NPS').slice(8);
  assert.ok(odd);
  const f = app.call('roomsFromDevices', 'NPS').value;
  assert.strictEqual(f.school, 'NPS');
  const by = Object.fromEntries(f.candidates.map((c) => [c.room, c]));
  assert.deepStrictEqual(Object.keys(by).sort(), ['204', 'Gym', 'Mr Hamilton back', 'Rm 204', 'Room 204']);
  assert.strictEqual(by['Rm 204'].devices, 3, 'Rm 204 and rm 204 are one room, under the commonest spelling');
  assert.deepStrictEqual(plain(by['Rm 204'].near).sort(), ['204', 'Room 204']);
  assert.strictEqual(by['Rm 204'].ticked, true, 'the commonest of a near group starts ticked');
  assert.strictEqual(by['204'].ticked, false);
  assert.strictEqual(by['Room 204'].ticked, false);
  assert.strictEqual(by['Gym'].ticked, true);
  assert.deepStrictEqual(plain(by['Gym'].near), []);
  assert.deepStrictEqual(rooms(app, 'NPS'), [], 'reading the candidates writes nothing');
  // The admin ticks and saves: the rooms come from the page's review, so nothing is merged behind the admin's back.
  const r = save(app, 'NPS', { add: ['Rm 204', 'Gym'] });
  assert.ok(r.ok);
  const again = app.call('roomsFromDevices', 'NPS').value;
  const near = Object.fromEntries(again.candidates.map((c) => [c.room, c]));
  assert.deepStrictEqual(plain(near['204'].near).sort(), ['Rm 204', 'Room 204'], 'a room that looks like one on the list is pointed out against it');
  assert.strictEqual(near['204'].ticked, false);
  assert.ok(!near['Gym'], 'a room on the list is not a candidate again');
});

test('saving rooms that look alike says so and keeps both', () => {
  const app = fresh();
  const r = save(app, 'NPS', { add: ['Room 204', 'Rm 204'] });
  assert.ok(r.ok);
  assert.match(r.message, /look like one room/);
  assert.deepStrictEqual(rooms(app, 'NPS').map((x) => x[0]), ['Room 204', 'Rm 204']);
  assert.deepStrictEqual(plain(app.call('roomsState', 'NPS').value.near), [['Rm 204', 'Room 204']]);
});

test('the rooms of one school are kept apart from another school', () => {
  const app = fresh();
  save(app, 'NPS', { add: ['Room 101'] });
  save(app, 'NHS', { add: ['Room 101', 'Room A1'] });
  assert.deepStrictEqual(plain(app.call('roomLists').value), { NPS: ['Room 101'], NHS: ['Room 101', 'Room A1'] });
  const s = app.call('roomsState', 'NHS').value;
  assert.strictEqual(s.school, 'NHS');
  assert.deepStrictEqual(plain(s.schools.map((x) => [x.code, x.inUse])).filter((x) => x[1]), [['NPS', 1], ['NHS', 2]]);
});

test('the page gets the lists when it loads', () => {
  const app = fresh();
  save(app, 'NPS', { add: ['Room 101', 'Room 102'] });
  app.as(TECH);
  const page = app.ctx.doGet({ parameter: {} }).getContent();
  const boot = JSON.parse(/var BOOT = (.*?);<\/script>/.exec(page)[1]);
  assert.deepStrictEqual(boot.rooms, { NPS: ['Room 101', 'Room 102'] });
});
