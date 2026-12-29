// The script lock is held for one short write (research/apps-script-limits.md §3.5: no whole-tab reads inside it; review-architecture.md H4).
// The Log grows by about 250,000 rows a year, so nothing that scans its columns may run while another technician waits for the lock:
// the stale check names who changed a device after the lock is let go, Undo plans outside it and re-checks only the touched devices
// inside it, and Remove old Log rows scans outside it. Each test records whether the lock was held at every Log read.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const OTHER = 'sdomenicali@nssk12.org';

// Wraps every way the Store reads Log columns or rows, and notes whether the lock was held.
function watchLog(app) {
  const S = app.ctx.Store, seen = [];
  ['readLogColumns', 'findLogRows', 'readLogRows', 'readLogTail', 'readLogAll'].forEach((m) => {
    const orig = S[m];
    S[m] = function () { seen.push({ m, locked: app.gas.state.lockHeld }); return orig.apply(S, arguments); };
  });
  return { seen, underLock: () => seen.filter((x) => x.locked).map((x) => x.m) };
}

function device(app, f) { return app.rows('Devices').find(f); }

test('a stale refusal names who changed the device, looked up after the lock is let go', () => {
  const app = makeApp({ as: ADMIN });
  const d = device(app, (x) => x.role === 'assigned' && x.person && x.school === 'NPS');
  app.as(TECH);
  const first = app.call('setDeviceNotes', d.serial, 'one').value; // a change of the device by TECH: stamps it and writes a Log row
  assert.ok(first.ok, first.message);
  app.as(ADMIN);
  const w = watchLog(app);
  const r = app.call('setDeviceNotes', d.serial, 'two', { seen: { [d.serial]: d.updated } }).value; // ADMIN last looked before that
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.stale.length, 1);
  assert.deepStrictEqual([r.stale[0].serial, r.stale[0].by, r.stale[0].action], [d.serial, TECH, 'Edit device notes']);
  assert.ok(w.seen.length > 0, 'the Log was read to name who');
  assert.deepStrictEqual(w.underLock(), []);
});

test('Undo reads the Log outside the lock', () => {
  const app = makeApp({ as: TECH });
  const d = device(app, (x) => x.role === 'assigned' && x.person && x.school === 'NPS');
  const tx = app.call('unassignDevice', d.serial, {}).value.txId;
  const w = watchLog(app);
  const r = app.call('undoTransaction', tx, '', {}).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(app.rows('Devices').find((x) => x.serial === d.serial).person, d.person);
  assert.ok(w.seen.length > 0);
  assert.deepStrictEqual(w.underLock(), []);
});

test('Undo skips a field another technician changed between the plan and the lock (rule 17)', () => {
  const app = makeApp({ as: TECH });
  const d = device(app, (x) => x.role === 'lab station' && x.school === 'NPS' && !x.room); // an assigned device has no room (owner decision 2026-12-28)
  const tx = app.call('editDevice', d.serial, { room: 'Room 1' }, {}).value.txId;
  const S = app.ctx.Store, withLock = S.withLock;
  let once = false;
  S.withLock = function (fn) {
    if (!once) { // the other technician's save lands after the Undo was planned and before it takes the lock
      once = true;
      app.as(OTHER);
      assert.ok(app.call('editDevice', d.serial, { room: 'Room 2' }, {}).value.ok);
      app.as(TECH);
    }
    return withLock.call(S, fn);
  };
  const r = app.call('undoTransaction', tx, '', {});
  S.withLock = withLock;
  assert.strictEqual(app.rows('Devices').find((x) => x.serial === d.serial).room, 'Room 2', 'the newer room is not undone');
  assert.ok(r.error || r.value.ok === false || !app.rows('Log').some((l) => /^Undo/.test(l.action) && l.field === 'room' && l.old === 'Room 2'), JSON.stringify(r));
});

test('an Undo of a device nobody touched since is planned once and takes the lock once', () => {
  const app = makeApp({ as: TECH });
  const d = device(app, (x) => x.role === 'assigned' && x.person && x.school === 'NPS');
  const tx = app.call('unassignDevice', d.serial, {}).value.txId;
  let locks = 0;
  const S = app.ctx.Store, withLock = S.withLock;
  S.withLock = function (fn) { locks++; return withLock.call(S, fn); };
  const w = watchLog(app);
  assert.ok(app.call('undoTransaction', tx, '', {}).value.ok);
  S.withLock = withLock;
  assert.strictEqual(locks, 2, 'one for the Undo\'s save, one for the save of its Google Admin write');
  assert.strictEqual(w.seen.filter((x) => x.m === 'findLogRows').length, 2, 'one scan for the transaction, one for the rows after it, and nothing more');
});

test('Remove old Log rows scans the Log before the lock and only a few rows inside it', () => {
  const app = makeApp({ as: ADMIN });
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  const appends = [];
  for (let i = 1; i <= 40; i++) appends.push({ tab: 'Log', record: { txId: 'tx-' + i, when: i <= 30 ? '2012-01-01T00:00:00.000Z' : '2026-01-01T00:00:00.000Z', tech: TECH, action: 'Test', serial: 'S' + i, person: '', system: 'Record', field: 'room', old: '', 'new': 'R' + i, result: 'done' } });
  app.ctx.Store.commit({ appends });
  const w = watchLog(app);
  const r = app.call('runLogTrim', 10).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.removed, 30);
  assert.ok(w.seen.length > 0);
  // inside the lock: only the rows written since the scan, none here
  const cells = w.seen.filter((x) => x.locked).length;
  assert.ok(cells <= 1, 'Log reads under the lock: ' + w.underLock().join(', '));
});
