// Undo of the summer step "Advance grades" writes only Google Admin, but it still reads the record first
// (ADR-0005 rules 8, 17 and 54): a device deleted since whose Google Admin text the Undo would rewrite (its blank was
// refused) refuses the whole Undo, with the reason; a device whose user is someone else now is left alone (changed since).
// A Google Admin read that fails is "could not check", never "changed since". With Google Admin writes off the Undo waits
// in the queue like every write (its row carries the old text itself), and Advance grades with writes off queues every
// device in turn instead of the same first part again and again.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const SEPT = '2027-09-02';

function summer() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date(SEPT + 'T12:00:00Z');
  app.g = app.ctx.Services.gadmin();
  app.live = (s) => app.g.getDevice(s);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}
const classOf = (app, email) => app.ctx.Core.classYearFromEmail(email);
// Devices of one class whose Google Admin text matches the record, then the class goes up a grade (IIQ's summer rollover).
function readyToAdvance(app, year, n) {
  const P = {}; app.rows('People').forEach((p) => { P[p.email] = p; });
  const list = app.rows('Devices').filter((d) => d.role === 'assigned' && d.school && d.person && P[d.person] && P[d.person].role === 'student' && classOf(app, d.person) === year).slice(0, n);
  list.forEach((d) => assert.ok(app.call('resyncDevice', d.serial).value.ok, d.serial));
  const S = app.ctx.Store;
  const rows = S.read('People').filter((p) => p.role === 'student' && classOf(app, p.email) === year);
  S.commit({ updates: rows.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { grade: String(Number(p.grade) + 1) }) })) });
  return list;
}
// Each school has its own run (T82): the class of 2034 is at NPS, the graduates at NHS.
const run = (app, opts) => app.call('runSummerWrite', 'advanceGrades', Object.assign({ school: 'NPS' }, opts || {})).value;
const texts = (app, serial) => { const g = app.live(serial); return [g.annotatedUser, g.annotatedLocation]; };

test('Undo of Advance grades is refused when a device deleted since would get its Google Admin text rewritten: nothing is written, and the reason is plain (rules 8, 17, 54)', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 3);
  const was = {}; list.forEach((d) => { was[d.serial] = texts(app, d.serial); });
  const r = run(app);
  assert.ok(r.ok && r.txId, r.message);
  const advanced = {}; list.forEach((d) => { advanced[d.serial] = texts(app, d.serial); });
  const victim = list[0].serial;
  // The delete's blank and its deprovision are both refused once (rule 83 deprovisions even when the blank is refused): the device
  // stays ACTIVE in Google Admin with its advanced text (rule 58 holds it).
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevice', status: 403, times: 1 });
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'deprovisionDevice', status: 500, times: 1 });
  const del = app.call('deleteDevice', victim, 'other: test').value;
  assert.ok(del.ok, del.message);
  assert.ok(app.rows('Deleted_Devices').some((x) => x.serial === victim));
  advanced[victim] = texts(app, victim);
  assert.notDeepStrictEqual(advanced[victim], was[victim], 'it still carries the advanced grade');
  const pre = app.call('undoPreview', r.txId).value;
  assert.deepStrictEqual(pre.refused.map((x) => [x.serial, x.why]), [[victim, 'deleted']]);
  const before = app.rows('Log').length;
  const u = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(u.ok, false);
  assert.match(u.message, /^Nothing was undone, because putting this back would break a rule\. /);
  assert.ok(u.message.indexOf(victim + ' was deleted after this run, but Google Admin still shows it active with the grade the run wrote') >= 0, u.message);
  assert.match(u.message, /Fix first: use Retry Google Admin for \S+ on its page so the blank takes, then undo again/);
  list.forEach((d) => assert.deepStrictEqual(texts(app, d.serial), advanced[d.serial], d.serial + ' was not touched'));
  assert.strictEqual(app.rows('Log').length, before, 'a refused Undo writes nothing');
  // fix first: Retry Google Admin blanks and deprovisions it; the Undo then goes back for the others and leaves the deleted one
  assert.ok(app.call('resyncDevice', victim).value.ok);
  assert.strictEqual(app.live(victim).status, 'DEPROVISIONED');
  const again = app.call('undoTransaction', r.txId).value;
  assert.ok(again.ok, again.message);
  assert.deepStrictEqual(texts(app, list[1].serial), was[list[1].serial], 'the others go back');
  assert.ok(!app.rows('Log').filter((l) => l.txId === again.txId).some((l) => l.serial === victim), 'nothing about the deleted one in the Undo\'s transaction');
});

