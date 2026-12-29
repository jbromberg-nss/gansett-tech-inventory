// T68 (ADR-0005 rules 54, 67, 44; rules 5-9, 17 and 39 kept): Undo names in its preview what would break a rule (a person
// who left the user list, a number another device holds now, a room a kiosk, desktop or equipment needs, a restore of a
// device deleted again later) and, since the owner's decision of 2026-12-22, refuses as a whole instead of skipping that
// field (the reasons are in undo-refuses-when-a-rule-would-break.test.js); Edit school gives a device the next free number
// when the new school already holds its own; a standing exception can be added again once the old one expired,
// and a swap's exception covers both people.
'use strict';

const assert = require('assert');
const { makeApp, runCopies, playNights } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const OTHER_TECH = 'lmekies@nssk12.org'; // a technician whose home school is NES
const ADMIN = 'sdomenicali@nssk12.org';
const WHEN = '2026-12-09T15:00:00.000Z';
const DAY = 86400000;

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  let clock = Date.parse(WHEN);
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.night = () => { clock += DAY; };
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').find((d) => d.serial === s);
  app.tx = (id) => app.rows('Log').filter((l) => l.txId === id);
  app.people = () => Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  app.dups = duplicates(app); // the fixtures hold one number twice on purpose (a Audit case): only new ones count
  return app;
}
// A school night's People copy in which Google Admin no longer lists the people in `hide` (they move to Former_People).
function peopleNight(app, hide) {
  const g = app.g;
  const real = g.listUsers;
  const hidden = new Set(hide);
  g.listUsers = function (o) {
    const r = real.call(g, o);
    r.users = r.users.filter((u) => !hidden.has(String(u.primaryEmail).toLowerCase()));
    return r;
  };
  const was = app.gas.state.active;
  app.as(ADMIN);
  try { runCopies(app, ['people']); } finally { g.listUsers = real; app.as(was); }
  app.night();
}
// A record straight into the Devices tab, and a PDQ row for it.
// A spare takes a number by becoming a library loaner with it (only a numbered role holds a number, rule 39).
function loanerWith(app, serial, number) { return app.call('setRole', serial, 'library loaner', number); }
function put(a, rec) { a.gas.book.getSheetByName('Devices').rows.push(a.ctx.Schema.toRow('Devices', Object.assign({ updated: '' }, rec))); }
function pdq(a, serial, chassis) {
  a.ctx.Store.commit({ appends: [{ tab: 'PDQ_Copy', record: { serial, hostname: 'NPS-' + serial, model: 'OptiPlex', lastUser: '', lastSeen: '2026-12-08T10:00:00Z', mac: '', chassis, copied: 'x' } }] });
}
function owner(app) {
  const p = app.people();
  return app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && p[x.person] && p[x.person].role === 'student' &&
    app.rows('Devices').filter((y) => y.person === x.person).length === 1);
}
const skip = (pre, serial, field) => pre.devices.find((d) => d.serial === serial).skipped.find((s) => s.field === field);
// Every school and number held by two devices at once, in inventory, apart from those the fixtures start with.
function duplicates(app) {
  const seen = {}, out = [];
  app.rows('Devices').forEach((d) => {
    if (!d.number) return;
    const k = d.school + ' ' + d.number;
    if (seen[k]) out.push(k); else seen[k] = d.serial;
  });
  return out.filter((k) => !(app.dups || []).includes(k));
}

// --- Undo: a person who left the user list (rule 5) --------------------------------------------

test('Undo of an unassign after the person left the user list is refused as a whole, and the preview says why (rules 5, 17, 54)', () => {
  const app = fresh();
  const dev = owner(app);
  const who = dev.person;
  const tx = app.call('unassignDevice', dev.serial).value;
  assert.strictEqual(tx.ok, true);
  app.tick();
  peopleNight(app, [who]);
  assert.ok(app.rows('Former_People').some((p) => p.email === who), 'they are a former user now');
  const pre = app.call('undoPreview', tx.txId).value;
  const item = pre.devices[0];
  assert.deepStrictEqual(item.back, [], 'nothing goes back: neither the person nor the Assigned role that needs one');
  const s = skip(pre, dev.serial, 'person');
  assert.deepStrictEqual([s.why, s.person], ['former', who]);
  assert.ok(item.skipped.some((x) => x.field === 'role' && x.why === 'noUser'), 'an assigned role with no user is held back too');
  assert.ok(pre.names[who] && /\(former\)$/.test(pre.names[who]), 'the page can name them: ' + pre.names[who]);
  assert.deepStrictEqual(pre.refused.map((x) => x.why).sort(), ['former', 'noUser']);
  const before = app.rows('Log').length;
  const r = app.call('undoTransaction', tx.txId).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /^Nothing was undone/);
  assert.match(r.message, /no longer in the user list/);
  assert.strictEqual(app.rows('Log').length, before, 'a refused Undo writes nothing');
  assert.deepStrictEqual([app.dev(dev.serial).person, app.dev(dev.serial).role], ['', 'spare']);
});

