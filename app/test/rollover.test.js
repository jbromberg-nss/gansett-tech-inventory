// Management → Rollover (T29): devices follow students to their new school,
// or stay as spares where ROLLOVER_STAY says so; leavers' devices become spares.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

// Next year's schools arrive with the nightly user copy; here, by hand.
function moveStudent(app, email, school) {
  const p = app.ctx.Store.read('People').find((x) => x.email === email);
  app.ctx.Store.commit({ updates: [{ tab: 'People', row: p._row, record: Object.assign({}, p, { school }) }] });
}

function setup(props) {
  const app = makeApp({ as: ADMIN, props });
  const people = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && people[x.person] && people[x.person].role === 'student' && people[x.person].school === 'NPS' && people[x.person].suspended !== 'yes');
  moveStudent(app, d.person, 'NHS');
  return { app, d };
}

test('dry run counts; Run moves the device with its student; Undo puts it back', () => {
  const { app, d } = setup();
  const p = app.call('previewRollover').value;
  const row = p.rows.find((r) => r.serial === d.serial);
  assert.deepStrictEqual([row.kind, row.from, row.to], ['follows', 'NPS', 'NHS']);
  assert.ok(p.counts['NPS → NHS: device follows'] >= 1);
  const leavers = p.rows.filter((r) => r.kind === 'leaver');
  const r = app.call('runRollover').value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.left, 0);
  const now = app.rows('Devices').find((x) => x.serial === d.serial);
  assert.deepStrictEqual([now.school, now.person], ['NHS', d.person]);
  leavers.forEach((l) => assert.strictEqual(app.rows('Devices').find((x) => x.serial === l.serial).role, 'spare'));
  assert.match(app.call('runRollover').value.message, /Nothing left/);
  assert.ok(app.call('undoTransaction', r.txId).value.ok);
  assert.strictEqual(app.rows('Devices').find((x) => x.serial === d.serial).school, 'NPS');
});

test('ROLLOVER_STAY keeps a school\'s devices: the device becomes a spare there', () => {
  const { app, d } = setup({ ROLLOVER_STAY: 'nps' });
  const row = app.call('previewRollover').value.rows.find((r) => r.serial === d.serial);
  assert.strictEqual(row.kind, 'stays');
  app.call('runRollover');
  const now = app.rows('Devices').find((x) => x.serial === d.serial);
  assert.deepStrictEqual([now.school, now.person, now.role], ['NPS', '', 'spare']);
});
