// The Log's size (T43, T45): every view reads only the Log rows it needs, the Log
// tab's search runs on the server over every school year, Management → Status
// shows how full the master record is, and an admin can remove rows older than N
// years (default 6, rule 16) after a whole-record copy.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org'; // Stefano Domenicali, admin
const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const WHEN = '2026-12-09T15:00:00.000Z';

const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh(as) {
  const app = makeApp({ as: as || ADMIN });
  let clock = Date.parse(WHEN);
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 1000; };
  app.tx = (id) => app.rows('Log').filter((l) => l.txId === id);
  return app;
}

function logRow(i, o) {
  return { tab: 'Log', record: Object.assign({ txId: 'tx-' + i, when: '2026-01-01T00:00:00.000Z', tech: TECH, action: 'Test', serial: 'S' + i, person: '', system: 'Record', field: 'room', old: '', 'new': 'R' + i, result: 'done' }, o || {}) };
}
function seedLog(app, n, fn) {
  const appends = [];
  for (let i = 1; i <= n; i++) appends.push(logRow(i, fn ? fn(i) : {}));
  app.ctx.Store.commit({ appends });
}
// Any read of the whole Log tab as one table throws, so a view that still does it fails.
function forbidWholeLogRead(app) {
  app.gas.book.getSheetByName('Log').getDataRange = () => { throw new Error('the whole Log tab was read'); };
}
function countCalls(app) {
  const sh = app.gas.book.getSheetByName('Log');
  const n = { getRange: 0, batchGets: 0 };
  const orig = sh.getRange.bind(sh);
  sh.getRange = (...a) => { n.getRange += 1; return orig(...a); };
  n.book = () => app.gas.book.batchGets || 0;
  return n;
}

// --- pure helpers ------------------------------------------------------------

test('logBlocks joins rows closer than the gap and keeps far ones apart; rowRuns finds contiguous runs', () => {
  const { Core } = makeApp({ seed: false }).ctx;
  assert.deepStrictEqual(plain(Core.logBlocks([], 200)), []);
  assert.deepStrictEqual(plain(Core.logBlocks([9, 5, 5, 6, 7], 0)), [{ first: 5, last: 7 }, { first: 9, last: 9 }]);
  assert.deepStrictEqual(plain(Core.logBlocks([5, 9], 3)), [{ first: 5, last: 9 }], 'a gap of 3 rows is read');
  assert.deepStrictEqual(plain(Core.logBlocks([5, 10], 3)), [{ first: 5, last: 5 }, { first: 10, last: 10 }], 'a gap of 4 is not');
  assert.deepStrictEqual(plain(Core.rowRuns([])), []);
  assert.deepStrictEqual(plain(Core.rowRuns([2, 3, 4, 8, 10, 11])), [{ from: 2, to: 4 }, { from: 8, to: 8 }, { from: 10, to: 11 }]);
});

// --- the Store's windowed reads ----------------------------------------------

test('tail, columns, find and rows: only what was asked for, with their sheet rows', () => {
  const app = fresh();
  seedLog(app, 50);
  forbidWholeLogRead(app);
  const { Store } = app.ctx;
  assert.strictEqual(Store.logCount(), 50);
  const tail = plain(Store.readLogTail(3));
  assert.deepStrictEqual(tail.map((r) => [r._row, r.serial]), [[49, 'S48'], [50, 'S49'], [51, 'S50']]);
  assert.strictEqual(plain(Store.readLogTail(500)).length, 50, 'a tail longer than the Log is the whole Log');
  const c = Store.readLogColumns(['serial', 'system']);
  assert.deepStrictEqual([c.first, c.rows, c.cols.serial.length, c.cols.serial[6]], [2, 50, 50, 'S7']);
  assert.deepStrictEqual(plain(Store.findLogRows(['serial'], (o) => o.serial === 'S7')), [8]);
  assert.deepStrictEqual(plain(Store.findLogRows(['serial'], (o, row) => row % 20 === 0)), [20, 40]);
  assert.deepStrictEqual(plain(Store.findLogRows(['serial'], (o) => /^S4/.test(o.serial), 30)).slice(0, 2), [41, 42], 'from a row on (S40 is sheet row 41)');
  assert.deepStrictEqual(plain(Store.findLogRows(['serial'], () => true, 99)), [], 'past the end');
  const rows = plain(Store.readLogRows([40, 5, 6]));
  assert.deepStrictEqual(rows.map((r) => [r._row, r.serial, r['new']]), [[5, 'S4', 'R4'], [6, 'S5', 'R5'], [40, 'S39', 'R39']]);
  assert.deepStrictEqual(plain(Store.readLogRows([])), []);
  assert.throws(() => Store.readLogColumns(['nope']), /no Log column/);
});