test('Undo of a swap where one of the two people has left is refused as a whole; the other device can be undone on its own', () => {
  const app = fresh();
  const people = app.people();
  const cbs = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && people[d.person] && people[d.person].role === 'student' &&
    app.rows('Devices').filter((x) => x.person === d.person).length === 1);
  const a = cbs[0], b = cbs[1];
  const s = app.call('swapDevices', a.serial, b.serial).value;
  assert.strictEqual(s.ok, true);
  app.tick();
  peopleNight(app, [a.person]);
  const pre = app.call('undoPreview', s.txId).value;
  assert.strictEqual(skip(pre, a.serial, 'person').why, 'former');
  assert.deepStrictEqual(pre.devices.find((d) => d.serial === b.serial).back.map((x) => [x.field, x.to]), [['person', b.person]]);
  assert.ok(pre.refused.every((x) => x.serial === a.serial), 'the reasons are about the former user\'s device');
  const r = app.call('undoTransaction', s.txId).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /You can also undo the other devices one at a time/);
  assert.strictEqual(app.dev(b.serial).person, a.person, 'the whole Undo was refused: the other device stayed too');
  // one device at a time: the current user's device goes back, and the former user gets nothing (rule 5)
  const one = app.call('undoTransaction', s.txId, b.serial).value;
  assert.strictEqual(one.ok, true, one.message);
  assert.strictEqual(app.dev(b.serial).person, b.person, 'the current user\'s device went back');
  assert.ok(!app.rows('Devices').some((d) => d.person === a.person), 'a former user holds nothing (rule 5)');
  assert.strictEqual(app.call('undoTransaction', s.txId, a.serial).value.ok, false, 'the former user\'s device stays refused');
});

// --- Undo: a number another device holds now (rule 39) -----------------------------------------

test('Undo of a number move goes back when nothing else changed: both devices swap their numbers back at once', () => {
  const app = fresh();
  const x = app.dev('FXW6W40'), y = app.dev('FXZVAF1'); // NPS library loaners L1 and L2
  assert.deepStrictEqual([x.number, y.number], ['L1', 'L2']);
  const mv = app.call('setNumber', x.serial, 'L2', { move: true }).value;
  assert.strictEqual(mv.ok, true);
  app.tick();
  const pre = app.call('undoPreview', mv.txId).value;
  assert.ok(pre.devices.every((d) => d.skipped.length === 0), 'the number y gets back is the one x gives up in the same Undo');
  assert.strictEqual(app.call('undoTransaction', mv.txId).value.ok, true);
  assert.deepStrictEqual([app.dev(x.serial).number, app.dev(y.serial).number], ['L1', 'L2']);
  assert.deepStrictEqual(duplicates(app), []);
});

test('Undo of a number move after another device took the number is refused and names the holder (rule 39)', () => {
  const app = fresh();
  const x = app.dev('FXW6W40'), y = app.dev('FXZVAF1'), z = app.dev('FXRQDPC'); // L1, L2, L3
  const mv = app.call('setNumber', x.serial, 'L2', { move: true }).value; // x holds L2, y has none
  app.tick();
  assert.strictEqual(app.call('setNumber', x.serial, 'L30').value.ok, true); // x lets L2 go
  app.tick();
  assert.strictEqual(app.call('setNumber', z.serial, 'L2').value.ok, true); // z takes L2
  app.tick();
  const pre = app.call('undoPreview', mv.txId).value;
  const s = skip(pre, y.serial, 'number');
  assert.deepStrictEqual([s.why, s.holder, s.want], ['number', z.serial, 'L2']);
  assert.strictEqual(pre.devices.find((d) => d.serial === y.serial).back.some((b) => b.field === 'number'), false);
  const r = app.call('undoTransaction', mv.txId).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /^Nothing was undone/);
  assert.ok(r.message.indexOf(y.serial + ' would get the number L2 back, but ' + z.serial + ' holds it now') >= 0, r.message);
  assert.strictEqual(app.dev(y.serial).number, '', 'y was not given L2 a second time');
  assert.deepStrictEqual(duplicates(app), []);
});

