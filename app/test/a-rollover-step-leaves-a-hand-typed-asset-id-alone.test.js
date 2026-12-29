// "Only what changed" (D9, 2026-12-28) in the summer steps that write to Google Admin (rule 64): "Devices of the leaving classes become
// spares" writes the annotated user (the District's spare text), the location, the OU and the history, and "Advance grades" writes the
// grade in the annotated user and location. Neither writes the Asset ID: one typed by hand in Google Admin stays.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const SEPT = '2027-09-02'; // summer 2027 is over: the class of 2027 has graduated

function summer() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date(SEPT + 'T12:00:00Z');
  app.g = app.ctx.Services.gadmin();
  return app;
}
const classOf = (app, email) => app.ctx.Core.classYearFromEmail(email);
const peopleBy = (app) => Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
const doneFields = (app, txId, serial) => app.rows('Log').filter((l) => l.txId === txId && l.serial === serial && l.system === 'GAdmin' && l.result === 'done').map((l) => l.field).sort();

test('the leaving-class step makes spares and leaves a hand-typed Asset ID alone', () => {
  const app = summer();
  const step = app.call('summerState', 'NHS').value.steps.find((s) => s.id === 'leavingSpares');
  const list = step.rows.filter((r) => !r.problem);
  assert.ok(list.length >= 2, 'there are graduates\' devices to hand back');
  list.forEach((r) => assert.ok(app.call('resyncDevice', r.serial, {}).value.ok !== undefined)); // the tool has written these devices before
  const typed = list.slice(0, 2).map((r) => r.serial);
  typed.forEach((s) => app.g.patchDevice(s, { annotatedAssetId: 'HAND-' + s.slice(-3) }));
  runCopies(app, ['gadminDevices']); // the queue works from the nightly copy, which now shows them
  const r = app.call('runSummerWrite', 'leavingSpares', { school: 'NHS' }).value;
  assert.ok(r.ok, r.message);
  drainQueue(app);
  typed.forEach((s) => {
    const g = app.g.getDevice(s);
    assert.strictEqual(g.annotatedAssetId, 'HAND-' + s.slice(-3), s + ' kept its hand-typed Asset ID');
    assert.match(g.annotatedUser, /^Spare from Class of \d{4}$/);
    assert.ok(!doneFields(app, r.txId, s).includes('annotatedAssetId'), doneFields(app, r.txId, s).join());
  });
});

test('Advance grades (a run small enough to write at once) changes only the grade and leaves a hand-typed Asset ID, notes and OU alone', () => {
  const app = summer();
  const P = peopleBy(app);
  const list = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && P[d.person] && P[d.person].role === 'student' && classOf(app, d.person) === 2034).slice(0, 3);
  assert.strictEqual(list.length, 3);
  list.forEach((d) => assert.ok(app.call('resyncDevice', d.serial, {}).value.ok));
  const x = list[0].serial;
  app.g.patchDevice(x, { annotatedAssetId: 'TYPED-BY-HAND', notes: 'typed by hand' });
  const ou = app.g.getDevice(x).orgUnitPath;
  const people = app.ctx.Store.read('People').filter((p) => p.role === 'student' && classOf(app, p.email) === 2034);
  app.ctx.Store.commit({ updates: people.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { grade: String(Number(p.grade) + 1) }) })) });
  const r = app.call('runSummerWrite', 'advanceGrades', { school: 'NPS' }).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(app.rows('Waiting').length, 0, 'it wrote at once, not through the queue');
  const g = app.g.getDevice(x);
  assert.strictEqual(g.annotatedAssetId, 'TYPED-BY-HAND');
  assert.strictEqual(g.notes, 'typed by hand');
  assert.strictEqual(g.orgUnitPath, ou);
  assert.deepStrictEqual(doneFields(app, r.txId, x).filter((f) => f !== 'annotatedUser' && f !== 'annotatedLocation'), []);
  assert.ok(doneFields(app, r.txId, x).length > 0, 'the grade was written');
});
