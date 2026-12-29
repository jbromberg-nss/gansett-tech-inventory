// Undo refuses as a whole when putting something back would break a rule (owner decision 2026-12-22; ADR-0005 rules 17, 54).
// It does not skip that field and carry on: the result is { ok: false, message } with every reason in plain words (which
// device, which field, which rule, what to fix first), nothing is written, and the preview carries the same reasons in
// `refused`. A field that was only changed since is still just left alone (rule 17).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.night = () => { clock += 86400000; };
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').find((d) => d.serial === s);
  app.people = () => Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  return app;
}
// A school night's People copy in which Google Admin no longer lists `hide` (they move to Former_People).
function peopleNight(app, hide) {
  const g = app.g, real = g.listUsers, hidden = new Set(hide);
  g.listUsers = function (o) { const r = real.call(g, o); r.users = r.users.filter((u) => !hidden.has(String(u.primaryEmail).toLowerCase())); return r; };
  const was = app.gas.state.active;
  app.as(ADMIN);
  try { runCopies(app, ['people']); } finally { g.listUsers = real; app.as(was); }
  app.night();
}
const owner = (app) => {
  const p = app.people();
  return app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && p[x.person] && p[x.person].role === 'student' &&
    app.rows('Devices').filter((y) => y.person === x.person).length === 1);
};
const reasons = (pre) => pre.refused.map((r) => [r.serial, r.field, r.why]);
// What the refusal does to the record: nothing.
function refusedWithoutWriting(app, txId, onlySerial) {
  const snap = () => JSON.stringify(['Devices', 'Deleted_Devices', 'Log', 'Waiting'].map((t) => app.rows(t)));
  const before = snap();
  const u = app.call('undoTransaction', txId, onlySerial || '').value;
  assert.strictEqual(u.ok, false, JSON.stringify(u));
  assert.match(u.message, /^Nothing was undone, because putting this back would break a rule\. /);
  assert.strictEqual(snap(), before, 'a refused Undo writes nothing');
  return u;
}

test('a person who left the user list: names them, says the rule, and says what to fix first (rules 5, 54)', () => {
  const app = fresh();
  const dev = owner(app), who = dev.person;
  const tx = app.call('unassignDevice', dev.serial).value;
  app.tick();
  peopleNight(app, [who]);
  const pre = app.call('undoPreview', tx.txId).value;
  const name = pre.names[who];
  assert.ok(/\(former\)$/.test(name), name);
  assert.deepStrictEqual(reasons(pre), [[dev.serial, 'person', 'former'], [dev.serial, 'role', 'noUser']]);
  const u = refusedWithoutWriting(app, tx.txId);
  assert.ok(u.message.indexOf(dev.serial + ' would go back to ' + name + ', who is no longer in the user list, and a device is only given to someone who is. Fix first: give ' + dev.serial + ' to a current user, or unassign it, on its page.') >= 0, u.message);
  assert.ok(u.message.indexOf(dev.serial + ' would be left as Assigned with nobody to hold it, because the user is not put back. Fix first: give ' + dev.serial + ' to a current user, or make it a spare, on its page.') >= 0, u.message);
  assert.deepStrictEqual(pre.refused.map((r) => r.text), pre.refused.map((r) => r.text).filter((t) => u.message.indexOf(t) >= 0), 'the message holds every reason the preview lists');
});

test('a number another device holds now: names the holder and both ways out (rules 39, 54)', () => {
  const app = fresh();
  const x = app.dev('FXW6W40'), y = app.dev('FXZVAF1'), z = app.dev('FXRQDPC'); // L1, L2, L3
  const mv = app.call('setNumber', x.serial, 'L2', { move: true }).value;
  app.tick();
  app.call('setNumber', x.serial, 'L30'); app.tick();
  app.call('setNumber', z.serial, 'L2'); app.tick();
  const u = refusedWithoutWriting(app, mv.txId);
  assert.ok(u.message.indexOf('FXZVAF1 would get the number L2 back, but FXRQDPC holds it now, and a number belongs to one device at a school. Fix first: give FXRQDPC another number, or set FXZVAF1\u2019s number by hand.') >= 0, u.message);
  assert.deepStrictEqual(reasons(app.call('undoPreview', mv.txId).value), [['FXZVAF1', 'number', 'number']]);
});