test('Undo of "assign a loaner" after another device took its number is refused; once the other device gives the number up, it goes back whole', () => {
  const app = fresh();
  const loaner = app.dev('FX1DXXJ'); // NPS library loaner L11
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare');
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
  const as = app.call('assignDevice', loaner.serial, kid.email, { personalOk: true }).value;
  assert.strictEqual(as.ok, true, as.message);
  assert.strictEqual(app.dev(loaner.serial).number, '');
  app.tick();
  assert.strictEqual(loanerWith(app, spare.serial, 'L11').value.ok, true);
  app.tick();
  const pre = app.call('undoPreview', as.txId).value;
  const item = pre.devices.find((d) => d.serial === loaner.serial);
  assert.strictEqual(item.skipped.find((s) => s.field === 'number').holder, spare.serial);
  assert.deepStrictEqual(item.back.map((b) => b.field).sort(), ['person', 'role']);
  const r = app.call('undoTransaction', as.txId).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, new RegExp(spare.serial + ' holds it now'));
  assert.deepStrictEqual([app.dev(loaner.serial).person, app.dev(loaner.serial).role], [kid.email, 'assigned'], 'nothing was undone');
  // fix first, as the message says: the other device gives the number up
  assert.strictEqual(app.call('setNumber', spare.serial, 'L30').value.ok, true);
  app.tick();
  assert.strictEqual(app.call('undoTransaction', as.txId).value.ok, true);
  assert.deepStrictEqual([app.dev(loaner.serial).person, app.dev(loaner.serial).role, app.dev(loaner.serial).number], ['', 'library loaner', 'L11']);
  assert.deepStrictEqual(duplicates(app), []);
});

test('Undo of a school move whose old number went to another device there is refused: the number and the school are both held back, because its new number is held at the old school too', () => {
  const app = fresh();
  const nhs = app.rows('Devices').find((d) => d.school === 'NHS' && d.role === 'spare');
  assert.strictEqual(loanerWith(app, nhs.serial, 'L1').value.ok, true); // NHS already holds L1
  app.tick();
  const x = app.dev('FXW6W40'); // NPS library loaner L1
  const mv = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L2' } }).value;
  assert.strictEqual(mv.ok, true, mv.message);
  assert.strictEqual(app.dev(x.serial).number, 'L2', 'the next free number at NHS');
  app.tick();
  const npsSpare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare');
  assert.strictEqual(loanerWith(app, npsSpare.serial, 'L1').value.ok, true); // L1 at NPS is taken again
  app.tick();
  // L2 is held at NPS by another loaner, so the device cannot go back to NPS with L2 either
  const pre = app.call('undoPreview', mv.txId).value;
  const item = pre.devices.find((d) => d.serial === x.serial);
  assert.deepStrictEqual(item.skipped.map((s) => [s.field, s.why]).sort(), [['number', 'number'], ['school', 'number']]);
  assert.strictEqual(item.skipped.find((s) => s.field === 'number').holder, npsSpare.serial);
  assert.strictEqual(app.call('undoTransaction', mv.txId).value.ok, false);
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NHS', 'L2']);
  assert.deepStrictEqual(duplicates(app), []);
});

test('Undo of a school move puts the school and the old number back when nothing is in the way', () => {
  const app = fresh();
  const nhs = app.rows('Devices').find((d) => d.school === 'NHS' && d.role === 'spare');
  loanerWith(app, nhs.serial, 'L1');
  app.tick();
  const x = app.dev('FXW6W40');
  const mv = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L2' } }).value;
  app.tick();
  const pre = app.call('undoPreview', mv.txId).value;
  assert.deepStrictEqual(pre.devices[0].skipped, []);
  assert.strictEqual(app.call('undoTransaction', mv.txId).value.ok, true);
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NPS', 'L1']);
  assert.deepStrictEqual(duplicates(app), []);
});

// --- Undo: a room a kiosk, desktop or piece of equipment needs (rule 6) --------------------------

test('Undo of an Edit room that would leave a kiosk without a room is refused and says a kiosk needs one', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.room);
  const e = app.call('editDevice', spare.serial, { room: '101' }).value;
  assert.strictEqual(e.ok, true);
  app.tick();
  assert.strictEqual(app.call('setRole', spare.serial, 'kiosk', '').value.ok, true); // keeps room 101
  app.tick();
  const pre = app.call('undoPreview', e.txId).value;
  const s = skip(pre, spare.serial, 'room');
  assert.deepStrictEqual([s.why, s.kind, s.now], ['room', 'kiosk', '101']);
  const r = app.call('undoTransaction', e.txId).value;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(app.dev(spare.serial).room, '101');
});

