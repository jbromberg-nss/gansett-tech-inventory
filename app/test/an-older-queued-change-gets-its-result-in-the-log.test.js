// Rule 15: every change is a logged transaction. When two big changes queue Google Admin writes for the same devices (writes off, or
// waiting for approval), the drain writes each device once, from the record as it is then. Each transaction's Log then says what
// became of its own part: the older one gets a result row for each of its devices, not "waiting" for ever.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
function npsWithCopy(app, n) {
  const inCopy = new Set(app.rows('GAdmin_Copy').map((c) => c.serial));
  return app.rows('Devices').filter((d) => d.school === 'NPS' && d.person && inCopy.has(d.serial)).slice(0, n);
}

// Devices a Change room run can change. An assigned device has no room (owner decision 2026-12-28), so the ones picked are made spares in the
// record first (no user), the way a bulk run would find a device that can hold a room.
function roomHolders(app, n, anyDevice) {
  const list = npsWithCopy(app, n, anyDevice);
  const sh = app.gas.book.getSheetByName('Devices'), head = sh.rows[0];
  list.forEach((d) => {
    const row = sh.rows.find((r, i) => i > 0 && r[head.indexOf('Serial')] === d.serial);
    row[head.indexOf('Role')] = 'spare';
    row[head.indexOf('Person')] = '';
  });
  return app.rows('Devices').filter((d) => list.some((x) => x.serial === d.serial));
}

test('after the drain, the first of two queued transactions has a Google Admin result for each of its devices', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = roomHolders(app, 30);
  const s = list.map((d) => d.serial).join(' ');
  app.ctx.Actions.setWrites({ email: ADMIN }, false, 'week one');
  const a = app.call('runBulk', 'room', 'Room 1', s).value;
  const b = app.call('runBulk', 'room', 'Room 2', s).value;
  assert.ok(a.ok && b.ok);
  app.call('setGAdminWrites', true);
  drainQueue(app);
  assert.strictEqual(app.rows('Waiting').length, 0, 'queue drained');
  [a, b].forEach((t) => {
    const rows = app.rows('Log').filter((l) => l.txId === t.txId && l.system === 'GAdmin');
    const withResult = new Set(rows.filter((l) => l.result !== 'waiting').map((l) => l.serial));
    assert.strictEqual(withResult.size, 30, t.txId + ': ' + rows.filter((l) => l.result === 'waiting').length + ' rows still read "waiting"');
  });
});

test('the older transaction\'s result rows name the technician who asked for it, and the newest the other', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = roomHolders(app, 30);
  const s = list.map((d) => d.serial).join(' ');
  app.ctx.Actions.setWrites({ email: ADMIN }, false, 'week one');
  const a = app.call('runBulk', 'room', 'Room 1', s).value;
  app.as('becclestone@nssk12.org'); // another admin
  const b = app.call('runBulk', 'room', 'Room 2', s).value;
  assert.ok(a.ok && b.ok, b.message);
  app.as(ADMIN).call('setGAdminWrites', true);
  drainQueue(app);
  const x = list[0].serial;
  const rowsA = app.rows('Log').filter((l) => l.txId === a.txId && l.serial === x && l.system === 'GAdmin' && l.result !== 'waiting');
  const rowsB = app.rows('Log').filter((l) => l.txId === b.txId && l.serial === x && l.system === 'GAdmin' && l.result !== 'waiting');
  assert.ok(rowsA.length > 0 && rowsB.length > 0);
  assert.ok(rowsA.every((l) => l.tech === ADMIN), JSON.stringify(rowsA.map((l) => l.tech)));
  assert.ok(rowsB.every((l) => l.tech === 'becclestone@nssk12.org'), JSON.stringify(rowsB.map((l) => l.tech)));
});