test('a few rows scattered over a long Log are one Sheets request, not one read per row', () => {
  const app = fresh();
  seedLog(app, 2000);
  forbidWholeLogRead(app);
  const calls = countCalls(app);
  const rows = plain(app.ctx.Store.readLogRows([3, 500, 900, 1500, 1999]));
  assert.deepStrictEqual(rows.map((r) => r.serial), ['S2', 'S499', 'S899', 'S1499', 'S1998']);
  assert.strictEqual(app.gas.book.batchGets, 1);
  assert.strictEqual(calls.getRange, 1, 'only the header check used getRange');
  // 120 scattered rows go in two requests (100 ranges at most per request).
  app.ctx.Store.LOG_GAP = 2;
  const many = []; for (let r = 3; r < 2000; r += 16) many.push(r);
  assert.ok(many.length > 100);
  assert.strictEqual(plain(app.ctx.Store.readLogRows(many)).length, many.length);
  assert.strictEqual(app.gas.book.batchGets, 3);
});

// --- every view, without reading the whole tab --------------------------------

test('no page function reads the whole Log tab', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS');
  const a = app.call('assignDevice', spare.serial, 'aalbon34@nssk12.org', { seen: { [spare.serial]: spare.updated } }).value;
  assert.strictEqual(a.ok, true);
  app.tick();
  forbidWholeLogRead(app);
  const dev = app.rows('Devices').find((d) => d.serial === spare.serial);
  // device card, person card, the Log tab with and without a search, Status, a problem report
  assert.ok(app.call('devicePage', spare.serial).value.log.length >= 1);
  assert.ok(app.call('personPage', 'aalbon34@nssk12.org').value.log.length >= 1);
  assert.ok(app.call('logList', 100).value.rows.length >= 1);
  assert.ok(app.call('logList', 100, 'albon').value.rows.length >= 1);
  assert.ok(app.call('status').value.log);
  assert.ok(app.call('problemReport', { error: 'x' }).value.text);
  assert.ok(app.call('exportLog', 'full').value.rows >= 1);
  assert.ok(app.call('auditList', '').value.findings);
  // undo preview, a refused stale change, and the undo itself
  assert.ok(app.call('undoPreview', a.txId, '').value.devices.length === 1);
  const seen = { [spare.serial]: dev.updated };
  app.as(ADMIN).call('setDeviceNotes', spare.serial, 'Sticky key');
  app.tick();
  const stale = app.as(TECH).call('unassignDevice', spare.serial, { seen }).value;
  assert.strictEqual(stale.ok, false);
  assert.strictEqual(stale.stale[0].by, ADMIN);
  assert.strictEqual(app.as(ADMIN).call('undoTransaction', a.txId, '').value.ok, true);
});

test('undo still skips a field changed since, from rows written after the transaction', () => {
  const app = fresh(TECH);
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS');
  const a = app.call('assignDevice', spare.serial, 'aalbon34@nssk12.org', { seen: { [spare.serial]: spare.updated } }).value;
  forbidWholeLogRead(app);
  assert.ok(app.call('undoPreview', a.txId, '').value.devices[0].back.some((b) => b.field === 'person'), 'the person comes back while nothing changed');
  app.tick();
  const dev = app.rows('Devices').find((d) => d.serial === spare.serial);
  assert.strictEqual(app.call('unassignDevice', spare.serial, { seen: { [spare.serial]: dev.updated } }).value.ok, true);
  const item = app.call('undoPreview', a.txId, '').value.devices[0];
  assert.ok(item.skipped.some((s) => s.field === 'person' && s.by === TECH), 'the person changed since, by ' + TECH);
  assert.match(app.call('undoPreview', 'tx-nope', '').error, /No such transaction/);
});