test('Undo of a role change back to a kiosk with no room now is refused', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.room);
  assert.strictEqual(app.call('setRole', spare.serial, 'kiosk', '', { room: 'Cafeteria' }).value.ok, true);
  app.tick();
  const back = app.call('setRole', spare.serial, 'spare', '').value; // kiosk -> spare: the room stays
  assert.strictEqual(back.ok, true);
  app.tick();
  assert.strictEqual(app.call('editDevice', spare.serial, { room: '' }).value.ok, true); // a spare may have none
  app.tick();
  const pre = app.call('undoPreview', back.txId).value;
  const s = skip(pre, spare.serial, 'role');
  assert.deepStrictEqual([s.why, s.kind], ['room', 'kiosk']);
  assert.strictEqual(app.call('undoTransaction', back.txId).value.ok, false);
  assert.strictEqual(app.dev(spare.serial).role, 'spare');
});

test('Undo of an Edit room on a device PDQ now says is a desktop is refused; a laptop spare still loses it', () => {
  const app = fresh();
  put(app, { serial: 'DESK0068', school: 'NPS', role: 'spare', room: '' });
  put(app, { serial: 'LAPT0068', school: 'NPS', role: 'spare', room: '' });
  pdq(app, 'DESK0068', 'Notebook');
  pdq(app, 'LAPT0068', 'Notebook');
  const e1 = app.call('editDevice', 'DESK0068', { room: 'Lab 2' }).value;
  app.tick();
  const e2 = app.call('editDevice', 'LAPT0068', { room: 'Closet' }).value;
  app.tick();
  const row = app.ctx.Store.read('PDQ_Copy').find((r) => r.serial === 'DESK0068');
  app.ctx.Store.commit({ updates: [{ tab: 'PDQ_Copy', row: row._row, record: Object.assign({}, row, { chassis: 'Tower' }) }] });
  assert.strictEqual(skip(app.call('undoPreview', e1.txId).value, 'DESK0068', 'room').kind, 'desktop');
  assert.strictEqual(app.call('undoTransaction', e1.txId).value.ok, false);
  assert.strictEqual(app.dev('DESK0068').room, 'Lab 2');
  assert.strictEqual(app.call('undoTransaction', e2.txId).value.ok, true);
  assert.strictEqual(app.dev('LAPT0068').room, '');
});

test('Undo does not blame itself for a room that was already missing: a kiosk with no room can still have its person or number undone', () => {
  const app = fresh();
  put(app, { serial: 'KIOSK068', school: 'NPS', role: 'kiosk', room: '', notes: '' });
  const e = app.call('editDevice', 'KIOSK068', { notes: 'cart 3' }).value;
  assert.strictEqual(e.ok, true);
  app.tick();
  const pre = app.call('undoPreview', e.txId).value;
  assert.deepStrictEqual(pre.devices[0].skipped, []);
  assert.strictEqual(app.call('undoTransaction', e.txId).value.ok, true);
  assert.strictEqual(app.dev('KIOSK068').notes, '');
});

// --- Undo: a device deleted again later (rules 8, 9) ----------------------------------------------

test('Undo of an old delete after a later re-delete is refused and does not restore the device; the preview says it was deleted again', () => {
  const app = fresh();
  const dev = owner(app);
  const del1 = app.call('deleteDevice', dev.serial, 'lost: first time').value;
  assert.strictEqual(del1.ok, true);
  app.tick();
  assert.strictEqual(app.call('undeleteDevice', dev.serial).value.ok, true);
  app.tick();
  const del2 = app.call('deleteDevice', dev.serial, 'broken: second time', { warrantyOk: true }).value;
  assert.strictEqual(del2.ok, true);
  app.tick();
  const pre = app.call('undoPreview', del1.txId).value;
  const s = skip(pre, dev.serial, 'inventory');
  assert.deepStrictEqual([s.why, s.now], ['deletedAgain', 'deleted']);
  assert.strictEqual(pre.devices[0].inventory, null, 'no restore');
  const r = app.call('undoTransaction', del1.txId).value;
  assert.strictEqual(r.ok, false);
  assert.ok(app.gone(dev.serial), 'still in Deleted devices');
  assert.strictEqual(app.dev(dev.serial), undefined, 'not in inventory');
  // The newest delete can still be undone: that is what the newest transaction is for (rules 9, 17).
  const ok = app.call('undoTransaction', del2.txId).value;
  assert.strictEqual(ok.ok, true, ok.message);
  const back = app.dev(dev.serial);
  assert.deepStrictEqual([back.role, back.person, back.room, back.number], ['spare', '', '', ''], 'a bare spare (rules 7, 9)');
});

