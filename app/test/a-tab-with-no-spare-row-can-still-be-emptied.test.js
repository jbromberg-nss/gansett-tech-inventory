// Google Sheets refuses to delete every row under a frozen header ("it is not possible to delete all non-frozen rows"), and a tab that has
// taken about a thousand appends in its life has no empty row left in its grid. The fake Sheets has that rule (gas-fakes.js); Store.commit
// adds one empty row to the end of the grid before such a delete, for every tab and every kind of delete (one row, a run, deleteWhere).
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const TECH = 'astella@nssk12.org';
const rec = (n) => ({ serial: 'X' + String(n).padStart(5, '0'), since: '2026-12-09T15:00:00.000Z', txId: 'tx-' + n, tech: TECH, deviceId: '', approval: '', error: '', tries: '', lastTry: '', fields: '{}' });

// Appends n rows to a tab in batches the way a busy tab collects them, then removes them again the way each caller does.
function fill(app, tab, n) {
  for (let at = 0; at < n; at += 200) {
    const part = [];
    for (let i = at; i < Math.min(n, at + 200); i++) part.push({ tab, record: rec(i) });
    app.ctx.Store.commit({ appends: part });
  }
  app.ctx.Store.forget();
}

test('the fake Sheets refuses a delete that would empty a tab whose grid is full, as Google does', () => {
  const app = makeApp({ as: TECH });
  const sh = app.book.getSheetByName('Waiting');
  assert.strictEqual(sh.getMaxRows(), 1000);
  const e = (() => { try { app.ctx.Sheets.Spreadsheets.batchUpdate({ requests: [{ appendCells: { sheetId: sh.getSheetId(), rows: Array.from({ length: 1200 }, () => ({ values: [{ userEnteredValue: { stringValue: 'x' } }] })), fields: 'userEnteredValue' } }, { deleteDimension: { range: { sheetId: sh.getSheetId(), dimension: 'ROWS', startIndex: 1, endIndex: 1201 } } }] }, app.book.getId()); } catch (x) { return x; } return null; })();
  assert.ok(e && /not possible to delete all non-frozen rows/.test(e.message), String(e && e.message));
  assert.strictEqual(e.details.code, 400);
  assert.strictEqual(sh.rows.length, 1, 'refused whole: nothing was appended either');
});

test('every row of the Waiting tab can be deleted after 1,200 appends, in one commit or one at a time', () => {
  const app = makeApp({ as: TECH });
  fill(app, 'Waiting', 1200);
  assert.strictEqual(app.ctx.Store.read('Waiting').length, 1200);
  app.ctx.Store.commit({ deletes: app.ctx.Store.read('Waiting').map((w) => ({ tab: 'Waiting', row: w._row })) });
  assert.strictEqual(app.ctx.Store.read('Waiting').length, 0);
  // the tab goes on working: one more row in, and out again
  app.ctx.Store.commit({ appends: [{ tab: 'Waiting', record: rec(1) }] });
  assert.strictEqual(app.ctx.Store.read('Waiting').length, 1);
  app.ctx.Store.commit({ deletes: [{ tab: 'Waiting', row: 2 }] });
  assert.strictEqual(app.ctx.Store.read('Waiting').length, 0);
  fill(app, 'Waiting', 1500);
  app.ctx.Store.commit({ deleteRanges: [{ tab: 'Waiting', from: 2, to: 1501 }] });
  assert.strictEqual(app.ctx.Store.read('Waiting').length, 0);
  fill(app, 'Waiting', 1100);
  assert.strictEqual(app.ctx.Store.deleteWhere('Waiting', () => true), 1100);
  assert.strictEqual(app.ctx.Store.read('Waiting').length, 0);
});

test('a commit that deletes the last row of a tab and appends another in the same batch works with no spare row', () => {
  const app = makeApp({ as: TECH });
  fill(app, 'Waiting', 1050);
  const rows = app.ctx.Store.read('Waiting');
  app.ctx.Store.commit({ deletes: rows.map((w) => ({ tab: 'Waiting', row: w._row })), appends: [{ tab: 'Waiting', record: rec(7) }] });
  assert.deepStrictEqual(Array.from(app.ctx.Store.read('Waiting').map((w) => w.serial)), ['X00007']);
});

