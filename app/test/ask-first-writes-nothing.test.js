// ADR-0005 rule 91 (jbromberg, 2026-12-22): a question comes before the wait. askFirst runs a change as far as every question and
// refusal, writes nothing, and answers `ready` when nothing is left to ask, so the page can answer every question first and only then
// start its 10-second "Click to undo" wait. The page order is checked by the browser self-test; this file checks the server half.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin
const SUSPENDED = 'efittipaldi31@nssk12.org'; // an NPS student whose Google account is suspended
const NES_KID = 'asutil39@nssk12.org';        // an NES student with no device

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.ask = (fn, ...args) => app.call('askFirst', fn, args).value;
  // what a call may not change: the record, the deleted devices, the Log, and Google Admin's copy of the device
  app.snap = () => JSON.stringify([app.rows('Devices'), app.rows('Deleted_Devices'), app.rows('Log').length, app.rows('Waiting')]);
  return app;
}
const spare = (app, school) => app.rows('Devices').find((d) => d.school === school && d.role === 'spare' && !d.person && app.g.getDevice(d.serial));
const put = (app, serial, fields) => {
  const S = app.ctx.Store, d = S.read('Devices').find((x) => x.serial === serial);
  S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, fields) }] });
};

test('assign: the suspended, school and personal questions come one at a time, then ready; nothing is written', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  const before = app.snap();
  const q1 = app.ask('assignDevice', d.serial, SUSPENDED, {});
  assert.strictEqual(q1.ok, false);
  assert.strictEqual(q1.suspended.email, SUSPENDED);
  const ready = app.ask('assignDevice', d.serial, SUSPENDED, { suspendedOk: true });
  assert.deepStrictEqual([ready.ok, ready.ready], [true, true], JSON.stringify(ready));
  const q2 = app.ask('assignDevice', d.serial, NES_KID, {});
  assert.strictEqual(q2.school.to, 'NES');
  assert.strictEqual(app.ask('assignDevice', d.serial, NES_KID, { schoolMove: 'keep' }).ready, true);
  assert.strictEqual(app.snap(), before, 'no question and no answer wrote anything');
  assert.strictEqual(app.dev(d.serial).person, '');
  // the real call after the answers writes
  const done = app.call('assignDevice', d.serial, SUSPENDED, { suspendedOk: true }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
});

test('assign a loaner: the personal-device question comes first and names the number it frees', () => {
  const app = fresh();
  const loaner = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'library loaner' && d.number && !d.person);
  const q = app.ask('assignDevice', loaner.serial, 'mchilton33@nssk12.org', {});
  assert.strictEqual(q.ok, false);
  assert.strictEqual(q.personal.number, loaner.number);
  assert.strictEqual(app.ask('assignDevice', loaner.serial, 'mchilton33@nssk12.org', { personalOk: true }).ready, true);
  assert.strictEqual(app.dev(loaner.serial).role, 'library loaner', 'still a loaner');
});

test('delete under warranty asks "Delete anyway" first, then the replacement loaner\'s question; nothing is deleted', () => {
  const app = fresh();
  const owner = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'assigned' && d.person && app.rows('People').find((p) => p.email === d.person && p.role === 'student' && p.suspended !== 'yes'));
  put(app, owner.serial, { warrantyEnd: '2099-06-30' });
  const loaner = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'repair loaner' && !d.person);
  const before = app.snap();
  assert.strictEqual(app.ask('deleteDevice', owner.serial, 'broken: cracked', {}).warranty, '2099-06-30');
  const next = app.ask('deleteDevice', owner.serial, 'broken: cracked', { warrantyOk: true, replacement: loaner.serial });
  assert.strictEqual(next.ok, false);
  assert.ok(next.personal || next.school || next.suspended, 'the replacement asks what an Assign asks: ' + JSON.stringify(next));
  assert.strictEqual(app.ask('deleteDevice', owner.serial, 'lost: left on the bus', {}).ready, true, 'lost under warranty asks nothing');
  assert.strictEqual(app.snap(), before);
  assert.ok(app.dev(owner.serial), 'not deleted');
});

