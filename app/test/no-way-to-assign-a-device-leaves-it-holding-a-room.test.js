// ADR-0005 rule 6 (owner decision, 2026-12-28): a device with the role "assigned" holds no room, desktops included: a device with a user is
// where its user is. The save itself blanks the room of a device that ends up assigned and logs that field change in the same
// transaction, so no path can leave one behind. (The page's disabled Room box, the messages and the other room rules are the room lists'.)
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const dev = (app, s) => app.rows('Devices').find((d) => d.serial === s);
const roomRows = (app, txId, serial) => app.rows('Log').filter((l) => l.txId === txId && l.serial === serial && l.system === 'Record' && l.field === 'room');

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  const held = new Set(app.rows('Devices').filter((d) => d.person).map((d) => d.person));
  // Students with no device, put at NPS in People (a student at another school is asked "move the device?": that has its own tests).
  const idle = app.rows('People').filter((p) => p.role === 'student' && p.suspended !== 'yes' && p.transition !== 'yes' && !held.has(p.email)).slice(0, 4);
  idle.forEach((p) => {
    const row = app.ctx.Store.read('People').find((r) => r.email === p.email);
    if (row.school !== 'NPS') app.ctx.Store.commit({ updates: [{ tab: 'People', row: row._row, record: Object.assign({}, row, { school: 'NPS' }) }] });
  });
  const spares = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.number);
  assert.ok(idle.length >= 3 && spares.length >= 4);
  // A spare keeps a room: that is where it sits until someone is given it.
  spares.slice(0, 4).forEach((s) => assert.ok(app.call('editDevice', s.serial, { room: 'Room 7' }).value.ok));
  const kids = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && app.rows('Devices').filter((x) => x.person === d.person).length === 1 &&
    app.rows('People').some((p) => p.email === d.person && p.role === 'student' && p.suspended !== 'yes'));
  return { app, idle, spares: spares.slice(0, 4).map((s) => s.serial), kids };
}
const holds = (app, s) => (dev(app, s) || {}).room;

test('Assign: a spare that sits in a room becomes assigned with no room, and the same transaction logs the room going', () => {
  const { app, idle, spares } = fresh();
  assert.strictEqual(holds(app, spares[0]), 'Room 7');
  let r = app.call('assignDevice', spares[0], idle[0].email, {}).value;
  assert.ok(r.roomClear, 'a device that has a room asks first (rule 6): ' + JSON.stringify(plain(r)));
  assert.strictEqual(holds(app, spares[0]), 'Room 7', 'asking wrote nothing');
  r = app.call('assignDevice', spares[0], idle[0].email, { roomOk: true }).value;
  assert.ok(r.ok, JSON.stringify(plain(r)));
  assert.deepStrictEqual([dev(app, spares[0]).role, dev(app, spares[0]).person, dev(app, spares[0]).room], ['assigned', idle[0].email, '']);
  assert.deepStrictEqual(plain(roomRows(app, r.txId, spares[0]).map((l) => [l.old, l['new']])), [['Room 7', '']], 'the Log says the room went, in the same transaction');
});

test('Swap out: the new device a user is given loses its room, and so does the trade partner\'s', () => {
  const { app, spares, kids } = fresh();
  const a = kids[0];
  const r = app.call('swapOut', a.person, a.serial, spares[0], { roomOk: true }).value;
  assert.ok(r.ok, JSON.stringify(plain(r)));
  assert.deepStrictEqual([dev(app, spares[0]).role, dev(app, spares[0]).room], ['assigned', '']);
  assert.strictEqual(roomRows(app, r.txId, spares[0]).length, 1);
});

