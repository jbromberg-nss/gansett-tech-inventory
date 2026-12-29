// "Only what changed" (D9, 2026-12-28) in the Waiting queue: a row remembers which Google fields it is for; a device with several rows
// gets the union of their fields, each value worked out from the record at the moment of writing; a field that failed stays queued and is
// not forgotten when a later change touches other fields; rows the older code left in the tab still drain, and only for what they listed.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}
const active = (app, d) => { const x = app.g.getDevice(d.serial); return !!x && x.status === 'ACTIVE'; };
const assignedList = (app, n) => app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && active(app, d)).slice(0, n);
// Devices that can hold a room (an assigned device has none, owner decision 2026-12-28): lab stations at NPS that Google Admin knows.
const labList = (app, n) => app.rows('Devices').filter((d) => d.role === 'lab station' && d.school === 'NPS' && active(app, d)).slice(0, n);
const loaner = (app) => app.rows('Devices').find((d) => d.role === 'library loaner' && d.school === 'NPS' && d.number && !d.person && active(app, d));
const fieldsOfRow = (w) => JSON.parse(w.fields);
const waitingOf = (app, serial) => app.rows('Waiting').filter((w) => w.serial === serial);
// The tool has written the annotated fields of these devices before (so Audit can tell a hand change from a field never written).
const written = (app, list) => list.forEach((d) => assert.ok(app.call('resyncDevice', d.serial, {}).value.ok));
// Rewrites the Fields cell of one Waiting row, found by its device and transaction (app.rows has no row numbers; Store.read has).
const rewriteRow = (app, w, fields) => {
  const row = app.ctx.Store.read('Waiting').find((x) => x.serial === w.serial && x.txId === w.txId);
  assert.ok(row, 'the Waiting row is there');
  app.ctx.Store.commit({ updates: [{ tab: 'Waiting', row: row._row, record: Object.assign({}, row, { fields }) }] });
  assert.strictEqual(app.rows('Waiting').find((x) => x.serial === w.serial && x.txId === w.txId).fields, fields, 'the cell holds what the test wrote');
};
const doneFields = (app, txId, serial) => app.rows('Log').filter((l) => l.txId === txId && l.serial === serial && l.system === 'GAdmin' && l.result === 'done').map((l) => l.field).sort();