test('A delete put back by the Undo of an undelete is still the same delete: Undo of the first Delete restores it (rules 9, 54)', () => {
  const app = fresh();
  const dev = owner(app);
  const del = app.call('deleteDevice', dev.serial, 'lost: bus').value;
  app.tick();
  const un = app.call('undeleteDevice', dev.serial).value;
  app.tick();
  assert.strictEqual(app.call('undoTransaction', un.txId).value.ok, true); // deleted again, as it was
  app.tick();
  const pre = app.call('undoPreview', del.txId).value;
  assert.strictEqual(pre.devices[0].inventory, 'restore', JSON.stringify(pre.devices[0]));
  assert.strictEqual(app.call('undoTransaction', del.txId).value.ok, true);
  assert.deepStrictEqual([app.dev(dev.serial).role, app.dev(dev.serial).person], ['spare', '']);
});

test('Undo of a delete that is still the latest restores a bare spare, as before (rules 7, 9)', () => {
  const app = fresh();
  const dev = owner(app);
  app.call('editDevice', dev.serial, { room: 'Room 12' });
  app.tick();
  const del = app.call('deleteDevice', dev.serial, 'lost: bus').value;
  app.tick();
  const pre = app.call('undoPreview', del.txId).value;
  assert.strictEqual(pre.devices[0].inventory, 'restore');
  assert.deepStrictEqual(pre.devices[0].skipped, []);
  assert.strictEqual(app.call('undoTransaction', del.txId).value.ok, true);
  const back = app.dev(dev.serial);
  assert.deepStrictEqual([back.role, back.person, back.room, back.number], ['spare', '', '', '']);
});

test('Undo of an older assignment never gives a deleted device a user, a room or a number: it is refused and says the device is deleted (rule 8)', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare');
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
  const as = app.call('assignDevice', spare.serial, kid.email).value;
  app.tick();
  assert.strictEqual(app.call('deleteDevice', spare.serial, 'lost: bus').value.ok, true);
  app.tick();
  const pre = app.call('undoPreview', as.txId).value;
  assert.strictEqual(pre.devices[0].deleted, true);
  assert.deepStrictEqual(pre.devices[0].back, []);
  assert.strictEqual(app.call('undoTransaction', as.txId).value.ok, false);
  const row = app.gone(spare.serial);
  assert.deepStrictEqual([row.person, row.room, row.number], ['', '', '']);
  assert.strictEqual(app.dev(spare.serial), undefined);
});

// --- Edit school: the number (rules 39, 67) --------------------------------------------------------

function clash(app) {
  const nhs = app.rows('Devices').find((d) => d.school === 'NHS' && d.role === 'spare');
  assert.strictEqual(loanerWith(app, nhs.serial, 'L1').value.ok, true); // NHS holds L1 on a spare
  app.tick();
  return { nhs, x: app.dev('FXW6W40') }; // NPS library loaner L1
}

test('Edit school on a numbered device: a number the new school already holds is asked about first, and nothing is written until the technician agrees', () => {
  const app = fresh();
  const { nhs, x } = clash(app);
  const before = app.rows('Log').length;
  const ask = app.call('editDevice', x.serial, { school: 'NHS' }, {}).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual(ask.numberMove, { serial: x.serial, number: 'L1', to: 'L2', school: 'NHS' });
  assert.match(ask.message, /already used at NHS.*L2/);
  assert.strictEqual(app.rows('Log').length, before, 'a question writes nothing');
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NPS', 'L1']);

  const r = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L2' } }).value;
  assert.strictEqual(r.ok, true, r.message);
  assert.match(r.message, /L1 is already used at NHS, so it is now L2/);
  const d = app.dev(x.serial);
  assert.deepStrictEqual([d.school, d.number], ['NHS', 'L2']);
  assert.strictEqual(app.dev(nhs.serial).number, 'L1', 'the other device keeps its number');
  assert.deepStrictEqual(duplicates(app), []);
  const log = app.tx(r.txId).filter((l) => l.system === 'Record');
  assert.deepStrictEqual(log.map((l) => [l.field, l.old, l['new']]).sort(), [['number', 'L1', 'L2'], ['school', 'NPS', 'NHS']]);
  const g = app.g.getDevice(x.serial);
  if (g) assert.strictEqual(g.annotatedAssetId, 'L2', 'Google Admin\'s Asset ID follows the number');
});

