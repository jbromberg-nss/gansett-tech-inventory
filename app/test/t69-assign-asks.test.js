// T69 (ADR-0005 rules 69, 32, 55, and 5-9 and 17 on every path): every path that gives a device to a person
// asks the same questions: is the account suspended, is the student's school different (move the device?),
// is a loaner or lab station becoming personal. Audit's "give it to" lists leave suspended people out.
'use strict';

const assert = require('assert');
const { makeApp, runCopies, playNights } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin
const SUSPENDED = 'efittipaldi31@nssk12.org'; // an NPS student whose Google account is suspended
const NES_KID = 'asutil39@nssk12.org';        // an NES student with no device
const NPS_KID = 'mchilton33@nssk12.org';      // an NPS student

function fresh(as, nights) {
  const app = runCopies(makeApp({ as: ADMIN }));
  if (nights) playNights(app, nights);
  app.as(as || TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.person = (e) => app.rows('People').find((p) => p.email === e);
  app.audit = () => app.call('auditList', '').value;
  return app;
}
const spare = (app, school) => app.rows('Devices').find((d) => d.school === school && d.role === 'spare' && !d.person && app.g.getDevice(d.serial));
const find = (list, id) => list.findings.find((f) => f.id === id);

test('fixtures: a suspended NPS student, an NES student with no device', () => {
  const app = fresh();
  assert.strictEqual(app.person(SUSPENDED).suspended, 'yes');
  assert.strictEqual(app.person(NES_KID).school, 'NES');
  assert.ok(!app.rows('Devices').some((d) => d.person === NES_KID));
});

// --- the suspended question ---------------------------------------------------------------------

test('Assign to a suspended account asks first and writes nothing; "Assign anyway" assigns', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  const ask = app.call('assignDevice', d.serial, SUSPENDED, {}).value;
  assert.strictEqual(ask.ok, false);
  assert.ok(ask.suspended, 'the answer carries the suspended question');
  assert.strictEqual(ask.suspended.email, SUSPENDED);
  assert.match(ask.suspended.name, /Fittipaldi/);
  assert.strictEqual(app.dev(d.serial).person, '', 'nothing was written');
  const done = app.call('assignDevice', d.serial, SUSPENDED, { suspendedOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.dev(d.serial).person, SUSPENDED);
  assert.strictEqual(app.dev(d.serial).role, 'assigned');
});

test('a person who is not in the user list can never be assigned, whatever was confirmed (rule 5)', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  const r = app.call('assignDevice', d.serial, 'nobody.here@nssk12.org', { suspendedOk: true, schoolMove: 'move', personalOk: true });
  assert.ok(r.error || r.value.ok === false);
  assert.strictEqual(app.dev(d.serial).person, '');
});

// --- the school question ------------------------------------------------------------------------

test('Assign a device to a student at another school asks "move the device?" and writes nothing', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  const ask = app.call('assignDevice', d.serial, NES_KID, {}).value;
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual(Object.keys(ask.school).sort(), ['from', 'name', 'serial', 'to']);
  assert.strictEqual(ask.school.from, 'NPS');
  assert.strictEqual(ask.school.to, 'NES');
  assert.strictEqual(app.dev(d.serial).school, 'NPS');
  assert.strictEqual(app.dev(d.serial).person, '');
});

test('"Move it" moves the device to the student\'s school and assigns it; one Undo takes both back (rule 17)', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  const done = app.call('assignDevice', d.serial, NES_KID, { schoolMove: 'move' }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.dev(d.serial).school, 'NES');
  assert.strictEqual(app.dev(d.serial).person, NES_KID);
  assert.strictEqual(app.dev(d.serial).number, '');
  const undo = app.call('undoTransaction', done.txId).value;
  assert.strictEqual(undo.ok, true, JSON.stringify(undo));
  assert.strictEqual(app.dev(d.serial).school, 'NPS');
  assert.strictEqual(app.dev(d.serial).person, '');
  assert.strictEqual(app.dev(d.serial).role, 'spare');
});

test('"Keep it here" assigns without moving', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  const done = app.call('assignDevice', d.serial, NES_KID, { schoolMove: 'keep' }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.dev(d.serial).school, 'NPS');
  assert.strictEqual(app.dev(d.serial).person, NES_KID);
});

