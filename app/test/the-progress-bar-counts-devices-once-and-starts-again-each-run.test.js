// Rule 90: "Google Admin: 120 of 300 written". The total counts devices that went into the queue, once each, however many changes
// queued them; "written" is total minus waiting. When the queue empties the next big change starts a new count, even if nobody looked
// at the bar in between (the drain runs at night, or between page loads).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const setup = () => runCopies(makeApp({ as: ADMIN }));
function npsWithCopy(app, n, anyDevice) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && (anyDevice || d.person) && inCopy.has(d.serial)).slice(0, n);
}
// Devices a Change room run can change. An assigned device has no room (owner decision 2026-12-28), so the ones picked are made spares in the
// record first (no user).
function roomHolders(app, n) {
  const list = npsWithCopy(app, n, true);
  const sh = app.gas.book.getSheetByName('Devices'), head = sh.rows[0];
  list.forEach((d) => {
    const row = sh.rows.find((r, i) => i > 0 && r[head.indexOf('Serial')] === d.serial);
    row[head.indexOf('Role')] = 'spare';
    row[head.indexOf('Person')] = '';
  });
  return app.rows('Devices').filter((d) => list.some((x) => x.serial === d.serial));
}
const progress = (app) => app.call('googleAdminProgress').value;

test('two big changes to the same 30 devices while writes are off: 30 devices wait, none are written', () => {
  const app = setup();
  app.ctx.Actions.setWrites({ email: ADMIN }, false, 'test');
  const s = roomHolders(app, 30).map((d) => d.serial).join(' ');
  assert.ok(app.call('runBulk', 'room', 'Room 9', s).value.ok);
  assert.ok(app.call('runBulk', 'room', 'Room 10', s).value.ok);
  const p = progress(app);
  assert.deepStrictEqual([p.total, p.waiting, p.written], [30, 30, 0]);
});

test('one device changed twice while writes are off counts once', () => {
  const app = setup();
  app.ctx.Actions.setWrites({ email: ADMIN }, false, 'test');
  const d = roomHolders(app, 1)[0];
  assert.ok(app.call('editDevice', d.serial, { room: 'Room 11' }).value.ok);
  assert.ok(app.call('editDevice', d.serial, { room: 'Room 12' }).value.ok);
  const p = progress(app);
  assert.deepStrictEqual([p.total, p.waiting, p.written], [1, 1, 0]);
});

test('a new big change that has written nothing shows 0 written, whatever an earlier drained run queued', () => {
  const app = setup();
  const list = npsWithCopy(app, 60);
  const a = list.slice(0, 30), b = list.slice(30);
  assert.ok(app.call('runBulk', 'unassign', '', a.map((d) => d.serial).join(' ')).value.ok);
  drainQueue(app); // the timed job writes them all; nobody looks at the bar meanwhile
  assert.strictEqual(app.rows('Waiting').length, 0);
  app.ctx.Actions.setWrites({ email: ADMIN }, false, 'hold the second run');
  const r = app.call('runBulk', 'unassign', '', b.map((d) => d.serial).join(' ')).value;
  const p = progress(app);
  assert.deepStrictEqual([p.total, p.waiting, p.written], [30, 30, 0], r.message);
});

test('devices queued while an earlier run is still draining add to the same count', () => {
  const app = setup();
  app.ctx.Actions.setWrites({ email: ADMIN }, false, 'test');
  const list = npsWithCopy(app, 60);
  assert.ok(app.call('runBulk', 'unassign', '', list.slice(0, 30).map((d) => d.serial).join(' ')).value.ok);
  assert.ok(app.call('runBulk', 'unassign', '', list.slice(30).map((d) => d.serial).join(' ')).value.ok);
  const p = progress(app);
  assert.deepStrictEqual([p.total, p.waiting, p.written], [60, 60, 0]);
  app.call('setGAdminWrites', true);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0);
});

test('Reject takes the rejected devices out of the count', () => {
  const app = setup().district({ needApproval: 'yes' });
  const list = npsWithCopy(app, 30);
  assert.ok(app.call('runBulk', 'unassign', '', list.map((d) => d.serial).join(' ')).value.ok);
  assert.strictEqual(progress(app).total, 30);
  app.call('rejectWaiting', list.slice(0, 5).map((d) => d.serial));
  const p = progress(app);
  assert.deepStrictEqual([p.total, p.waiting, p.written], [25, 25, 0]);
});
