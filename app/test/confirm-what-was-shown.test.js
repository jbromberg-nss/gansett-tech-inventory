// A confirm writes what the technician was shown, or asks again. After an ask the technician answers, and the answer
// re-plans inside the lock, where the data may have moved on. An answer that stands for a value the technician saw
// (the number a device will take at its new school, the devices a bulk delete named as under warranty) carries that
// value, and a re-plan that would write something else is refused with a fresh ask, writing nothing.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').find((d) => d.serial === s);
  return app;
}
const plain = (x) => JSON.parse(JSON.stringify(x));
// Another technician's change that lands between the ask and the confirm: a field set on a device straight in the record.
function put(app, serial, fields) {
  const S = app.ctx.Store, d = S.read('Devices').find((x) => x.serial === serial);
  S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, fields) }] });
}

// --- the number a device takes at its new school -------------------------------------------------------

// FXW6W40 is NPS library loaner L1; an NHS device holds L1 too, so moving it asks and offers the next free number there.
function clash(app) {
  const nhs = app.rows('Devices').filter((d) => d.school === 'NHS' && d.role === 'spare')[0];
  put(app, nhs.serial, { role: 'library loaner', number: 'L1' }); // the same role holds the number against it (numbers lane)
  return { x: app.dev('FXW6W40'), nhs, spare2: app.rows('Devices').filter((d) => d.school === 'NHS' && d.role === 'spare')[1] };
}

test('Edit school onto a held number asks first and names the number; the answer carries that number and the write follows it', () => {
  const app = fresh();
  const { x } = clash(app);
  const ask = app.call('editDevice', x.serial, { school: 'NHS' }, {}).value;
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.numberMove.to, 'L2');
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NPS', 'L1'], 'a question writes nothing');
  const r = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L2' } }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NHS', 'L2']);
});

test('the number shown was taken by another device before the confirm: the confirm is refused with a fresh ask, and nothing is written', () => {
  const app = fresh();
  const { x, spare2 } = clash(app);
  const ask = app.call('editDevice', x.serial, { school: 'NHS' }, {}).value;
  assert.strictEqual(ask.numberMove.to, 'L2');
  put(app, spare2.serial, { role: 'library loaner', number: 'L2' }); // someone else takes L2 at NHS meanwhile
  const log = app.rows('Log').length;
  const again = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L2' } }).value;
  assert.strictEqual(again.ok, false);
  assert.strictEqual(again.numberMove.to, 'L3', 'the fresh ask names the number it would take now');
  assert.match(again.message, /L3/);
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NPS', 'L1'], 'the device did not move');
  assert.strictEqual(app.rows('Log').length, log, 'nothing was logged');
  const done = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: { to: 'L3' } }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(app.dev(x.serial).number, 'L3');
});

test('a bare "yes" does not cover a number: it asks again, naming the number', () => {
  const app = fresh();
  const { x } = clash(app);
  [true, 'L2', {}, { to: '' }, { to: 'L9' }].forEach((answer) => {
    const r = app.call('editDevice', x.serial, { school: 'NHS' }, { numberOk: answer }).value;
    assert.strictEqual(r.ok, false, JSON.stringify(answer) + ' was taken as the answer');
    assert.strictEqual(r.numberMove.to, 'L2');
  });
  assert.deepStrictEqual([app.dev(x.serial).school, app.dev(x.serial).number], ['NPS', 'L1']);
});

test('Fill in a school asks the same way: the number shown is the number written', () => {
  const app = fresh();
  // a row with no school: only a hand edit of the Sheet makes one
  app.byHand('Devices', { serial: 'FILLNUM1', school: '', role: 'library loaner', number: 'L1', person: '', room: '', model: 'Dell 3120', notes: '', warrantyEnd: '', mac: '', updated: '', name: '' });
  const ask = app.call('fillDevice', 'FILLNUM1', { school: 'NPS' }, {}).value;
  assert.strictEqual(ask.ok, false);
  assert.strictEqual(ask.numberMove.to, 'L26');
  assert.strictEqual(app.call('fillDevice', 'FILLNUM1', { school: 'NPS' }, { numberOk: { to: 'L1' } }).value.ok, false);
  assert.strictEqual(app.call('fillDevice', 'FILLNUM1', { school: 'NPS' }, { numberOk: { to: 'L26' } }).value.ok, true);
  assert.strictEqual(app.dev('FILLNUM1').number, 'L26');
});