test('the device and person cards show the newest 300 entries, newest first', () => {
  const app = fresh();
  const dev = app.rows('Devices').find((d) => d.role === 'spare');
  seedLog(app, 400, (i) => ({ serial: dev.serial, when: '2026-02-01T00:00:' + String(i % 60).padStart(2, '0') + 'Z', 'new': 'R' + i }));
  forbidWholeLogRead(app);
  const page = app.call('devicePage', dev.serial).value;
  assert.strictEqual(page.log.length, 300);
  assert.deepStrictEqual([page.log[0]['new'], page.log[299]['new']], ['R400', 'R101']);
  assert.strictEqual(page.log[0]._row, undefined, 'no sheet row numbers reach the page');
});

test('the full export reads the Log in blocks and is the same whatever the block size', () => {
  const app = fresh();
  seedLog(app, 23, (i) => ({ txId: 'tx-' + Math.ceil(i / 3), serial: 'FXVM0SD' }));
  forbidWholeLogRead(app);
  const whole = plain(app.call('exportLog', 'full').value);
  app.ctx.Store.LOG_BLOCK = 4;
  const blocks = plain(app.call('exportLog', 'full').value);
  assert.deepStrictEqual(blocks, whole);
  assert.strictEqual(whole.rows, 8, 'one row per transaction and device');
});

// --- the Log tab's search ----------------------------------------------------

test('the Log tab search runs on the server, over every school year', () => {
  const app = fresh();
  const people = app.rows('People');
  const student = people.find((p) => p.role === 'student');
  const name = (student.firstName + ' ' + student.lastName).trim();
  // 3,500 rows; the one about this student is the very first, far outside the newest 3,000.
  seedLog(app, 3500, (i) => (i === 1 ? { person: student.email, serial: 'FXOLD01', action: 'Assign', when: '2019-05-05T10:00:00.000Z' } : {}));
  forbidWholeLogRead(app);
  const all = app.call('logList', 100).value;
  assert.deepStrictEqual([all.rows.length, all.total, all.matched], [100, 3500, 3500]);
  assert.strictEqual(all.rows[0].serial, 'S3500', 'newest first');
  const byName = app.call('logList', 100, name).value;
  assert.deepStrictEqual([byName.rows.length, byName.matched, byName.rows[0].serial], [1, 1, 'FXOLD01']);
  assert.strictEqual(byName.names[student.email], name, 'the page gets the name to show');
  assert.strictEqual(app.call('logList', 100, student.email).value.matched, 1, 'by email too');
  assert.strictEqual(app.call('logList', 100, 'fxold01').value.matched, 1, 'by serial, any case');
  assert.strictEqual(app.call('logList', 100, 'assign fxold01').value.matched, 1, 'words are ANDed');
  assert.strictEqual(app.call('logList', 100, 'assign nothing-like-this').value.matched, 0);
  const byTech = app.call('logList', 10, 'Andrea Stella').value; // a technician's name finds their rows
  assert.deepStrictEqual([byTech.rows.length, byTech.matched], [10, 3500]);
  assert.strictEqual(byTech.rows[0].serial, 'S3500');
  assert.strictEqual(app.call('logList', 10, '   ').value.matched, 3500, 'blanks are no search');
  assert.strictEqual(app.call('logList', 5, 'R17').value.matched >= 1, true, 'the old and new values are searched');
});

// --- Status ------------------------------------------------------------------

test('setup leaves each tab only the columns it uses, so the Log costs 11 cells a row, not 26', () => {
  const app = fresh();
  app.gas.book.getSheets().forEach((sh) => {
    const head = app.ctx.Schema.tabs[sh.getName()];
    if (head) assert.strictEqual(sh.getMaxColumns(), head.length, sh.getName());
  });
});