test('a student at the same school, and staff at any school, are not asked about the school', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  assert.strictEqual(app.call('assignDevice', d.serial, NPS_KID, {}).value.ok, true, 'same school: no question');
  const e = app.rows('Devices').find((x) => x.school === 'NES' && x.role === 'spare' && !x.person && app.g.getDevice(x.serial));
  const staffElsewhere = 'tstallard@nssk12.org'; // NPS staff, given an NES device
  assert.strictEqual(app.person(staffElsewhere).role, 'staff');
  const r = app.call('assignDevice', e.serial, staffElsewhere, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev(e.serial).school, 'NES', 'staff move between schools: the device stays');
});

test('the questions come in one order: suspended, then school, then personal', () => {
  const app = fresh();
  const loaner = app.rows('Devices').find((x) => x.school === 'NPS' && /loaner/.test(x.role) && !x.person && app.g.getDevice(x.serial));
  assert.ok(loaner, 'the fixtures have an NPS loaner');
  // a suspended NPS student: suspended first, then (same school) the loaner question
  let r = app.call('assignDevice', loaner.serial, SUSPENDED, {}).value;
  assert.ok(r.suspended && !r.personal);
  r = app.call('assignDevice', loaner.serial, SUSPENDED, { suspendedOk: true }).value;
  assert.ok(r.personal && !r.suspended);
  // an NES student: school first, then the loaner question
  r = app.call('assignDevice', loaner.serial, NES_KID, {}).value;
  assert.ok(r.school && !r.personal);
  r = app.call('assignDevice', loaner.serial, NES_KID, { schoolMove: 'move' }).value;
  assert.ok(r.personal);
  assert.strictEqual(app.dev(loaner.serial).person, '', 'nothing written while questions are open');
  r = app.call('assignDevice', loaner.serial, NES_KID, { schoolMove: 'move', personalOk: true }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev(loaner.serial).school, 'NES');
  assert.strictEqual(app.dev(loaner.serial).number, '');
});

test('assigning a deleted device is still refused, with every answer given (rules 7, 8)', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  assert.strictEqual(app.call('deleteDevice', d.serial, 'broken: cracked', { warrantyOk: true }).value.ok, true);
  const r = app.call('assignDevice', d.serial, NES_KID, { suspendedOk: true, schoolMove: 'move', personalOk: true });
  assert.ok(r.error || r.value.ok === false);
  assert.strictEqual(app.dev(d.serial), undefined);
  assert.strictEqual(app.rows('Deleted_Devices').filter((a) => a.serial === d.serial).length, 1, 'still deleted, still bare');
});

test('a move to a student\'s school keeps rule 9: the device stays one record, the user has the device they were given', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  app.call('assignDevice', d.serial, NES_KID, { schoolMove: 'move' });
  assert.strictEqual(app.rows('Devices').filter((x) => x.serial === d.serial).length, 1);
  assert.strictEqual(app.rows('Devices').filter((x) => x.person === NES_KID).length, 1);
});

// --- Audit "give it to" lists leave suspended people out -------------------------------------

function suspend(app, email) {
  const r = app.ctx.Store.read('People').find((p) => p.email === email);
  app.ctx.Store.commit({ updates: [{ tab: 'People', row: r._row, record: Object.assign({}, r, { suspended: 'yes' }) }] });
}
const gives = (f, email) => (f.fixes || []).filter((x) => x.fn === 'assignDevice' && x.args[1] === email);

test('spare in use: "Assign to <user>" is offered, and left out when the user is suspended', () => {
  const app = fresh();
  const f = find(app.audit(), 'spare:FXAEG3D');
  const who = f.fixes[0].args[1];
  assert.strictEqual(gives(f, who).length, 1, 'control: offered to an active user');
  suspend(app, who);
  const g = find(app.audit(), 'spare:FXAEG3D');
  assert.ok(!g || gives(g, who).length === 0, 'not offered for a suspended user');
});

test('annotated: "Assign to <the user Google names>" is left out when that account is suspended', () => {
  const app = fresh();
  const f = find(app.audit(), 'annotated:FX1CHTJ');
  const who = f.other;
  assert.strictEqual(gives(f, who).length, 1, 'control');
  suspend(app, who);
  const g = find(app.audit(), 'annotated:FX1CHTJ');
  assert.ok(g, 'the finding stays');
  assert.strictEqual(gives(g, who).length, 0);
  assert.ok(g.fixes.some((x) => x.fn === 'resyncDevice'), 'writing the record to Google Admin is still offered');
});