test('Edit school: a number the new school does not hold goes with the device, with no question', () => {
  const app = fresh();
  const x = app.dev('FXW6W40'); // L1; NHS numbers its loaners NHS-L01 ...
  const r = app.call('editDevice', x.serial, { school: 'NHS' }, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NHS', 'L1']);
  assert.ok(!/is already used/.test(r.message));
});

test('Edit school: the next free number skips every number the new school\'s library loaners hold (a kiosk\'s place code has no next number)', () => {
  const app = fresh();
  const nhs = app.rows('Devices').filter((d) => d.school === 'NHS' && d.role === 'spare');
  loanerWith(app, nhs[0].serial, 'L1');
  loanerWith(app, nhs[1].serial, 'L2');
  loanerWith(app, nhs[2].serial, 'L3');
  const x = app.dev('FXW6W40');
  assert.strictEqual(app.call('editDevice', x.serial, { school: 'NHS' }, {}).value.numberMove.to, 'L4');
  // a kiosk with a place code that the other school holds
  put(app, { serial: 'KIOSK1068', school: 'NPS', role: 'kiosk', room: 'Hall', number: 'K-HALL' });
  put(app, { serial: 'KIOSK2068', school: 'NHS', role: 'kiosk', room: 'Hall', number: 'K-HALL' });
  const ask = app.call('editDevice', 'KIOSK1068', { school: 'NHS' }, {}).value;
  assert.deepStrictEqual([ask.ok, ask.numberMove.to], [false, '']);
  assert.match(ask.message, /no number there/);
  const r = app.call('editDevice', 'KIOSK1068', { school: 'NHS' }, { numberOk: { to: '' } }).value;
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(duplicates(app), []);
});

test('Edit school needs no permission: any technician may move a device between any two schools, and the number is still fixed (rule 67)', () => {
  const app = fresh(OTHER_TECH); // home school NES, neither NPS nor NHS, no batch-fix boxes
  const { x } = clash(app);
  const r = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L2' } }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NHS', 'L2']);
  assert.deepStrictEqual(duplicates(app), []);
  assert.ok(app.rows('Log').filter((l) => l.txId === r.txId).every((l) => l.tech === OTHER_TECH));
});

test('Fill in a school for a device that already has a number asks the same question (rules 39, 67)', () => {
  const app = fresh();
  put(app, { serial: 'FILL0068', school: '', role: 'library loaner', number: 'L1' }); // from before the rule: a number, no school
  const ask = app.call('fillDevice', 'FILL0068', { school: 'NPS' }, {}).value;
  assert.deepStrictEqual([ask.ok, ask.numberMove.to], [false, 'L26']);
  assert.strictEqual(app.dev('FILL0068').school, '', 'nothing was written');
  const r = app.call('fillDevice', 'FILL0068', { school: 'NPS' }, { numberOk: { to: 'L26' } }).value;
  assert.strictEqual(r.ok, true, r.message);
  assert.deepStrictEqual([app.dev('FILL0068').school, app.dev('FILL0068').number], ['NPS', 'L26']);
  assert.match(r.message, /L1 is already used at NPS, so it is now L26/);
  assert.deepStrictEqual(duplicates(app), []);
  // a role given in the same step chooses its own number, as before
  put(app, { serial: 'FILL1068', school: '', role: '', number: '' });
  assert.strictEqual(app.call('fillDevice', 'FILL1068', { school: 'NPS', role: 'library loaner' }, {}).value.ok, true);
  assert.deepStrictEqual(duplicates(app), []);
});

test('Edit school keeps the rules every path keeps: a deleted device and a blank or unknown school are refused (rules 6, 8)', () => {
  const app = fresh();
  const dev = owner(app);
  assert.match(app.call('editDevice', dev.serial, { school: '' }).error, /Pick a school/);
  assert.match(app.call('editDevice', dev.serial, { school: 'XYZ' }).error, /Pick a school/);
  assert.strictEqual(app.call('deleteDevice', dev.serial, 'lost: bus').value.ok, true);
  assert.match(app.call('editDevice', dev.serial, { school: 'NHS' }).error, /is deleted/);
  const row = app.gone(dev.serial);
  assert.strictEqual(row.school, 'NPS');
  assert.deepStrictEqual([row.person, row.room, row.number], ['', '', '']);
});