test('Status shows the Log row count and the share of 20 million cells: ok, amber from 50%, red from 80%', () => {
  const app = fresh();
  seedLog(app, 30);
  const sheets = () => app.gas.book.getSheets();
  const base = sheets().reduce((n, sh) => n + sh.getMaxRows() * sh.getMaxColumns(), 0);
  let log = app.call('status').value.log;
  assert.deepStrictEqual([log.rows, log.cells, log.limit, log.level], [30, base, 20000000, 'ok']);
  assert.strictEqual(log.pct, Math.round(base / 20000000 * 1000) / 10);
  const logSheet = app.gas.book.getSheetByName('Log');
  const others = base - logSheet.getMaxRows() * logSheet.getMaxColumns(); // every tab but the Log
  const rowsFor = (share) => Math.ceil((share * 20000000 - others) / logSheet.getMaxColumns());
  logSheet.maxRowsOverride = rowsFor(0.5);
  log = app.call('status').value.log;
  assert.deepStrictEqual([log.level, log.pct >= 50 && log.pct < 51], ['amber', true]);
  logSheet.maxRowsOverride = rowsFor(0.8);
  log = app.call('status').value.log;
  assert.deepStrictEqual([log.level, log.pct >= 80 && log.pct < 81], ['red', true]);
  logSheet.maxRowsOverride = rowsFor(0.49);
  assert.strictEqual(app.call('status').value.log.level, 'ok');
});

// --- Remove old Log rows ------------------------------------------------------

function oldAndNew(app) {
  // 6 rows a bit over 10 years old (2 transactions), 4 recent ones.
  seedLog(app, 10, (i) => ({ txId: 'tx-' + Math.ceil(i / 2), when: i <= 6 ? '2016-0' + (i + 2) + '-01T09:00:00.000Z' : '2026-0' + (i - 4) + '-01T09:00:00.000Z' }));
}
const years = (app) => app.rows('Log').filter((r) => r.action === 'Test');

test('preview: how many rows are older than N years and the oldest date; default 6; nothing is written', () => {
  const app = fresh();
  oldAndNew(app);
  const before = app.rows('Log').length;
  const p = app.call('previewLogTrim').value;
  assert.deepStrictEqual([p.years, p.cutoff, p.count, p.oldest, p.total], [6, '2020-12-09', 6, '2016-03-01T09:00:00.000Z', 10]);
  assert.strictEqual(app.call('previewLogTrim', 5).value.count, 6);
  assert.strictEqual(app.call('previewLogTrim', 11).value.count, 0, 'nothing is older than 11 years');
  assert.strictEqual(app.call('previewLogTrim', 11).value.oldest, '2016-03-01T09:00:00.000Z', 'the oldest in the whole Log, so a tech sees how far back it goes');
  assert.strictEqual(app.rows('Log').length, before);
});

test('rule 16: the default is 6 years: a row 7 years old goes, one 5 years old stays; Status gives the page its starting number', () => {
  const app = fresh();
  seedLog(app, 3, (i) => ({ txId: 'tx-' + i, when: ['2019-11-01T09:00:00.000Z', '2021-11-01T09:00:00.000Z', '2026-11-01T09:00:00.000Z'][i - 1] }));
  const p = app.call('previewLogTrim').value;
  assert.deepStrictEqual([p.years, p.cutoff, p.count], [6, '2020-12-09', 1], 'only the 2019 row is older than 6 years');
  assert.strictEqual(app.call('status').value.log.defaultYears, 6);
  assert.strictEqual(app.ctx.LogSize.DEFAULT_YEARS, 6);
  const r = app.call('runLogTrim', '').value;
  assert.strictEqual(r.removed, 1);
  assert.strictEqual(r.years, 6);
  assert.deepStrictEqual(years(app).map((x) => x.txId), ['tx-2', 'tx-3']);
});

test('a number of years is a whole number from 1; anything else is refused', () => {
  const app = fresh();
  for (const bad of [0, -1, 'ten', 1.5, 101, '']) {
    if (bad === '') { assert.strictEqual(app.call('previewLogTrim', bad).value.years, 6, 'blank is the default'); continue; }
    assert.match(app.call('previewLogTrim', bad).error, /whole number of years/, String(bad));
  }
  assert.match(app.call('runLogTrim', 0).error, /whole number of years/);
});