test('the same on the small tabs: Person_Flags, Audit_Hidden and Summer_Steps lose their last row with no spare grid row', () => {
  for (const tab of ['Person_Flags', 'Audit_Hidden', 'Summer_Steps']) {
    const app = makeApp({ as: TECH });
    const header = Array.from(app.ctx.Schema.tabs[tab]);
    const record = {};
    header.forEach((h) => { record[app.ctx.Schema.key(h)] = 'v'; });
    for (let at = 0; at < 1100; at += 300) {
      app.ctx.Store.commit({ appends: Array.from({ length: Math.min(300, 1100 - at) }, () => ({ tab, record })) });
    }
    app.ctx.Store.forget();
    const rows = app.ctx.Store.read(tab);
    assert.strictEqual(rows.length, 1100, tab);
    app.ctx.Store.commit({ deletes: rows.slice(1).map((r) => ({ tab, row: r._row })) });
    assert.strictEqual(app.ctx.Store.read(tab).length, 1, tab);
    app.ctx.Store.commit({ deletes: [{ tab, row: 2 }] });
    assert.strictEqual(app.ctx.Store.read(tab).length, 0, tab + ' emptied');
  }
});

test('a grid size read that is behind makes one more try with the spare row, not a failed change', () => {
  const app = makeApp({ as: TECH });
  fill(app, 'Waiting', 1100);
  const sh = app.book.getSheetByName('Waiting');
  const was = sh.getMaxRows;
  sh.getMaxRows = () => 5000; // the Spreadsheet service still shows the grid as it was
  app.ctx.Store.commit({ deletes: app.ctx.Store.read('Waiting').map((w) => ({ tab: 'Waiting', row: w._row })) });
  sh.getMaxRows = was;
  assert.strictEqual(app.ctx.Store.read('Waiting').length, 0);
});

// The page calls that take the last row out of a small tab (each answered "Something went wrong" on a real Sheet before).
function noSpareRow(app) {
  const inner = app.ctx.Sheets.Spreadsheets.batchUpdate;
  app.ctx.Sheets.Spreadsheets.batchUpdate = function () {
    app.gas.book.sheets.forEach((s) => { s.grid = s.rows.length; });
    return inner.apply(this, arguments);
  };
  return app;
}
const ADMIN = 'sdomenicali@nssk12.org';

test('clearing a student\'s only flag, unhiding the only hidden finding and removing the only deleted device for good work with no spare grid row', () => {
  const app = noSpareRow(makeApp({ as: ADMIN }).schools());
  const p = app.rows('People').find((x) => x.role === 'student' && x.suspended !== 'yes');
  assert.ok(app.call('setFlag', p.email, 'OOD', '').value.ok);
  assert.ok(app.call('clearFlag', p.email, 'OOD').value.ok);
  const f = app.call('auditList', '').value.findings[0];
  assert.ok(app.call('hideFinding', f.id, '', 7).value.ok);
  assert.ok(app.call('unhideFinding', f.id, []).value.ok);
  const d = app.rows('Devices').find((x) => x.role === 'spare');
  assert.ok(app.call('deleteDevice', d.serial, 'broken', { warrantyOk: true }).value.ok);
  assert.ok(app.call('removeForGood', d.serial).value.ok);
});

test('the Waiting queue empties after more than 999 queued writes in all', () => {
  const { runCopies } = require('../local/app');
  const { drainQueue } = require('../local/queue');
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.district({ bigRun: '1' }); // every change goes through the queue
  const copy = new Set(app.rows('GAdmin_Copy').filter((c) => c.status !== 'DEPROVISIONED').map((c) => c.serial));
  const list = app.rows('Devices').filter((d) => copy.has(d.serial) && d.person).slice(0, 300).map((d) => d.serial);
  let queued = 0;
  for (let round = 0; queued < 1100; round++) {
    // unassign, then spare and library loaner turn by turn: every device queues a Google Admin write each time
    const r = app.call('runBulk', round ? 'role' : 'unassign', round ? (round % 2 ? 'library loaner' : 'spare') : '', list.join(' '));
    assert.ok(r.value && r.value.ok, JSON.stringify(r).slice(0, 300));
    queued += app.rows('Waiting').length;
    drainQueue(app);
    assert.strictEqual(app.rows('Waiting').length, 0, 'round ' + round + ' after ' + queued + ' queued writes: ' + app.ctx.GAdminQueue.progress().failed + ' failed');
    if (round > 20) assert.fail('no queued writes');
  }
});