test('Edit school of an assigned device changes nothing but the school: user, role and room stay (rule 5), and one Undo takes it back (rule 17)', () => {
  const app = fresh();
  const dev = owner(app);
  const r = app.call('editDevice', dev.serial, { school: 'NHS' }, {}).value;
  assert.strictEqual(r.ok, true);
  const d = app.dev(dev.serial);
  assert.deepStrictEqual([d.school, d.person, d.role], ['NHS', dev.person, 'assigned']);
  app.tick();
  assert.strictEqual(app.call('undoTransaction', r.txId).value.ok, true);
  assert.deepStrictEqual([app.dev(dev.serial).school, app.dev(dev.serial).person], ['NPS', dev.person]);
});

test('the Audit school fixes (otherSchool, pdqSchool) call editDevice with {school} and so ask the same question about a number', () => {
  const app = fresh();
  const w = app.dev('FXW6W40');
  const nhs = app.rows('Devices').find((d) => d.school === 'NHS' && d.role === 'spare');
  loanerWith(app, nhs.serial, 'L1');
  const ask = app.call('editDevice', w.serial, { school: 'NHS' }, {}).value; // exactly the fix's arguments
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.numberMove.school, 'NHS');
});

// --- Standing exceptions (rule 44) ---------------------------------------------------------------

function audited(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  let clock = app.ctx.now_().getTime();
  app.ctx.now_ = () => new Date(clock);
  app.later = (days) => { clock += days * DAY; };
  app.as(as || TECH);
  return app;
}
const find = (list, id) => list.findings.find((f) => f.id === id);

test('Exception for a device: "only until the end of June" can be added again in September; the expired row is replaced, not stacked', () => {
  const app = audited();
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && x.school === 'NPS' && app.rows('GAdmin_Copy').some((c) => c.serial === x.serial));
  const c = app.ctx.Store.read('GAdmin_Copy').find((r) => r.serial === d.serial);
  app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, { lastActive: '2020-01-01' }) }] });
  const id = 'device:idle:' + d.serial;
  assert.ok(app.call('hideForDevice', 'idle', d.serial, 'until June', 10).value.ok);
  assert.ok(find(app.call('auditList', '').value, 'idle:' + d.serial).hidden);
  app.later(11);
  assert.ok(!find(app.call('auditList', '').value, 'idle:' + d.serial).hidden, 'back after the date');
  assert.ok(app.call('hideForDevice', 'idle', d.serial, 'again', 30).value.ok);
  const h = find(app.call('auditList', '').value, 'idle:' + d.serial).hidden;
  assert.ok(h && h.forDevice && h.note === 'again', JSON.stringify(h));
  assert.strictEqual(app.rows('Audit_Hidden').filter((r) => r.findingId === id).length, 1, 'one row: the expired one is gone');
  assert.strictEqual(app.rows('Log').filter((l) => l.field === 'hidden for a device' && l.serial === d.serial).length, 2, 'both are in the Log');
  // A second click while it is active still adds nothing.
  app.call('hideForDevice', 'idle', d.serial, 'twice', 30);
  assert.strictEqual(app.rows('Audit_Hidden').filter((r) => r.findingId === id).length, 1);
  assert.strictEqual(app.rows('Audit_Hidden').find((r) => r.findingId === id).note, 'again');
});

test('Exception for a person: an expired one can be added again, and a forever one added meanwhile is not duplicated', () => {
  const app = audited();
  const a = app.call('auditList', '').value;
  const f = a.findings.find((x) => x.person && !x.hidden && x.check !== 'swap');
  const id = 'person:' + f.check + ':' + f.person;
  assert.ok(app.call('hideForPerson', f.check, f.person, 'until June', 10).value.ok);
  app.later(11);
  assert.ok(app.call('hideForPerson', f.check, f.person, 'next year', 100).value.ok);
  assert.strictEqual(app.rows('Audit_Hidden').filter((r) => r.findingId === id).length, 1);
  const hidden = app.call('auditList', '').value.findings.filter((x) => x.check === f.check && x.person === f.person);
  assert.ok(hidden.length && hidden.every((x) => x.hidden && x.hidden.forPerson && x.hidden.note === 'next year'));
  assert.strictEqual(app.rows('Log').filter((l) => l.field === 'hidden for a person' && l.person === f.person).length, 2);
  // Unhide removes it, and a new one can follow at once
  assert.ok(app.call('unhideFinding', id).value.ok);
  assert.ok(app.call('hideForPerson', f.check, f.person, '', 0).value.ok);
  assert.strictEqual(app.rows('Audit_Hidden').filter((r) => r.findingId === id).length, 1);
});