test('Add device with a user: a new device is assigned from the start and is saved with no room even if the form sent one', () => {
  const { app, idle } = fresh();
  // A typed room on a device that is assigned from the start is refused (Add refuses it, rule 6), so none is ever saved; without it the device is saved bare.
  const no = app.call('addDevice', { serial: 'ROOMADD01', school: 'NPS', role: 'spare', model: 'Dell 3120', person: idle[0].email, room: 'Room 9' }, {}).value;
  assert.strictEqual(no.ok, false, JSON.stringify(plain(no)));
  assert.strictEqual(no.noRoom, true);
  assert.ok(!dev(app, 'ROOMADD01'), 'nothing was written');
  const r = app.call('addDevice', { serial: 'ROOMADD01', school: 'NPS', role: 'spare', model: 'Dell 3120', person: idle[0].email }, {}).value;
  assert.ok(r.ok, JSON.stringify(plain(r)));
  assert.deepStrictEqual([dev(app, 'ROOMADD01').role, dev(app, 'ROOMADD01').room], ['assigned', '']);
});

test('Import of device assignments: a spare given to a user comes out assigned with no room', () => {
  const { app, idle, spares } = fresh();
  const text = 'Action,Serial,Email,ID,Name,Grade\n,' + spares[1] + ',' + idle[1].email + ',,,';
  const r = app.call('runImport', text, 'assignments', {}).value;
  assert.ok(r.ok, JSON.stringify(plain(r)));
  assert.deepStrictEqual([dev(app, spares[1]).role, dev(app, spares[1]).room], ['assigned', '']);
});

test('Delete with a replacement: the replacement the student is given loses its room too', () => {
  const { app, spares, kids } = fresh();
  const a = kids[1];
  const r = app.call('deleteDevice', a.serial, 'broken: cracked', { replacement: spares[2], warrantyOk: true, roomOk: true }).value;
  assert.ok(r.ok, JSON.stringify(plain(r)));
  assert.deepStrictEqual([dev(app, spares[2]).person, dev(app, spares[2]).role, dev(app, spares[2]).room], [a.person, 'assigned', '']);
});

test('Undo of an Unassign puts the device back with its user and still no room, whatever room was typed meanwhile', () => {
  const { app, kids } = fresh();
  const a = kids[2];
  const un = app.call('unassignDevice', a.serial, {}).value;
  assert.ok(un.ok, JSON.stringify(plain(un)));
  assert.ok(app.call('editDevice', a.serial, { room: 'Room 11' }).value.ok, 'now a spare, so it may sit in a room');
  const u = app.call('undoTransaction', un.txId, '', {}).value;
  assert.ok(u.ok, JSON.stringify(plain(u)));
  assert.deepStrictEqual([dev(app, a.serial).role, dev(app, a.serial).person, dev(app, a.serial).room], ['assigned', a.person, '']);
});

test('a change to an assigned device that still holds a room from before the rule (put there by hand) takes the room off in the same transaction', () => {
  const { app, kids } = fresh();
  const a = kids[3];
  app.byHand('Devices', a.serial, { room: 'Room 12' });
  const r = app.call('setDeviceNotes', a.serial, 'Screen protector fitted.', {}).value;
  assert.ok(r.ok, JSON.stringify(plain(r)));
  assert.strictEqual(dev(app, a.serial).room, '');
  assert.deepStrictEqual(plain(roomRows(app, r.txId, a.serial).map((l) => [l.old, l['new']])), [['Room 12', '']]);
});

test('a swap and a triangle swap leave no room on any of the devices that change hands', () => {
  const { app, kids } = fresh();
  const [a, b, c] = kids.slice(4, 7);
  [a, b, c].forEach((d) => app.byHand('Devices', d.serial, { room: 'Room 13' }));
  const s = app.call('swapDevices', a.serial, b.serial, { roomOk: true }).value;
  assert.ok(s.ok, JSON.stringify(plain(s)));
  [a, b].forEach((d) => assert.strictEqual(dev(app, d.serial).room, '', d.serial));
  [a, b, c].forEach((d) => app.byHand('Devices', d.serial, { room: 'Room 13' }));
  const now = (d) => dev(app, d.serial).person;
  const t = app.call('triangleSwap', [{ serial: a.serial, person: now(c) }, { serial: b.serial, person: now(a) }, { serial: c.serial, person: now(b) }], { roomOk: true }).value;
  assert.ok(t.ok, JSON.stringify(plain(t)));
  [a, b, c].forEach((d) => assert.strictEqual(dev(app, d.serial).room, '', d.serial));
});