test('Undo of Advance grades leaves a device alone whose user is someone else now', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 3);
  const was = {}; list.forEach((d) => { was[d.serial] = texts(app, d.serial); });
  const r = run(app);
  assert.ok(r.ok, r.message);
  const other = list[0];
  const P = {}; app.rows('People').forEach((p) => { P[p.email] = p; });
  const held = new Set(app.rows('Devices').filter((d) => d.person).map((d) => d.person));
  const heir = app.rows('People').find((p) => p.role === 'student' && p.transition !== 'yes' && p.suspended !== 'yes' && classOf(app, p.email) === 2033 && !held.has(p.email));
  assert.ok(heir, 'a student holding no device');
  assert.ok(app.call('assignDevice', other.serial, heir.email, { schoolMove: 'keep' }).value.ok);
  const now = texts(app, other.serial);
  const pre = app.call('undoPreview', r.txId).value;
  assert.strictEqual(pre.gadmin.skip.person, 1);
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  assert.deepStrictEqual(texts(app, other.serial), now, 'the new user\'s text is not replaced by the old user\'s grade');
  assert.deepStrictEqual(texts(app, list[1].serial), was[list[1].serial]);
});

test('a Google Admin read that fails is "could not check", not "changed since": the preview and the Undo say so, and the Log records the failed read', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 3);
  const was = {}; list.forEach((d) => { was[d.serial] = texts(app, d.serial); });
  const r = run(app);
  assert.ok(r.ok, r.message);
  const advanced = {}; list.forEach((d) => { advanced[d.serial] = texts(app, d.serial); });
  const g = app.g, real = g.getDevice;
  g.getDevice = function () { const e = new Error('Service unavailable'); e.status = 503; throw e; };
  try {
    const pre = app.call('undoPreview', r.txId).value;
    assert.strictEqual(pre.gadmin.skip.unread, 3);
    assert.strictEqual(pre.gadmin.back, 0);
    const u = app.call('undoTransaction', r.txId).value;
    assert.strictEqual(u.ok, false);
    assert.match(u.message, /Google Admin did not answer for 3 devices/);
    assert.ok(!/changed since/.test(u.message), u.message);
  } finally { g.getDevice = real; }
  list.forEach((d) => assert.deepStrictEqual(texts(app, d.serial), advanced[d.serial], 'nothing was written'));
  const logged = app.rows('Log').filter((l) => /^Undo Summer: Advance grades/.test(l.action) && l.field === 'read');
  assert.strictEqual(logged.length, 3);
  assert.ok(logged.every((l) => l.result === 'unknown'));
  // once Google Admin answers, the same Undo finishes the job
  app.ctx.now_ = () => new Date(SEPT + 'T12:05:00Z');
  const again = app.call('undoTransaction', r.txId).value;
  assert.ok(again.ok, again.message);
  list.forEach((d) => assert.deepStrictEqual(texts(app, d.serial), was[d.serial]));
});

test('when only some reads fail, the rest go back and the message says how many were not checked', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 3);
  const was = {}; list.forEach((d) => { was[d.serial] = texts(app, d.serial); });
  const r = run(app);
  assert.ok(r.ok, r.message);
  const g = app.g, real = g.getDevice, bad = list[1].serial;
  g.getDevice = function (s) { if (s === bad) { const e = new Error('Service unavailable'); e.status = 503; throw e; } return real.apply(g, arguments); };
  let u;
  try { u = app.call('undoTransaction', r.txId).value; } finally { g.getDevice = real; }
  assert.ok(u.ok, u.message);
  assert.deepStrictEqual(texts(app, list[0].serial), was[list[0].serial]);
  assert.deepStrictEqual(texts(app, list[2].serial), was[list[2].serial]);
  assert.notDeepStrictEqual(texts(app, bad), was[bad], 'the unread one is still advanced');
  assert.match(u.message, /Google Admin did not answer for 1 device\b/);
});

test('with Google Admin writes off the Undo waits in the queue like any write, says so, and writes the old text (not the record\'s new grade) once writes are on', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 3);
  const was = {}; list.forEach((d) => { was[d.serial] = texts(app, d.serial); });
  const r = run(app);
  assert.ok(r.ok, r.message);
  const advanced = {}; list.forEach((d) => { advanced[d.serial] = texts(app, d.serial); });
  assert.ok(app.call('setGAdminWrites', false, 'testing').value);
  const pre = app.call('undoPreview', r.txId).value;
  assert.strictEqual(pre.writesOn, false);
  assert.strictEqual(pre.blocked, '', 'nothing stops it: it waits like every write');
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  assert.match(u.message, /Google Admin waits: writes are off/);
  assert.doesNotMatch(u.message, /Saved in the master record/);
  assert.strictEqual(app.rows('Waiting').length, list.length, 'one waiting write for each device');
  assert.ok(app.rows('Log').filter((l) => l.txId === u.txId && l.system === 'GAdmin' && l.result === 'waiting').length >= list.length, 'the Log says what waits, from the save');
  list.forEach((d) => assert.deepStrictEqual(texts(app, d.serial), advanced[d.serial], 'nothing was sent'));
  // writes back on: the catch-up writes the old text, which the Undo carries (a plain queued write would carry the record\'s new grade)
  assert.ok(app.call('setGAdminWrites', true).value);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
  list.forEach((d) => assert.deepStrictEqual(texts(app, d.serial), was[d.serial], d.serial + ' has the old text back'));
});