test('a school move whose old school holds the number: the school is refused with the holder named (rules 39, 67)', () => {
  const app = fresh();
  const nhs = app.rows('Devices').find((d) => d.school === 'NHS' && d.role === 'spare');
  app.call('setRole', nhs.serial, 'library loaner', 'L1'); app.tick();
  const x = app.dev('FXW6W40');
  const mv = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L2' } }).value;
  app.tick();
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare');
  app.call('setRole', spare.serial, 'library loaner', 'L1'); app.tick();
  const u = refusedWithoutWriting(app, mv.txId);
  assert.ok(u.message.indexOf(x.serial + ' would go back to NPS, where FXZVAF1 already holds its number L2, and a number belongs to one device at a school. Fix first: give FXZVAF1 another number, or set ' + x.serial + '\u2019s school by hand.') >= 0, u.message);
  assert.ok(u.message.indexOf(x.serial + ' would get the number L1 back, but ' + spare.serial + ' holds it now') >= 0, 'and the number itself: ' + u.message);
});

test('a room a kiosk needs: both the room and the role forms say what is needed (rule 6)', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.room);
  const e = app.call('editDevice', spare.serial, { room: '101' }).value; app.tick();
  assert.ok(app.call('setRole', spare.serial, 'kiosk', '').value.ok); app.tick();
  const u = refusedWithoutWriting(app, e.txId);
  assert.ok(u.message.indexOf(spare.serial + ' would lose its room, and a kiosk needs one. Fix first: type a room for ' + spare.serial + ' on its page.') >= 0, u.message);
  // the role going back to a kiosk with no room
  const s2 = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.room && d.serial !== spare.serial);
  assert.ok(app.call('setRole', s2.serial, 'kiosk', '', { room: 'Cafeteria' }).value.ok); app.tick();
  const back = app.call('setRole', s2.serial, 'spare', '').value; app.tick();
  assert.ok(app.call('editDevice', s2.serial, { room: '' }).value.ok); app.tick();
  const u2 = refusedWithoutWriting(app, back.txId);
  assert.ok(u2.message.indexOf(s2.serial + ' would go back to being a kiosk, which needs a room, and it has none. Fix first: type a room for ' + s2.serial + ' on its page.') >= 0, u2.message);
});

test('a delete done again since: says the older delete is not the one that holds it, and points at the newer one (rules 8, 54)', () => {
  const app = fresh();
  const dev = owner(app);
  const del1 = app.call('deleteDevice', dev.serial, 'lost: first time').value; app.tick();
  assert.ok(app.call('undeleteDevice', dev.serial).value.ok); app.tick();
  assert.ok(app.call('deleteDevice', dev.serial, 'broken: second time', { warrantyOk: true }).value.ok); app.tick();
  const u = refusedWithoutWriting(app, del1.txId);
  assert.ok(u.message.indexOf(dev.serial + ' was deleted again since, so this older delete is not the one that holds it now. Fix first: undo the newer delete instead (it is in the Log).') >= 0, u.message);
});

test('a deleted device an older transaction would change: says it is deleted and to Undelete it first (rule 8)', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person);
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
  const as = app.call('assignDevice', spare.serial, kid.email).value; app.tick();
  assert.ok(app.call('deleteDevice', spare.serial, 'lost: bus').value.ok); app.tick();
  const u = refusedWithoutWriting(app, as.txId);
  assert.ok(u.message.indexOf(spare.serial + ' is deleted now, and nothing may change a deleted device. Fix first: Undelete it on its page.') >= 0, u.message);
  assert.deepStrictEqual(reasons(app.call('undoPreview', as.txId).value), [[spare.serial, '', 'deleted']]);
  // fix first, as told: Undelete it; then the Undo goes through for the bare spare it is now
  assert.ok(app.call('undeleteDevice', spare.serial).value.ok); app.tick();
  assert.ok(app.call('undoPreview', as.txId).value.refused.length === 0);
});

test('a retired school, a blank school and a blank role: each says what the device would end up with (rules 6, 45)', () => {
  const app = fresh(ADMIN);
  app.schools();
  const st = () => app.call('schoolsState').value.schools;
  assert.ok(!app.call('saveSchools', st().concat([{ code: 'TMP', name: 'Temp school' }])).error);
  assert.ok(app.call('addDevice', { serial: 'RVWTMP05', school: 'TMP', role: 'spare', model: 'Chromebook 3110' }).value.ok); app.tick();
  const mv = app.call('editDevice', 'RVWTMP05', { school: 'NPS' }, {}).value; app.tick();
  assert.ok(!app.call('saveSchools', st().filter((s) => s.code !== 'TMP')).error); app.tick();
  const u = refusedWithoutWriting(app, mv.txId);
  assert.ok(u.message.indexOf('RVWTMP05 would go back to the school TMP, which is not a school any more. Fix first: set the school of RVWTMP05 by hand on its page, or ask an admin to add the school again in Management \u2192 Schools.') >= 0, u.message);
  // no school: only a hand edit of the Sheet leaves a device without one, and Fill in is what gives it back
  const bare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'assigned' && d.person);
  app.byHand('Devices', bare.serial, { school: '' });
  const f = app.call('fillDevice', bare.serial, { school: 'NPS' }, {}).value; app.tick();
  const u2 = refusedWithoutWriting(app, f.txId);
  assert.ok(u2.message.indexOf(bare.serial + ' would have no school after this Undo, and every device needs a school and a role. Fix first: set the school of ' + bare.serial + ' by hand on its page.') >= 0, u2.message);
  // no role
  const sp = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.number && d.serial !== 'RVWTMP05');
  app.byHand('Devices', sp.serial, { role: '' }); // a hand edit: the save never leaves a device without a role
  const f2 = app.call('fillDevice', sp.serial, { role: 'spare' }, {}).value; app.tick();
  const u3 = refusedWithoutWriting(app, f2.txId);
  assert.ok(u3.message.indexOf(sp.serial + ' would have no role after this Undo, and every device needs a school and a role. Fix first: set the role of ' + sp.serial + ' by hand on its page.') >= 0, u3.message);
});

