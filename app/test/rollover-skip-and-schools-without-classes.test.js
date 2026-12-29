// Rule 86: "Skip this year" on a school's leaving-class steps keeps that school's per-device findings hidden for the school year, whatever
// the list's length, and a stray device (one not on the list) keeps its own. A leaving-class device recorded at a school that holds no
// classes (the out-of-district school) is in that school's own leaving step (review 4); only one with no school is named apart on every school's page.
// Rule 63 (decision D3): steps 1 and 6 place a student by the OU they sit in, not by IIQ's school.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function summer() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  return app;
}
const state = (app, school) => app.call('summerState', school).value;
const grads = (app) => {
  const S = app.ctx.Store, C = app.ctx.Core;
  return S.read('Devices').filter((d) => d.role === 'assigned' && d.school === 'NHS' && C.classYearFromEmail(d.person) === 2027);
};
const suspendClass = (app, year) => {
  const S = app.ctx.Store, C = app.ctx.Core;
  S.commit({ updates: S.read('People').filter((p) => C.classYearFromEmail(p.email) === year).map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { suspended: 'yes' }) })) });
};
const perDevice = (app, ids) => app.call('auditList', '').value.findings.filter((f) => !f.hidden && ids.has(f.serial) && !/^(idle|unused|lastLogin)$/.test(f.check));

test('Skip this year on the leaving-class steps hides that school\'s per-device findings, and a stray device keeps its own', () => {
  const app = summer();
  suspendClass(app, 2027);
  const list = grads(app), ids = new Set(list.map((d) => d.serial));
  assert.ok(list.length > 3);
  assert.ok(perDevice(app, ids).length > 0, 'before the skip each graduate has its own finding');
  assert.ok(app.call('summerStep', 'leavingSpares', 'skip', 'NHS').value.ok);
  assert.ok(app.call('summerStep', 'graduatedClass', 'skip', 'NHS').value.ok);
  assert.strictEqual(perDevice(app, ids).length, 0, 'hidden for the year');
  // A device recorded at another school (not on NHS's list) keeps its own findings.
  const S = app.ctx.Store, stray = list[0];
  S.commit({ updates: [{ tab: 'Devices', row: S.read('Devices').find((d) => d.serial === stray.serial)._row, record: Object.assign({}, stray, { school: 'NPS' }) }] });
  assert.ok(perDevice(app, new Set([stray.serial])).length > 0, 'a stray device is not on the list, so it keeps its own findings');
  // Clearing the skip brings the others back.
  assert.ok(app.call('summerStep', 'leavingSpares', '', 'NHS').value.ok);
  assert.ok(app.call('summerStep', 'graduatedClass', '', 'NHS').value.ok);
  assert.ok(perDevice(app, ids).length > 0);
});

test('a skip at one school hides only that school\'s devices', () => {
  const app = summer();
  suspendClass(app, 2027);
  const ids = new Set(grads(app).map((d) => d.serial));
  assert.ok(app.call('summerStep', 'leavingSpares', 'skip', 'NES').value.ok);
  assert.ok(perDevice(app, ids).length > 0, 'NES\'s skip does not hide NHS\'s graduates');
});

test('a leaving-class device recorded at a school that holds no classes (OOD) is in that school\'s own leaving step, not named apart; one with no school is named apart', () => {
  const app = summer();
  const x = state(app, 'NHS').steps.find((s) => s.id === 'leavingSpares').rows[0].serial;
  const S = app.ctx.Store, d = S.read('Devices').find((r) => r.serial === x);
  S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, { school: 'OOD' }) }] });
  ['NES', 'NPS', 'NHS'].forEach((code) => {
    const st = state(app, code);
    assert.ok(!st.steps.some((s) => (s.rows || []).some((r) => r.serial === x)), code + ' does not list it');
    assert.ok(!st.noSchool.some((r) => r.serial === x), code + ' does not name it apart: it has a school');
  });
  assert.ok(state(app, 'OOD').steps.find((s) => s.id === 'leavingSpares').rows.some((r) => r.serial === x), 'OOD lists it');
  app.byHand('Devices', x, { school: '' });
  const named = state(app, 'NES').noSchool.find((r) => r.serial === x);
  assert.ok(named, 'with no school at all it is named apart');
  assert.match(named.why, /^no school in the record/);
});

test('the graduated-accounts list places a student by the OU they sit in, not by IIQ\'s school (rule 63)', () => {
  const app = summer();
  const count = () => state(app, 'NHS').steps.find((x) => x.id === 'graduatedAccounts').counts.accounts;
  const before = count();
  assert.ok(before > 3);
  const S = app.ctx.Store, C = app.ctx.Core;
  const some = S.read('People').filter((p) => p.role === 'student' && C.classYearFromEmail(p.email) === 2027).slice(0, 3);
  S.commit({ updates: some.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { school: 'OOD' }) })) });
  assert.strictEqual(count(), before, 'IIQ says OOD but their OU is NHS\'s');
});
