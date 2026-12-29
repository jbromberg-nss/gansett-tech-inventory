// Review 4 (use), minor 6, and the lead's decision: a graduated student whose school is the out-of-district one (OOD holds no classes) has a
// device that every June the wizard used to name apart as "has no school in the record ... set the school first", which was false (it has
// OOD) and left nothing to do. Now the device is listed in OOD's own leaving step, like any graduate's; only a device with no school, or a
// school the Schools tab does not have, is named apart, and the page prints the server's own reason for each.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const page = fs.readFileSync(path.join(__dirname, '../apps-script/Index.html'), 'utf8');

function summer() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.today('2027-09-02');
  return app;
}
const state = (app, school) => app.call('summerState', school).value;
const move = (app, serial, school) => {
  const S = app.ctx.Store, d = S.read('Devices').find((r) => r.serial === serial);
  S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, { school }) }] });
};
const firstLeaving = (app) => state(app, 'NHS').steps.find((s) => s.id === 'leavingSpares').rows[0].serial;

test('a leaving device at OOD is in OOD\'s leaving step and in no other school\'s, and OOD is one of the school buttons', () => {
  const app = summer();
  const x = firstLeaving(app);
  move(app, x, 'OOD');
  const ood = state(app, 'OOD');
  assert.strictEqual(ood.school, 'OOD');
  assert.ok(ood.schools.some((s) => s.code === 'OOD'), 'a button for OOD');
  const rows = ood.steps.find((s) => s.id === 'leavingSpares').rows;
  assert.ok(rows.some((r) => r.serial === x), 'listed');
  assert.ok(!rows.find((r) => r.serial === x).problem, 'it can be run');
  ['NES', 'NPS', 'NHS'].forEach((code) => assert.ok(!state(app, code).steps.some((s) => (s.rows || []).some((r) => r.serial === x)), code + ' does not list it'));
  assert.ok(!ood.noSchool.some((r) => r.serial === x), 'and it is not "named apart"');
});

test('the step can be run for OOD, and writes that device like any graduate\'s', () => {
  const app = summer();
  const x = firstLeaving(app);
  move(app, x, 'OOD');
  const r = app.call('runSummerWrite', 'leavingSpares', { school: 'OOD' }).value;
  assert.ok(r && r.ok, JSON.stringify(r));
  const d = app.rows('Devices').find((v) => v.serial === x);
  assert.deepStrictEqual([d.role, d.person, d.school], ['spare', '', 'OOD']);
  assert.ok(app.call('undoTransaction', r.txId).value.ok, 'one Undo for the run, as for any school');
  assert.strictEqual(app.rows('Devices').find((v) => v.serial === x).role, 'assigned');
});

test('Audit counts the OOD device with OOD\'s step and the Rollover page asks for OOD without an error', () => {
  const app = summer();
  const x = firstLeaving(app);
  move(app, x, 'OOD');
  assert.ok(!state(app, 'OOD').problem);
  const f = app.call('auditList', '').value.findings.filter((q) => q.serial === x || /^summer:leavingSpares:OOD:/.test(q.id));
  assert.ok(f.length >= 1, 'it is not lost from Audit');
});

test('a device with no school, or a school the Schools tab no longer has, is still named apart, with its own reason', () => {
  const app = summer();
  const serials = state(app, 'NHS').steps.find((s) => s.id === 'leavingSpares').rows.slice(0, 2).map((r) => r.serial);
  app.byHand('Devices', serials[0], { school: '' });
  app.byHand('Devices', serials[1], { school: 'GONE' });
  const named = state(app, 'NES').noSchool;
  const a = named.find((r) => r.serial === serials[0]), b = named.find((r) => r.serial === serials[1]);
  assert.match(a.why, /^no school in the record/);
  assert.match(b.why, /^GONE is not a school in Management \u2192 Schools/);
  assert.ok(named.every((r) => !['NES', 'NPS', 'NHS', 'CO', 'OOD'].includes(r.school)), 'no device that has a school of the district is called schoolless');
});

test('the page prints the server\'s reason for each group instead of one sentence for all', () => {
  assert.ok(!/has no school in the record, so no school/.test(page), 'the fixed sentence is gone');
  assert.ok(/noSchoolHtml\(R\.noSchool/.test(page) && /esc\(w\) \+ '\. '/.test(page), 'the reason comes from the entry');
});