test('a delete whose Deleted_Devices row now names a school that is gone: the Undo says which tab and column to correct (rules 6, 45)', () => {
  const app = fresh(ADMIN);
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && !d.number);
  const del = app.call('deleteDevice', spare.serial, 'other: test', {}).value;
  app.byHand('Deleted_Devices', spare.serial, { school: 'ZZZ' }); // a hand edit: the save never writes a school that is not in Management \u2192 Schools
  app.tick();
  const u = refusedWithoutWriting(app, del.txId);
  assert.ok(u.message.indexOf(spare.serial + ' cannot come back: the School cell of its row in the Deleted_Devices tab names ZZZ, which is not in Management \u2192 Schools, and every device needs a school that exists. Fix first: an admin types a school code from Management \u2192 Schools in the School column of that row.') >= 0, u.message);
});

test('Undo of an Undo of an Add cannot bring the device back: it says to add it again', () => {
  const app = fresh();
  const add = app.call('addDevice', { serial: 'RVWBACK01', school: 'NPS', role: 'spare', model: 'OptiPlex 7090' }).value; app.tick();
  const un = app.call('undoTransaction', add.txId).value;
  assert.ok(un.ok, un.message); app.tick();
  const u = refusedWithoutWriting(app, un.txId);
  assert.ok(u.message.indexOf('RVWBACK01 is not in the master record any more (an Undo of its Add took it out, or an admin removed it for good), and an Undo cannot bring it back. Fix first: add it again from Search if it is needed.') >= 0, u.message);
  assert.strictEqual(app.dev('RVWBACK01'), undefined);
});

test('every reason is listed, for every device: two former users in one swap give a reason each', () => {
  const app = fresh();
  const p = app.people();
  const cbs = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && p[d.person] && p[d.person].role === 'student' &&
    app.rows('Devices').filter((x) => x.person === d.person).length === 1);
  const a = cbs[0], b = cbs[1];
  const s = app.call('swapDevices', a.serial, b.serial).value; app.tick();
  peopleNight(app, [a.person, b.person]);
  const pre = app.call('undoPreview', s.txId).value;
  assert.deepStrictEqual(pre.refused.map((r) => [r.serial, r.why]).sort(), [[a.serial, 'former'], [b.serial, 'former']].sort());
  const u = refusedWithoutWriting(app, s.txId);
  pre.refused.forEach((r) => assert.ok(u.message.indexOf(r.text) >= 0, r.text));
  assert.match(u.message, /You can also undo the other devices one at a time/);
});

test('a long list is cut in the message ("And 2 more") but the preview lists every reason', () => {
  const app = fresh();
  const reasonsIn = Array.from({ length: 8 }, (_, i) => ({ serial: 'FX' + i, field: 'room', why: 'room', text: 'FX' + i + ' has a reason.' }));
  const m = app.ctx.Actions.undoRefusalMessage_(reasonsIn, 8);
  assert.match(m, /FX5 has a reason\. And 2 more \(the preview lists every one\)\. You can also undo the other devices one at a time/);
  assert.ok(!m.includes('FX6 has a reason'));
});

test('a field that was only changed since is still just left alone, not a reason to refuse (rule 17)', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.room);
  const e = app.call('editDevice', spare.serial, { room: '101', notes: 'cart 3' }).value; app.tick();
  assert.ok(app.call('editDevice', spare.serial, { room: '102' }).value.ok); app.tick();
  const pre = app.call('undoPreview', e.txId).value;
  assert.deepStrictEqual(pre.refused, []);
  assert.deepStrictEqual(pre.devices[0].skipped.map((s) => [s.field, s.why]), [['room', undefined]]);
  const u = app.call('undoTransaction', e.txId).value;
  assert.ok(u.ok, u.message);
  assert.deepStrictEqual([app.dev(spare.serial).room, app.dev(spare.serial).notes], ['102', ''], 'the note went back, the room stayed');
});