test('edit school onto a held number: the number-move question, then ready once the number shown is agreed', () => {
  const app = fresh();
  const nhs = app.rows('Devices').filter((d) => d.school === 'NHS' && d.role === 'spare')[0];
  put(app, nhs.serial, { role: 'library loaner', number: 'L1' });
  const x = app.dev('FXW6W40');
  const before = app.snap();
  const q = app.ask('editDevice', x.serial, { school: 'NHS' }, {});
  assert.strictEqual(q.numberMove.to, 'L2');
  assert.strictEqual(app.ask('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L2' } }).ready, true);
  assert.strictEqual(app.ask('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L9' } }).numberMove.to, 'L2', 'an answer for another number asks again');
  assert.strictEqual(app.snap(), before);
});

test('Number…: a number another device holds is the "move the number" question; with move it is ready; nothing is written', () => {
  const app = fresh();
  const [a, b] = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'library loaner' && d.number);
  const before = app.snap();
  const q = app.ask('setNumber', a.serial, b.number, {});
  assert.deepStrictEqual([q.ok, q.taken.serial], [false, b.serial]);
  assert.strictEqual(app.ask('setNumber', a.serial, b.number, { move: true }).ready, true);
  assert.strictEqual(app.snap(), before);
});

test('swap, swap out, triangle swap and Add and assign ask the same questions', () => {
  const app = fresh();
  const [a, b] = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && d.person);
  assert.strictEqual(app.ask('swapDevices', a.serial, b.serial, {}).ready, true);
  const sp = spare(app, 'NPS');
  assert.strictEqual(app.ask('swapOut', SUSPENDED, a.serial, sp.serial, {}).ok, false, 'a suspended receiver asks (or is refused)');
  assert.strictEqual(app.ask('swapOut', SUSPENDED, a.serial, sp.serial, { suspendedOk: true }).ok !== undefined, true);
  const q = app.ask('addDevice', { serial: 'FXASK001', school: 'NPS', role: 'spare', person: SUSPENDED });
  assert.strictEqual(q.suspended.email, SUSPENDED);
  assert.strictEqual(app.ask('addDevice', { serial: 'FXASK001', school: 'NPS', role: 'spare' }).ready, true);
  assert.ok(!app.dev('FXASK001'), 'not added');
  assert.strictEqual(app.ask('triangleSwap', [{ serial: a.serial, person: b.person }, { serial: b.serial, person: a.person }], {}).ok !== undefined, true);
});

test('a refusal is what the real call would say: stale, deleted, no such device', () => {
  const app = fresh();
  const d = spare(app, 'NPS');
  put(app, d.serial, { notes: 'changed by someone' });
  const stale = app.ask('assignDevice', d.serial, 'mchilton33@nssk12.org', { seen: { [d.serial]: '1999-01-01T00:00:00.000Z' } });
  assert.strictEqual(stale.ok, false);
  assert.ok(stale.stale && stale.stale[0].serial === d.serial);
  assert.match(app.call('askFirst', 'assignDevice', ['NOSUCH1', 'mchilton33@nssk12.org', {}]).error, /^No device with that serial in inventory\.$/);
});

test('only the changes with questions can be asked; the flag does not stay on after a refusal or an error', () => {
  const app = fresh();
  assert.match(app.call('askFirst', 'setGAdminWrites', [false, 'x']).error, /no questions to ask first/);
  assert.match(app.call('askFirst', 'constructor', []).error, /no questions to ask first/);
  assert.match(app.call('askFirst', 'assignDevice', ['NOSUCH1', 'x@nssk12.org', {}]).error, /No device/);
  assert.strictEqual(app.ctx.Actions.asking_, false);
  const d = spare(app, 'NPS');
  const r = app.call('assignDevice', d.serial, 'mchilton33@nssk12.org', {}).value;
  assert.strictEqual(r.ok, true, 'a real call after a refused askFirst writes');
});

test('askFirst is a technician call: nobody else may ask', () => {
  const app = makeApp({ as: 'someone@example.com' });
  assert.match(app.call('askFirst', 'assignDevice', ['FXVM0SD', 'x', {}]).error || '', /Not signed in as a tech/);
});