// --- a bulk delete's "Delete anyway" covers the devices it named --------------------------------------------

const spares = (app) => app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare' && !d.person);

test('Bulk delete: "Delete anyway" for the devices the preview named does not cover one that came under warranty since', () => {
  const app = fresh(ADMIN);
  const [a, b, c] = spares(app);
  app.call('editDevice', a.serial, { warrantyEnd: '2099-06-30' });
  const list = [a, b, c].map((d) => d.serial).join(' ');
  const p = app.call('previewBulk', 'delete', 'e-waste pickup', list).value;
  assert.deepStrictEqual(plain(p.warranty), [{ serial: a.serial, date: '2099-06-30' }]);
  const shown = p.warranty.map((w) => w.serial);
  app.call('editDevice', b.serial, { warrantyEnd: '2099-07-31' }); // the weekly Dell check lands a date on b before the admin confirms
  const log = app.rows('Log').length;
  const refused = app.call('runBulk', 'delete', 'e-waste pickup', list, { warrantyOk: shown }).value;
  assert.strictEqual(refused.ok, false);
  assert.deepStrictEqual(plain(refused.warrantyDevices).sort(), [a.serial, b.serial].sort(), 'the fresh ask names both');
  assert.ok(app.dev(a.serial) && app.dev(b.serial) && app.dev(c.serial), 'nothing was deleted');
  assert.strictEqual(app.rows('Log').length, log, 'nothing was logged');
  const done = app.call('runBulk', 'delete', 'e-waste pickup', list, { warrantyOk: refused.warrantyDevices }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.ok(!app.dev(a.serial) && !app.dev(b.serial) && !app.dev(c.serial));
  const warned = app.rows('Log').filter((l) => l.txId === done.txId && l.system === 'Record' && l.field === 'warranty').map((l) => l.serial).sort();
  assert.deepStrictEqual(warned, [a.serial, b.serial].sort(), 'the Log records each confirm');
});

test('Bulk delete: a bare "yes" no longer covers every device; the confirm lists the devices', () => {
  const app = fresh(ADMIN);
  const [a, b] = spares(app);
  app.call('editDevice', a.serial, { warrantyEnd: '2099-06-30' });
  const list = a.serial + ' ' + b.serial;
  [true, [], [b.serial]].forEach((answer) => {
    const r = app.call('runBulk', 'delete', 'e-waste pickup', list, { warrantyOk: answer }).value;
    assert.strictEqual(r.ok, false, JSON.stringify(answer));
    assert.deepStrictEqual(plain(r.warrantyDevices), [a.serial]);
  });
  assert.ok(app.dev(a.serial) && app.dev(b.serial));
  // naming more devices than are under warranty now is fine: the admin accepted the warning for each of them
  const done = app.call('runBulk', 'delete', 'e-waste pickup', list, { warrantyOk: [a.serial, b.serial, 'FXSOMEONEELSE'] }).value;
  assert.strictEqual(done.ok, true, JSON.stringify(done));
});

test('Bulk delete with nothing under warranty needs no answer, and an empty list is the right answer to give', () => {
  const app = fresh(ADMIN);
  const [a, b] = spares(app);
  assert.strictEqual(app.call('runBulk', 'delete', 'lost: cart 4', a.serial).value.ok, true);
  assert.strictEqual(app.call('runBulk', 'delete', 'e-waste pickup', b.serial, { warrantyOk: [] }).value.ok, true);
});