test('a bulk change run through the queue writes only the fields it changes: a hand-typed Asset ID stays', () => {
  const app = fresh();
  app.district({ bigRun: '2' });
  const list = labList(app, 3);
  written(app, list);
  list.forEach((d) => app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-' + d.serial.slice(-3) }));
  runCopies(app, ['gadminDevices']); // the queue works from the nightly copy, which now shows the hand-typed values
  const r = app.call('runBulk', 'room', '14', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok, JSON.stringify(r));
  const rows = app.rows('Waiting');
  assert.ok(rows.length >= 3, 'it went through the Waiting queue');
  rows.forEach((w) => assert.deepStrictEqual(fieldsOfRow(w).gf, ['notes'], 'the row says which Google fields it is for'));
  drainQueue(app);
  list.forEach((d) => {
    const g = app.g.getDevice(d.serial);
    assert.strictEqual(g.annotatedAssetId, 'HAND-' + d.serial.slice(-3));
    assert.match(g.notes, /Room 14/);
    assert.deepStrictEqual(doneFields(app, r.txId, d.serial), ['notes']);
  });
});

test('a bulk unassign through the queue writes the user, location, OU and history of each device, and not a hand-typed Asset ID', () => {
  const app = fresh();
  app.district({ bigRun: '2' });
  const list = assignedList(app, 3);
  written(app, list);
  list.forEach((d) => app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED' }));
  runCopies(app, ['gadminDevices']);
  const r = app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value;
  assert.ok(r.ok, JSON.stringify(r));
  drainQueue(app);
  list.forEach((d) => {
    const g = app.g.getDevice(d.serial);
    assert.strictEqual(g.annotatedUser || '', '');
    assert.strictEqual(g.annotatedAssetId, 'HAND-TYPED');
    assert.ok(!doneFields(app, r.txId, d.serial).includes('annotatedAssetId'));
    assert.ok(doneFields(app, r.txId, d.serial).includes('annotatedUser'));
  });
});

test('several queued changes of one device write the union of their fields, from the record as it is when they are written', () => {
  const app = fresh();
  const d = loaner(app);
  written(app, [d]);
  app.call('setGAdminWrites', false, 'test: hold the writes');
  const a = app.call('editDevice', d.serial, { notes: 'first words' }, {}).value;
  app.tick();
  const b = app.call('setNumber', d.serial, '77', {}).value;
  app.tick();
  const c = app.call('editDevice', d.serial, { notes: 'second words' }, {}).value; // newer than the first: only this text may land
  assert.ok(a.ok && b.ok && c.ok);
  const rows = waitingOf(app, d.serial);
  assert.deepStrictEqual(rows.map((w) => fieldsOfRow(w).gf).sort(), [['annotatedAssetId', 'notes'], ['notes'], ['notes']]);
  app.g.patchDevice(d.serial, { annotatedUser: 'typed by hand', annotatedLocation: 'typed place' });
  runCopies(app, ['gadminDevices']);
  app.call('setGAdminWrites', true);
  drainQueue(app);
  const g = app.g.getDevice(d.serial);
  assert.strictEqual(g.annotatedAssetId, app.dev(d.serial).number);
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(g.notes), 'second words');
  assert.strictEqual(g.annotatedUser, 'typed by hand');
  assert.strictEqual(g.annotatedLocation, 'typed place');
  assert.strictEqual(app.rows('Waiting').filter((w) => w.serial === d.serial).length, 0, 'every row of the device is finished');
});

test('a field that failed stays queued, and a later change to other fields does not make the queue forget it', () => {
  const app = fresh();
  const d = loaner(app);
  written(app, [d]);
  app.call('setGAdminWrites', false, 'test: hold the writes');
  assert.ok(app.call('editDevice', d.serial, { notes: 'words that must land' }, {}).value.ok);
  app.call('setGAdminWrites', true);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  const first = app.call('catchUpGAdmin').value;
  assert.strictEqual(first.failed, 1, JSON.stringify(first));
  let rows = waitingOf(app, d.serial);
  assert.strictEqual(rows.length, 1, 'the failed row stays');
  assert.match(rows[0].error, /refused/i);
  assert.deepStrictEqual(fieldsOfRow(rows[0]).gf, ['notes']);
  assert.notStrictEqual(app.ctx.Plan.deviceNotesPart(app.g.getDevice(d.serial).notes), 'words that must land');
  // a later change, to the number only, waits as well and is for the Asset ID
  app.call('setGAdminWrites', false, 'test: hold the writes again');
  app.tick();
  assert.ok(app.call('setNumber', d.serial, '78', {}).value.ok);
  rows = waitingOf(app, d.serial);
  assert.strictEqual(rows.length, 2);
  app.call('setGAdminWrites', true);
  const second = app.call('catchUpGAdmin').value;
  assert.strictEqual(second.failed || 0, 0, JSON.stringify(second));
  const g = app.g.getDevice(d.serial);
  assert.strictEqual(app.ctx.Plan.deviceNotesPart(g.notes), 'words that must land', 'the field that failed is written now');
  assert.strictEqual(g.annotatedAssetId, app.dev(d.serial).number);
  assert.strictEqual(app.rows('Waiting').filter((w) => w.serial === d.serial).length, 0);
});

test('Approve all does not hold back a device whose waiting write has no annotated user in it', () => {
  const app = fresh();
  const d = labList(app, 1)[0];
  written(app, [d]);
  app.district({ needApproval: 'yes' });
  app.g.patchDevice(d.serial, { annotatedUser: 'astella@nssk12.org' }); // Google Admin names someone else
  runCopies(app, ['gadminDevices']);
  assert.ok(app.call('editDevice', d.serial, { room: '9' }, {}).value.ok);
  const w = waitingOf(app, d.serial);
  assert.strictEqual(w.length, 1);
  assert.strictEqual(w[0].approval, 'wait');
  const r = app.call('approveWaiting', null).value;
  assert.strictEqual(r.heldBack, 0, 'a room edit cannot write the annotated user, so there is nothing to look at first');
  assert.strictEqual(r.changed, 1);
});

test('the device page names the Google fields the tool has queued, so it does not call them differences', () => {
  const app = fresh();
  const d = assignedList(app, 1)[0];
  app.call('setGAdminWrites', false, 'test: hold the writes');
  assert.ok(app.call('editDevice', d.serial, { notes: 'queued words' }, {}).value.ok);
  assert.deepStrictEqual(app.call('devicePage', d.serial).value.queuedFields, ['notes']);
});

// --- rows the older code left in the Waiting tab -------------------------------------------------------------------------------

test('a row from the older code (no field list) drains and writes only the fields it listed', () => {
  const app = fresh();
  const d = labList(app, 1)[0];
  written(app, [d]);
  app.call('setGAdminWrites', false, 'test: hold the writes');
  const r = app.call('editDevice', d.serial, { room: '3' }, {}).value;
  assert.ok(r.ok);
  const w = waitingOf(app, d.serial)[0];
  const old = fieldsOfRow(w);
  delete old.gf; delete old.nt; // what the older code wrote: the Google fields that differed, no more
  rewriteRow(app, w, JSON.stringify(old));
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED', annotatedUser: 'typed by hand' });
  runCopies(app, ['gadminDevices']); // the drain works from the nightly copy, which now shows the hand-typed values
  app.call('setGAdminWrites', true);
  drainQueue(app);
  const g = app.g.getDevice(d.serial);
  assert.match(g.notes, /Room 3/);
  assert.strictEqual(g.annotatedAssetId, 'HAND-TYPED');
  assert.strictEqual(g.annotatedUser, 'typed by hand');
  assert.strictEqual(app.rows('Waiting').length, 0);
});

test('a row of the older code that lists no field, or cannot be read, is the whole device as it was written then', () => {
  const app = fresh();
  const d = labList(app, 1)[0];
  written(app, [d]);
  app.call('setGAdminWrites', false, 'test: hold the writes');
  assert.ok(app.call('editDevice', d.serial, { room: '3' }, {}).value.ok);
  const w = waitingOf(app, d.serial)[0];
  rewriteRow(app, w, 'not json');
  app.g.patchDevice(d.serial, { annotatedAssetId: 'HAND-TYPED' });
  runCopies(app, ['gadminDevices']); // the drain works from the nightly copy
  app.call('setGAdminWrites', true);
  drainQueue(app);
  assert.strictEqual(app.g.getDevice(d.serial).annotatedAssetId || '', app.dev(d.serial).number || '', 'the whole record, as the older code wrote it');
  assert.strictEqual(app.rows('Waiting').length, 0);
});

test('a grade-only row of the older code writes the grade and nothing else', () => {
  const app = fresh();
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  app.district({ bigRun: '2' });
  const classYear = (e) => app.ctx.Core.classYearFromEmail(e);
  const P = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  const list = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === 'NPS' && d.person && P[d.person] && P[d.person].role === 'student' && classYear(d.person) === 2034).slice(0, 3);
  written(app, list);
  const x = list[0].serial;
  app.g.patchDevice(x, { annotatedAssetId: 'TYPED-BY-HAND', notes: 'typed by hand' });
  runCopies(app, ['gadminDevices']);
  const rows = app.ctx.Store.read('People').filter((p) => p.role === 'student' && classYear(p.email) === 2034);
  app.ctx.Store.commit({ updates: rows.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { grade: String(Number(p.grade) + 1) }) })) });
  const run = app.call('runSummerWrite', 'advanceGrades', { school: 'NPS' }).value;
  assert.ok(run.ok, run.message);
  app.rows('Waiting').forEach((w) => {
    const f = fieldsOfRow(w);
    assert.deepStrictEqual(f.gf, ['annotatedUser', 'annotatedLocation'], 'the new rows say what they are for');
    delete f.gf; // the older rows said only that they were the grade's (g)
    rewriteRow(app, w, JSON.stringify(f));
  });
  drainQueue(app);
  const g = app.g.getDevice(x);
  assert.strictEqual(g.annotatedAssetId, 'TYPED-BY-HAND');
  assert.strictEqual(g.notes, 'typed by hand');
  assert.ok(doneFields(app, run.txId, x).length > 0);
  assert.deepStrictEqual(doneFields(app, run.txId, x).filter((f) => f !== 'annotatedUser' && f !== 'annotatedLocation'), []);
});