test('an Undo of Advance grades that Google Admin does not answer is in the queue as the answer says, and the catch-up writes it', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 3);
  const was = {}; list.forEach((d) => { was[d.serial] = texts(app, d.serial); });
  const r = run(app);
  assert.ok(r.ok, r.message);
  const bad = list.map((d) => d.serial);
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'patchDevices', status: 503, times: 1 });
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  assert.match(u.message, /^The master record did not change\. Google Admin may not have taken .*stay in the queue/);
  assert.strictEqual(app.rows('Waiting').length, bad.length, 'they are in the queue: the message is true');
  assert.ok(app.call('catchUpGAdmin').value.ok);
  assert.strictEqual(app.rows('Waiting').length, 0);
  list.forEach((d) => assert.deepStrictEqual(texts(app, d.serial), was[d.serial]));
});

test('a text typed in Google Admin since the run is not overwritten by a queued Undo of Advance grades', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 2);
  const r = run(app);
  assert.ok(r.ok, r.message);
  assert.ok(app.call('setGAdminWrites', false, 'testing').value);
  assert.ok(app.call('undoTransaction', r.txId).value.ok);
  const typed = 'typed by hand';
  app.g.patchDevice(list[0].serial, { annotatedLocation: typed });
  assert.ok(app.call('setGAdminWrites', true).value);
  drainQueue(app);
  assert.strictEqual(app.live(list[0].serial).annotatedLocation, typed, 'Google Admin no longer holds what the run wrote: left alone (rule 17)');
  assert.strictEqual(app.rows('Waiting').length, 0);
});

test('Advance grades with writes off queues each part\'s devices once: part 2 takes the next ones, not the same first part again', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 5);
  app.ctx.Bulk.GADMIN_MAX = 2;
  assert.ok(app.call('setGAdminWrites', false, 'testing').value);
  const waiting = () => app.rows('Waiting').filter((w) => list.some((d) => d.serial === w.serial)).map((w) => w.serial);
  const p1 = run(app, { part: 1, of: 3 });
  assert.ok(p1.ok, p1.message);
  assert.strictEqual(p1.done, 2);
  assert.strictEqual(p1.left, 3, 'the queued ones are off the list');
  const p2 = run(app, { part: 2, of: 3 });
  assert.ok(p2.ok, p2.message);
  assert.strictEqual(p2.done, 2);
  assert.strictEqual(p2.left, 1);
  const p3 = run(app, { part: 3, of: 3 });
  assert.ok(p3.ok, p3.message);
  assert.strictEqual(p3.done, 1);
  assert.strictEqual(p3.left, 0);
  assert.deepStrictEqual(waiting().sort(), list.map((d) => d.serial).sort(), 'every device is queued, none twice');
  assert.strictEqual(new Set(waiting()).size, 5);
  // each part is its own transaction with its own devices
  const txs = new Set(app.rows('Log').filter((l) => /^Summer: Advance grades/.test(l.action)).map((l) => l.txId));
  assert.strictEqual(txs.size, 3);
  // catch-up then writes the record's grade on all five
  assert.ok(app.call('setGAdminWrites', true).value);
  const c = app.call('catchUpGAdmin').value;
  assert.ok(c.ok, c.message);
  list.forEach((d) => assert.match(app.live(d.serial).annotatedLocation, /^NPS \((\d+)th\)$/));
  assert.strictEqual(app.rows('Waiting').length, 0);
});

test('Undo of the leaving classes\' spares reads the record too: a spare deleted since refuses the whole Undo, and the others can be undone one at a time (rule 17)', () => {
  const app = summer();
  const r = app.call('runSummerWrite', 'leavingSpares', { school: 'NHS' }).value;
  assert.ok(r.ok && r.txId, r.message);
  drainQueue(app); // a run over more devices than the District setting allows queues its Google Admin writes (T75); an Undo waits for them
  const rows = app.rows('Log').filter((l) => l.txId === r.txId && l.system === 'Record' && l.field === 'person');
  const gone = rows[0].serial, kept = rows[1].serial;
  assert.ok(app.call('deleteDevice', gone, 'other: test').value.ok);
  const pre = app.call('undoPreview', r.txId).value;
  assert.ok(pre.devices.find((d) => d.serial === gone).deleted, 'the preview says it is deleted');
  assert.deepStrictEqual(pre.devices.find((d) => d.serial === gone).back, []);
  assert.deepStrictEqual(pre.refused.map((x) => [x.serial, x.why]), [[gone, 'deleted']]);
  const u = app.call('undoTransaction', r.txId).value;
  assert.strictEqual(u.ok, false);
  assert.ok(u.message.indexOf(gone + ' is deleted now, and nothing may change a deleted device. Fix first: Undelete it on its page.') >= 0, u.message);
  assert.ok(!app.dev(gone), 'still deleted');
  assert.strictEqual(app.dev(kept).role, 'spare', 'nothing was undone');
  const one = app.call('undoTransaction', r.txId, kept).value;
  assert.ok(one.ok, one.message);
  assert.strictEqual(app.dev(kept).role, 'assigned', 'one device at a time goes back');
});
