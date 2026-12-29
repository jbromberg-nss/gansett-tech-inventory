// Room lists (Rooms.js): a device that holds a room its school list does not have keeps it, and Audit lists those devices in ONE check for each
// school (never one per device); a school with no list raises nothing.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

const fresh = () => makeApp({ as: ADMIN });
const labs = (app, school) => app.rows('Devices').filter((d) => d.school === school && d.role === 'lab station').map((d) => d.serial);
const checks = (app, school) => app.call('auditList', school === undefined ? '' : school).value.findings.filter((f) => f.check === 'roomOffList');
function hold(app, serials, room) { serials.forEach((s) => assert.ok(app.call('editDevice', s, { room }).value.ok)); }

test('Audit lists the devices holding an off-list room in one check for the school, not one for each device', () => {
  const app = fresh();
  const nps = labs(app, 'NPS'), nhs = labs(app, 'NHS');
  hold(app, nps.slice(0, 3), 'Rm 204');
  hold(app, nps.slice(3, 4), 'Room 101');
  hold(app, nhs.slice(0, 2), 'Old gym');
  app.call('saveRooms', 'NPS', { add: ['Room 101'] });
  app.call('saveRooms', 'NHS', { add: ['Room A1'] });
  const found = checks(app, '');
  assert.strictEqual(found.length, 2, 'one for NPS and one for NHS');
  const byId = Object.fromEntries(found.map((f) => [f.id, f]));
  assert.deepStrictEqual(plain(byId['roomOffList:NPS'].devices).sort(), nps.slice(0, 3).slice().sort());
  assert.deepStrictEqual(plain(byId['roomOffList:NHS'].devices).sort(), nhs.slice(0, 2).slice().sort());
  assert.match(byId['roomOffList:NPS'].text, /3 devices at NPS hold a room that is not on NPS.s list of rooms: Rm 204 \(3\)/);
  assert.match(byId['roomOffList:NPS'].text, /Nothing was changed on them/);
  assert.strictEqual(byId['roomOffList:NPS'].level, 'check');
  assert.deepStrictEqual(plain(byId['roomOffList:NPS'].chips), [], 'no chip or mark for each device');
  assert.deepStrictEqual(checks(app, 'NPS').map((f) => f.id), ['roomOffList:NPS'], 'a school filter shows its own');
});

test('a school with no list raises nothing, and a device on the list is not listed', () => {
  const app = fresh();
  const nps = labs(app, 'NPS');
  hold(app, nps.slice(0, 3), 'Anything');
  assert.deepStrictEqual(checks(app, ''), []);
  app.call('saveRooms', 'NPS', { add: ['Anything'] });
  assert.deepStrictEqual(checks(app, ''), []);
});

test('the finding ends when the rooms are added to the list or the devices are moved to a listed room', () => {
  const app = fresh();
  const nps = labs(app, 'NPS');
  hold(app, nps.slice(0, 2), 'Rm 204');
  app.call('saveRooms', 'NPS', { add: ['Room 101'] });
  assert.strictEqual(checks(app, '').length, 1);
  assert.ok(app.call('editDevice', nps[0], { room: 'Room 101' }).value.ok);
  assert.deepStrictEqual(plain(checks(app, '')[0].devices), [nps[1]]);
  app.call('addRoom', 'NPS', 'Rm 204');
  assert.deepStrictEqual(checks(app, ''), []);
});

test('a room taken off the list puts the devices that hold it in the check, and putting it back takes them out', () => {
  const app = fresh();
  const nps = labs(app, 'NPS');
  app.call('saveRooms', 'NPS', { add: ['Room 101', 'Room 102'] });
  hold(app, nps.slice(0, 2), 'Room 101');
  assert.deepStrictEqual(checks(app, ''), []);
  app.call('saveRooms', 'NPS', { off: ['Room 101'] });
  assert.deepStrictEqual(plain(checks(app, '')[0].devices).sort(), nps.slice(0, 2).slice().sort());
  app.call('saveRooms', 'NPS', { back: ['Room 101'] });
  assert.deepStrictEqual(checks(app, ''), []);
});

test('a technician who is not an admin sees the check and can hide it like any other', () => {
  const app = fresh();
  const nps = labs(app, 'NPS');
  hold(app, nps.slice(0, 2), 'Rm 204');
  hold(app, nps.slice(5, 6), 'Rm 999');
  app.call('saveRooms', 'NPS', { add: ['Room 101', 'Rm 999'] });
  app.as(TECH);
  const f = checks(app, 'NPS')[0];
  assert.deepStrictEqual(plain(f.devices).sort(), nps.slice(0, 2).slice().sort());
  assert.ok(f && !f.hidden);
  assert.ok(app.call('hideFinding', f.id, 'known', 7).value.ok !== false);
  assert.ok(checks(app, 'NPS')[0].hidden, 'hidden');
  // A device that joins the list later brings the finding back (a hide of a one-list finding covers the devices it saw).
  app.as(ADMIN);
  app.call('saveRooms', 'NPS', { off: ['Rm 999'] });
  assert.ok(!checks(app, 'NPS')[0].hidden, 'a new device shows the finding again');
});
