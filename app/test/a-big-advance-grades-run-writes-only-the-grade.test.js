// Advance grades is "Google Admin only: only the grade changes" (rule 64; the step's own text says so). Run on more devices than
// "Big change from" (every real class), it goes through the Waiting queue, and the drain must keep that promise: it writes the
// annotated user and location (the grade is part of them) and nothing else. A hand-typed Asset ID, notes or OU in Google Admin stay.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';

test('a big Advance grades run changes only the grade in Google Admin', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  app.district({ bigRun: '2' });
  const g = app.ctx.Services.gadmin();
  const P = {};
  app.rows('People').forEach((p) => { P[p.email] = p; });
  const classYear = (e) => app.ctx.Core.classYearFromEmail(e);
  const list = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && P[d.person] && P[d.person].role === 'student' && classYear(d.person) === 2034).slice(0, 3);
  assert.strictEqual(list.length, 3);
  list.forEach((d) => assert.ok(app.call('resyncDevice', d.serial).value.ok));
  // someone typed an Asset ID by hand in Google Admin on one of them; the nightly copy sees it
  const x = list[0].serial;
  g.patchDevice(x, { annotatedAssetId: 'TYPED-BY-HAND', notes: 'typed by hand' });
  runCopies(app, ['gadminDevices']);
  // the class goes up a grade (IIQ's summer rollover)
  const rows = app.ctx.Store.read('People').filter((p) => p.role === 'student' && classYear(p.email) === 2034);
  app.ctx.Store.commit({ updates: rows.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { grade: String(Number(p.grade) + 1) }) })) });
  const before = g.getDevice(x);
  const was = {};
  list.forEach((d) => { was[d.serial] = app.ctx.Services.gadmin().getDevice(d.serial).annotatedUser; });
  const r = app.call('runSummerWrite', 'advanceGrades', { school: 'NPS' }).value;
  assert.ok(r.ok, r.message);
  assert.ok(app.rows('Waiting').length >= 3, 'it went through the Waiting queue');
  drainQueue(app);
  const after = g.getDevice(x);
  assert.notStrictEqual(after.annotatedUser, before.annotatedUser, 'the grade was advanced');
  assert.strictEqual(after.annotatedAssetId, 'TYPED-BY-HAND');
  assert.strictEqual(after.notes, 'typed by hand');
  assert.strictEqual(after.orgUnitPath, before.orgUnitPath);
  const written = app.rows('Log').filter((l) => l.txId === r.txId && l.serial === x && l.system === 'GAdmin' && l.result === 'done').map((l) => l.field);
  assert.ok(written.length > 0);
  assert.deepStrictEqual(written.filter((f) => f !== 'annotatedUser' && f !== 'annotatedLocation'), [], 'only the grade fields are written');
});

test('the Undo of a big Advance grades run goes ahead while its writes still wait: it takes them out of the queue', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  app.district({ bigRun: '2' });
  const classYear = (e) => app.ctx.Core.classYearFromEmail(e);
  const P = {};
  app.rows('People').forEach((p) => { P[p.email] = p; });
  const list = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && P[d.person] && P[d.person].role === 'student' && classYear(d.person) === 2034).slice(0, 3);
  list.forEach((d) => assert.ok(app.call('resyncDevice', d.serial).value.ok));
  const rows = app.ctx.Store.read('People').filter((p) => p.role === 'student' && classYear(p.email) === 2034);
  app.ctx.Store.commit({ updates: rows.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { grade: String(Number(p.grade) + 1) }) })) });
  const was = {};
  list.forEach((d) => { was[d.serial] = app.ctx.Services.gadmin().getDevice(d.serial).annotatedUser; });
  const r = app.call('runSummerWrite', 'advanceGrades', { school: 'NPS' }).value;
  assert.ok(r.ok, r.message);
  assert.ok(app.rows('Waiting').length >= 3, 'the grade writes wait');
  assert.ok(!app.call('undoPreview', r.txId).value.blocked);
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(app.rows('Waiting').filter((w) => w.txId === r.txId).length, 0, 'none of the run\'s writes is left in the queue');
  drainQueue(app);
  list.forEach((d) => assert.strictEqual(app.ctx.Services.gadmin().getDevice(d.serial).annotatedUser, was[d.serial], d.serial + ': Google Admin was never sent the grade'));
});
