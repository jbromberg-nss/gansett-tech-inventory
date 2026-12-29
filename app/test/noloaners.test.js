// T66 (ADR-0005 rules 55 and 56): there is no repair status and loaners are not lent. Assigning a
// loaner asks first ("this becomes a personal device and frees <number>"); Change role to a loaner
// role takes the number the technician types; deleting a student's broken device offers a
// replacement (a free repair loaner or spare at the school) in the same transaction.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const WHEN = '2026-12-09T15:00:00.000Z';

function fresh() {
  const app = makeApp({ as: TECH });
  let clock = Date.parse(WHEN);
  app.ctx.now_ = () => new Date(clock);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').filter((d) => d.serial === s);
  runCopies(app);
  return app;
}
const free = (app, role, school) => app.rows('Devices').filter((d) => d.school === (school || 'NPS') && d.role === role && !d.person && app.g.getDevice(d.serial));
// A student with an assigned Chromebook at NPS that Google Admin knows and that has no warranty date.
function student(app) {
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && app.g.getDevice(x.serial) &&
    app.rows('People').some((p) => p.email === x.person && p.role === 'student'));
  assert.ok(d, 'the fixtures have an NPS student with a Chromebook');
  assert.strictEqual(app.call('editDevice', d.serial, { warrantyEnd: '' }).value.ok, true);
  return app.dev(d.serial);
}

test('there is no repair status: no Repair or Lent column, no repair actions, no overdue-repair check', () => {
  const app = fresh();
  ['Devices', 'Deleted_Devices'].forEach((tab) => {
    const head = app.ctx.Schema.tabs[tab];
    assert.ok(head.indexOf('Repair') < 0 && head.indexOf('Lent') < 0, tab + ' still has a Repair or Lent column: ' + head.join(','));
  });
  ['sendForRepair', 'backFromRepair', 'notFixable', 'repairText', 'parseRepair', 'parseLent'].forEach((n) => {
    assert.strictEqual(app.ctx.Actions[n], undefined, 'Actions.' + n + ' is still there');
  });
  ['sendForRepair', 'backFromRepair', 'notFixable'].forEach((n) => assert.strictEqual(typeof app.ctx[n], 'undefined', n + ' is still a page function'));
  assert.ok(!app.ctx.Audit.CHECKS.some((c) => c.id === 'overdue'), 'the overdue-repair check is still listed');
  const list = app.call('searchList', 'NPS').value;
  const sample = (list.devices || list.rows || list)[0];
  assert.ok(sample && sample.serial && !('inRepair' in sample) && !('lent' in sample), 'the list rows still carry inRepair or lent: ' + Object.keys(sample || {}).join(','));
});

// --- rule 55: assigning a loaner asks first -----------------------------------------------

['library loaner', 'repair loaner', 'sub loaner', 'staff loaner'].forEach((role) => {
  test('Assign on a ' + role + ' asks "this becomes a personal device and frees <number>", writes nothing until the technician agrees', () => {
    const app = fresh();
    const loaner = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === role && !d.person) ||
      (() => { // a role the fixtures lack: make one from a spare
        const sp = free(app, 'spare')[0];
        assert.strictEqual(app.call('setRole', sp.serial, role, '').value.ok, true);
        return app.dev(sp.serial);
      })();
    const who = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
    const asked = app.call('assignDevice', loaner.serial, who.email).value;
    assert.strictEqual(asked.ok, false);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(asked.personal)), { role: role, number: loaner.number || '', serial: loaner.serial });
    assert.strictEqual(app.dev(loaner.serial).person, '', 'nothing was written');
    assert.strictEqual(app.dev(loaner.serial).role, role);
    const done = app.call('assignDevice', loaner.serial, who.email, { personalOk: true }).value;
    assert.strictEqual(done.ok, true, JSON.stringify(done));
    const after = app.dev(loaner.serial);
    assert.deepStrictEqual([after.person, after.role, after.number], [who.email, 'assigned', ''], 'it is the student’s own device and its number is free');
  });
});

test('Assign on a spare, or on an assigned device, asks nothing', () => {
  const app = fresh();
  const who = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
  const spare = free(app, 'spare')[0];
  assert.strictEqual(app.call('assignDevice', spare.serial, who.email).value.ok, true);
  const mine = student(app);
  const other = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && p.email !== mine.person && p.email !== who.email && !app.rows('Devices').some((d) => d.person === p.email));
  assert.strictEqual(app.call('assignDevice', mine.serial, other.email).value.ok, true, 'reassigning an assigned device needs no confirm');
});

test('Assign on a loaner, personalOk and others: the freed number can be handed out at once', () => {
  const app = fresh();
  const loaner = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'library loaner' && d.number && !d.person);
  const who = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
  assert.strictEqual(app.call('assignDevice', loaner.serial, who.email, { personalOk: true }).value.ok, true);
  const sp = free(app, 'spare')[0];
  const r = app.call('setRole', sp.serial, 'library loaner', loaner.number).value;
  assert.strictEqual(r.ok, true, 'the number is free again: ' + JSON.stringify(r));
  assert.strictEqual(app.dev(sp.serial).number, loaner.number);
});

// --- rule 55: Change role to a loaner role takes a typed number ------------------------------