function swapPair() {
  const app = playNights(audited(), 7);
  app.dev = (sn) => app.rows('Devices').find((d) => d.serial === sn);
  const f = find(app.call('auditList', 'NPS').value, 'swap:FXNZSUU+FXXHMEV');
  assert.ok(f, 'the fixtures make a simple swap');
  return { app, f, a: app.dev('FXNZSUU').person, b: app.dev('FXXHMEV').person };
}

test('A swap finding names every person in it, not only the owner of the lower serial', () => {
  const { f, a, b } = swapPair();
  assert.strictEqual(f.person, a, 'the finding\'s own person is the owner of the lower serial');
  assert.deepStrictEqual(f.persons.slice().sort(), [a, b].sort());
});

test('An exception on a swap finding covers both people: either of them alone hides it now and later (rule 44)', () => {
  const { app, f, a, b } = swapPair();
  // Only the owner of the higher serial is excepted, as when a technician did it on another finding of theirs: still hidden.
  assert.ok(app.call('hideForPerson', 'swap', b, 'IEP: swaps devices on purpose', 0).value.ok);
  const h = find(app.call('auditList', 'NPS').value, f.id).hidden;
  assert.ok(h && h.forPerson, 'hidden although f.person is the other person: ' + JSON.stringify(h));
  assert.ok(app.call('unhideFinding', h.rule).value.ok);
  assert.ok(!find(app.call('auditList', 'NPS').value, f.id).hidden);
  // The Hide dialog sends both people: one row for each, one Log line for each, one transaction
  assert.ok(app.call('hideForPerson', 'swap', f.person, 'both of them', 0, f.persons).value.ok);
  const rows = app.rows('Audit_Hidden').filter((r) => /^person:swap:/.test(r.findingId));
  assert.deepStrictEqual(rows.map((r) => r.findingId).sort(), ['person:swap:' + a, 'person:swap:' + b].sort());
  const log = app.rows('Log').filter((l) => l.field === 'hidden for a person' && l.action === 'Hide for a person' && l['new'] !== '');
  assert.strictEqual(new Set(log.slice(-2).map((l) => l.txId)).size, 1);
  assert.deepStrictEqual(log.slice(-2).map((l) => l.person).sort(), [a, b].sort());
  const hid = find(app.call('auditList', 'NPS').value, f.id).hidden;
  assert.ok(hid && hid.forPerson && hid.note === 'both of them');
  // Unhide on the finding brings it back for good: neither person's row is left behind
  assert.ok(app.call('unhideFinding', hid.rule, f.persons).value.ok);
  assert.deepStrictEqual(app.rows('Audit_Hidden').filter((r) => /^person:swap:/.test(r.findingId)), []);
  assert.ok(!find(app.call('auditList', 'NPS').value, f.id).hidden);
  // A second click adds nothing
  app.call('hideForPerson', 'swap', f.person, 'x', 0, f.persons);
  app.call('hideForPerson', 'swap', f.person, 'x', 0, f.persons);
  assert.strictEqual(app.rows('Audit_Hidden').filter((r) => /^person:swap:/.test(r.findingId)).length, 2);
});

test('An exception on a swap covers a later swap that one of the two people is part of, whichever serial is lower', () => {
  const { app, f, a, b } = swapPair();
  app.call('hideForPerson', 'swap', f.person, '', 0, f.persons);
  // the pair is gone once swapped; a new finding naming b and a third person would be hidden by b's row
  const rules = app.rows('Audit_Hidden').map((r) => r.findingId);
  assert.ok(rules.includes('person:swap:' + b), 'the second person has a row too: ' + rules.join(' '));
  assert.ok(rules.includes('person:swap:' + a));
});

test('Hiding and unhiding a swap writes nothing but Audit_Hidden and the Log (rules 15, 19, 36): no device changes', () => {
  const { app, f } = swapPair();
  const before = JSON.stringify(app.rows('Devices'));
  app.call('hideForPerson', 'swap', f.person, '', 0, f.persons);
  app.call('unhideFinding', 'person:swap:' + f.person, f.persons);
  assert.strictEqual(JSON.stringify(app.rows('Devices')), before);
  assert.ok(app.rows('Log').filter((l) => l.field === 'hidden for a person').every((l) => l.system === 'Setting'));
});