test('lost with a spare: "Give <owner> spare and delete lost" is left out when the owner is suspended; Delete lost stays', () => {
  const app = fresh();
  const f = find(app.audit(), 'lost:FXEG1TH');
  assert.match(f.fixes[0].label, /^Give .* spare .* and delete lost FXEG1TH$/);
  const owner = app.dev('FXEG1TH').person;
  suspend(app, owner);
  const g = find(app.audit(), 'lost:FXEG1TH');
  assert.deepStrictEqual(g.fixes.map((x) => x.label), ['Delete lost FXEG1TH']);
});

test('wrong device: "Assign <device> to <user>" is left out when the user is suspended', () => {
  const app = fresh(TECH, 7);
  const id = 'wrong:hkovalainen31@nssk12.org';
  assert.ok((find(app.audit(), id).fixes || []).length === 1, 'control');
  suspend(app, 'hkovalainen31@nssk12.org');
  const g = find(app.audit(), id);
  assert.ok(!g || (g.fixes || []).length === 0);
});

test('the other "give it to" fixes (pdqUser, pdqName) never name a suspended person either', () => {
  const app = fresh();
  app.rows('People').filter((p) => p.role === 'staff').forEach((p) => suspend(app, p.email));
  fixesWithAssign(app.audit()).forEach(({ f, x }) => {
    const p = app.person(x.args[1]);
    assert.ok(!p || p.suspended !== 'yes', f.id + ' offers to give a device to suspended ' + x.args[1]);
  });
});

function fixesWithAssign(list) {
  const out = [];
  list.findings.forEach((f) => (f.fixes || []).forEach((x) => { if (x.fn === 'assignDevice') out.push({ f, x }); }));
  return out;
}

test('the page list used by the picker marks a suspended person so the technician sees it before picking', () => {
  const app = fresh();
  const list = app.call('searchList', '').value;
  const people = list.people || [];
  assert.strictEqual(people.find((p) => p.email === SUSPENDED).suspended, true);
});

// --- T16 / T69: a technician's sign-in is not the laptop's user ---------------------------------

test('pdqUser ignores a technician who signed in to a staff laptop (T16)', () => {
  const app = fresh();
  const S = app.ctx.Store;
  const w = S.read('PDQ_Copy').find((x) => x.serial === 'FXSK2LU'); // hbird's laptop
  assert.ok(w && app.dev('FXSK2LU').person === 'hbird@nssk12.org');
  const set = (user) => { const r = S.read('PDQ_Copy').find((x) => x.serial === 'FXSK2LU'); S.commit({ updates: [{ tab: 'PDQ_Copy', row: r._row, record: Object.assign({}, r, { lastUser: user }) }] }); };
  set('jvowles'); // another staff member: the finding is raised
  assert.ok(find(app.audit(), 'pdqUser:FXSK2LU'), 'control: another teacher signed in');
  set('astella'); // Andrea Stella is a technician
  assert.ok(!find(app.audit(), 'pdqUser:FXSK2LU'), 'a technician signing in raises nothing');
});

// --- Swap out gives a device to a person too: a loaner asks (rule 55) -----------------------------

test('Swap out onto a loaner asks "make it a personal device" and writes nothing until answered', () => {
  const app = fresh();
  const loaner = app.rows('Devices').find((x) => x.school === 'NPS' && /loaner/.test(x.role) && !x.person && app.g.getDevice(x.serial));
  const mine = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person === NPS_KID) ||
    app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && app.person(x.person).role === 'student');
  const r = app.call('swapOut', mine.person, mine.serial, loaner.serial, {}).value;
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.personal.serial, loaner.serial);
  assert.strictEqual(app.dev(loaner.serial).person, '');
  assert.strictEqual(app.dev(mine.serial).person, mine.person);
  const done = app.call('swapOut', mine.person, mine.serial, loaner.serial, { personalOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.deepStrictEqual([app.dev(loaner.serial).person, app.dev(loaner.serial).role, app.dev(loaner.serial).number], [mine.person, 'assigned', '']);
  assert.strictEqual(app.dev(mine.serial).role, 'spare');
});