test('Remove old Log rows: copy first, delete the old rows, keep the rest, one Log row says so', () => {
  const app = fresh();
  oldAndNew(app);
  const r = app.call('runLogTrim', 10).value;
  assert.deepStrictEqual([r.ok, r.removed, r.cutoff], [true, 6, '2016-12-09']);
  assert.match(r.copy, /^Inventory 2026-12-09 \d{4} before Log trim$/);
  // the copy was made first and still holds the old rows
  const file = Object.values(app.gas.state.drive.files).find((f) => f.name === r.copy);
  const copyLog = app.gas.books[file.id].tab('Log');
  assert.strictEqual(copyLog.filter((x) => x[3] === 'Test').length, 10, 'the copy has all 10');
  // the live Log has only the recent four, in order, plus the copy's Log row and the trim's
  assert.deepStrictEqual(years(app).map((x) => x.txId), ['tx-4', 'tx-4', 'tx-5', 'tx-5']);
  const log = app.rows('Log');
  const last = log[log.length - 1];
  assert.deepStrictEqual([last.system, last.field, last.tech, last.old, last['new']], ['Setting', 'log trim', ADMIN, '', '6 rows older than 2016-12-09']);
  assert.strictEqual(log.filter((x) => x.field === 'archive').length, 1, 'the copy is logged once');
  assert.strictEqual(app.ctx.Store.logCount(), log.length);
  // the Log tab's total follows
  assert.strictEqual(app.call('logList', 10).value.total, log.length);
});

test('a copy that fails means nothing is removed, and the page is told why', () => {
  const app = fresh();
  oldAndNew(app);
  const before = app.rows('Log').length;
  app.ctx.Archive.make_ = () => { throw new Error('Drive is down'); };
  const r = app.call('runLogTrim', 10);
  assert.match(r.error, /No copy was made, so no Log rows were removed.*Drive is down/);
  assert.strictEqual(app.rows('Log').length, before);
  assert.strictEqual(years(app).length, 10);
});

test('nothing older than the cutoff: no copy, no change, no Log row', () => {
  const app = fresh();
  oldAndNew(app);
  const before = app.rows('Log').length;
  const copies = Object.keys(app.gas.state.drive.files).length;
  const r = app.call('runLogTrim', 11).value;
  assert.deepStrictEqual([r.ok, r.removed], [true, 0]);
  assert.match(r.message, /No Log rows are older than/);
  assert.strictEqual(app.rows('Log').length, before);
  assert.strictEqual(Object.keys(app.gas.state.drive.files).length, copies);
});

test('when every row is old, the copy\'s own Log row and the trim row remain (Sheets cannot lose every row at once)', () => {
  const app = fresh();
  seedLog(app, 5, () => ({ when: '2001-01-01T00:00:00.000Z' }));
  const r = app.call('runLogTrim', 10).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.removed, 5);
  const log = app.rows('Log');
  assert.deepStrictEqual(log.map((x) => x.field), ['archive', 'log trim']);
  assert.strictEqual(years(app).length, 0);
});

test('rows out of order (a straggler older than the cutoff among newer rows) go too, run by run', () => {
  const app = fresh();
  seedLog(app, 8, (i) => ({ when: [3, 7].includes(i) ? '2010-01-01T00:00:00.000Z' : '2026-06-01T00:00:00.000Z', 'new': 'R' + i }));
  const r = app.call('runLogTrim', 10).value;
  assert.strictEqual(r.removed, 2);
  assert.deepStrictEqual(years(app).map((x) => x['new']), ['R1', 'R2', 'R4', 'R5', 'R6', 'R8']);
});

test('only an admin may preview or run it, and a trim cannot be undone from the Log', () => {
  const app = fresh(TECH);
  assert.match(app.call('previewLogTrim', 10).error, /Only admins/);
  assert.match(app.call('runLogTrim', 10).error, /Only admins/);
  const admin = fresh();
  oldAndNew(admin);
  const r = admin.call('runLogTrim', 10).value;
  const log = admin.rows('Log');
  const row = log[log.length - 1];
  assert.strictEqual(row.system, 'Setting', 'a Setting row has no Undo button on the Log tab');
  assert.strictEqual(r.txId, row.txId);
});
