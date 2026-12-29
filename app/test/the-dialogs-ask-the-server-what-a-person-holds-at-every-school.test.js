// The page's dialogs get what they need from the server when they open (Dialogs.js), not from the list the page holds. This file checks the server half:
// the people and devices of every school, one device as it is now, the other devices a person holds at every school (rules 66, 69), a refusal that asks
// again when the person holds a device the technician was not shown, and the check of a change whose answer never came (changedSince).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

function fresh() {
  const app = makeApp({ as: TECH });
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.facts = (...a) => app.call('dialogFacts', ...a).value;
  return app;
}
const put = (app, serial, fields) => {
  const S = app.ctx.Store, d = S.read('Devices').find((x) => x.serial === serial);
  S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, fields) }] });
};
// a student at NPS who holds one device at NES (another school), and an NPS spare to give them
function setup(app) {
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && !app.rows('Devices').some((d) => d.person === p.email));
  const far = app.rows('Devices').find((d) => d.school === 'NES' && d.role === 'spare' && !d.person);
  const spare = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person);
  put(app, far.serial, { person: kid.email, role: 'assigned' });
  return { kid, far, spare };
}

test('a person\'s other devices come from the server at every school, with the stamp each had', () => {
  const app = fresh();
  const { kid, far, spare } = setup(app);
  const h = app.facts('holds', kid.email, spare.serial);
  assert.strictEqual(h.name, (kid.firstName + ' ' + kid.lastName).trim());
  assert.strictEqual(h.role, 'student');
  assert.deepStrictEqual(h.devices.map((d) => [d.serial, d.school]), [[far.serial, 'NES']], 'a device at another school is listed');
  assert.strictEqual(h.devices[0].updated, app.dev(far.serial).updated);
  assert.deepStrictEqual(app.facts('holds', kid.email, far.serial).devices, [], 'the device being given is left out');
});

test('the people and the devices of every school, and one device as it is now, are one call each', () => {
  const app = fresh();
  const all = app.facts('assign', app.rows('Devices')[0].serial);
  assert.strictEqual(all.people.length, app.rows('People').length, 'every person, at every school');
  assert.deepStrictEqual(Object.keys(all.people[0]).sort(), ['email', 'grade', 'name', 'role', 'school', 'secondId', 'suspended', 'transition'].sort());
  assert.strictEqual(all.device.inInventory, true);
  const d = app.facts('devices', '').devices;
  assert.deepStrictEqual([...new Set(d.map((x) => x.school))].sort(), [...new Set(app.rows('Devices').map((x) => x.school))].sort(), 'devices at every school');
  assert.strictEqual(app.facts('device', 'NOSUCH123').device.inInventory, false);
  assert.ok(app.call('dialogFacts', 'nothing').error, 'a dialog cannot ask for anything else');
});

test('a person who holds another device by the time it is written is asked about again, and no device the technician was not shown is made a spare', () => {
  const app = fresh();
  const { kid, far, spare } = setup(app);
  const shown = [far.serial];
  // a colleague gives the same student a second device after the question was answered
  const late = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'spare' && !d.person && d.serial !== spare.serial);
  put(app, late.serial, { person: kid.email, role: 'assigned' });
  const r = app.call('assignDevice', spare.serial, kid.email, { others: 'spare', othersNamed: shown, schoolMove: 'keep' }).value;
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.othersAgain.devices.map((d) => d.serial).sort(), [far.serial, late.serial].sort(), 'asked about everything the person holds now');
  assert.strictEqual(app.dev(spare.serial).person, '', 'nothing was written');
  assert.strictEqual(app.dev(late.serial).role, 'assigned');
  // answered with the full list: the write goes ahead and spares exactly those
  const ok = app.call('assignDevice', spare.serial, kid.email, { others: 'spare', othersNamed: [far.serial, late.serial], schoolMove: 'keep' }).value;
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.deepStrictEqual([app.dev(far.serial).role, app.dev(late.serial).role, app.dev(spare.serial).person], ['spare', 'spare', kid.email]);
});

test('without othersNamed the answer is taken as before: every other device of the person is spared', () => {
  const app = fresh();
  const { kid, far, spare } = setup(app);
  const r = app.call('assignDevice', spare.serial, kid.email, { others: 'spare', schoolMove: 'keep' }).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(app.dev(far.serial).role, 'spare');
});

test('the check of a change whose answer never came: a device whose record is at the old stamp has not changed; one that moved says who, when and what', () => {
  const app = fresh();
  const { kid, spare } = setup(app);
  const stamp = app.dev(spare.serial).updated;
  const same = app.call('changedSince', { [spare.serial]: stamp }, [spare.serial]).value;
  assert.deepStrictEqual([same.changedCount, same.changed, same.gone, same.same], [0, [], [], 1], 'nothing changed: the change was not saved');
  app.tick && app.tick();
  const done = app.call('assignDevice', spare.serial, kid.email, { schoolMove: 'keep' }).value;
  assert.ok(done.ok, JSON.stringify(done));
  const after = app.call('changedSince', { [spare.serial]: stamp }).value;
  assert.strictEqual(after.changedCount, 1);
  assert.strictEqual(after.changed[0].serial, spare.serial);
  assert.strictEqual(after.changed[0].by, TECH);
  assert.strictEqual(after.changed[0].action, 'Assign');
  const none = app.call('changedSince', {}, [spare.serial]).value;
  assert.strictEqual(none.latest[0].serial, spare.serial, 'a device the page held no stamp for is answered with its newest change');
  assert.strictEqual(none.latest[0].by, TECH);
  assert.deepStrictEqual(app.call('changedSince', { NOSUCH123: 'x' }).value.gone, ['NOSUCH123']);
});

test('the dialogs\' questions only read: the record and the Log are as they were', () => {
  const app = fresh();
  const { kid, far, spare } = setup(app);
  const snap = () => JSON.stringify([app.rows('Devices'), app.rows('Log').length]);
  const before = snap();
  app.facts('assign', spare.serial); app.facts('devices', spare.serial); app.facts('holds', kid.email, spare.serial); app.facts('device', far.serial);
  app.call('changedSince', { [spare.serial]: 'x' }, [far.serial]);
  assert.strictEqual(snap(), before);
});