test('Change role to a loaner role uses the number typed; a number held by another device is refused; blank gives the next free one', () => {
  const app = fresh();
  const [a, b, c] = free(app, 'spare');
  const typed = app.call('setRole', a.serial, 'repair loaner', 'R88').value;
  assert.strictEqual(typed.ok, true, JSON.stringify(typed));
  assert.strictEqual(app.dev(a.serial).number, 'R88');
  const clash = app.call('setRole', b.serial, 'repair loaner', 'R88').value;
  assert.strictEqual(clash.ok, false);
  assert.strictEqual(clash.taken.serial, a.serial);
  const next = app.call('setRole', c.serial, 'repair loaner', '').value;
  assert.strictEqual(next.ok, true);
  assert.ok(/^R\d+$/.test(app.dev(c.serial).number), 'next free: ' + app.dev(c.serial).number);
});

// --- rule 56: deleting a student's broken device offers a replacement ------------------------

test('Delete with a replacement: the old device is deleted, the replacement becomes the student’s own device, one transaction, one Undo', () => {
  const app = fresh();
  const old = student(app);
  const rep = free(app, 'repair loaner').find((d) => d.number);
  const r = app.call('deleteDevice', old.serial, 'broken: cracked screen', { replacement: rep.serial, personalOk: true }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev(old.serial), undefined, 'the old device left inventory');
  assert.strictEqual(app.gone(old.serial).length, 1);
  const n = app.dev(rep.serial);
  assert.deepStrictEqual([n.person, n.role, n.number], [old.person, 'assigned', ''], 'the replacement is the student’s own device and frees its number');
  const log = app.rows('Log').filter((l) => l.txId === r.txId);
  assert.ok(log.some((l) => l.serial === old.serial) && log.some((l) => l.serial === rep.serial), 'both devices are in the one transaction');
  const gd = app.g.getDevice(rep.serial);
  assert.ok(String(gd.annotatedUser || '').indexOf(old.person) >= 0, 'Google Admin follows the replacement: ' + gd.annotatedUser);
  // one Undo puts both back
  const u = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  const back = app.dev(rep.serial);
  assert.deepStrictEqual([back.person, back.role, back.number], ['', 'repair loaner', rep.number], 'the replacement is a repair loaner again');
  assert.ok(app.dev(old.serial), 'the old device is back in inventory (as a bare spare, rule 9)');
});

test('Delete with a replacement: a spare works too, and a replacement that is not a free repair loaner or spare at the school is refused', () => {
  const app = fresh();
  const old = student(app);
  const sp = free(app, 'spare')[0];
  const lib = free(app, 'library loaner')[0];
  const refusal = (serial) => app.call('deleteDevice', old.serial, 'broken', { replacement: serial, personalOk: true }).value;
  assert.strictEqual(refusal(lib.serial).ok, false, 'a library loaner is not offered');
  assert.match(refusal(lib.serial).message, /free repair loaner or spare/);
  const busy = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && d.serial !== old.serial);
  assert.strictEqual(refusal(busy.serial).ok, false, 'someone else’s device is refused');
  const otherSchool = app.rows('Devices').find((d) => d.school !== 'NPS' && d.role === 'spare' && !d.person);
  assert.strictEqual(refusal(otherSchool.serial).ok, false, 'a spare at another school is refused');
  assert.strictEqual(refusal(old.serial).ok, false, 'the device itself is refused');
  assert.ok(app.dev(old.serial), 'nothing was deleted by a refusal');
  assert.strictEqual(app.call('deleteDevice', old.serial, 'broken', { replacement: sp.serial }).value.ok, true);
  assert.strictEqual(app.dev(sp.serial).person, old.person);
});

test('Delete with a replacement: the warranty warning comes first and writes nothing; "Delete anyway" then does both', () => {
  const app = fresh();
  const old = student(app);
  assert.strictEqual(app.call('editDevice', old.serial, { warrantyEnd: '2027-06-30' }).value.ok, true);
  const rep = free(app, 'repair loaner')[0];
  const w = app.call('deleteDevice', old.serial, 'broken', { replacement: rep.serial, personalOk: true }).value;
  assert.strictEqual(w.ok, false);
  assert.strictEqual(w.warranty, '2027-06-30');
  assert.ok(app.dev(old.serial) && !app.dev(rep.serial).person, 'the warning wrote nothing');
  const done = app.call('deleteDevice', old.serial, 'broken', { replacement: rep.serial, personalOk: true, warrantyOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.dev(rep.serial).person, old.person);
});

test('Delete with a replacement: a loaner replacement must be confirmed (personalOk), like any Assign on a loaner', () => {
  const app = fresh();
  const old = student(app);
  const rep = free(app, 'repair loaner').find((d) => d.number);
  const asked = app.call('deleteDevice', old.serial, 'broken', { replacement: rep.serial }).value;
  assert.strictEqual(asked.ok, false);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(asked.personal)), { role: 'repair loaner', number: rep.number, serial: rep.serial });
  assert.ok(app.dev(old.serial), 'nothing was deleted');
});

test('Delete with a replacement needs a user on the deleted device', () => {
  const app = fresh();
  const sp = free(app, 'spare');
  const r = app.call('deleteDevice', sp[0].serial, 'broken', { replacement: sp[1].serial }).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /no assigned user/);
  assert.ok(app.dev(sp[0].serial));
});
