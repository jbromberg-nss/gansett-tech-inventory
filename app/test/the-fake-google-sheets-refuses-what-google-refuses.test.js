// The fake Google (app/local/gas-fakes.js) is always as strict as the real services: every test in the suite runs under these refusals, so a
// change that Google would refuse fails here first. This test pins the fake itself, so that nobody loosens it to make another test pass.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');
const { captured } = require('../local/gas-fakes');

const bytes = (n) => 'x'.repeat(n);
const del = (sheetId, start, end) => ({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: start, endIndex: end } } });
const append = (sheetId, n) => ({ appendCells: { sheetId, fields: '*', rows: Array.from({ length: n }, (_, i) => ({ values: [{ userEnteredValue: { stringValue: 'r' + i } }] })) } });

// A new tab as the tool makes it: a header row, row 1 frozen, 1,000 rows of grid.
function tab(app, name, withRows) {
  const sh = app.book.insertSheet(name);
  sh.getRange(1, 1, 1, 1).setValues([['h']]);
  sh.setFrozenRows(1);
  const id = sh.getSheetId();
  if (withRows) app.ctx.Sheets.Spreadsheets.batchUpdate({ requests: [append(id, withRows)] }, app.book.getId());
  return { sh, id, batch: (...requests) => app.ctx.Sheets.Spreadsheets.batchUpdate({ requests }, app.book.getId()) };
}

test('a delete that would leave no row under the frozen header is refused, whole', () => {
  const app = makeApp({});
  const t = tab(app, 'Grid1', 999); // 1,000 rows of grid, all used
  assert.strictEqual(t.sh.getMaxRows(), 1000);
  assert.throws(() => t.batch(del(t.id, 1, 1000)), /not possible to delete all non-frozen rows/);
  assert.strictEqual(t.sh.rows.length, 1000, 'a refused batch changes nothing');
  t.batch(del(t.id, 1, 999)); // one grid row left under the header: allowed
  assert.strictEqual(t.sh.getMaxRows(), 2);
  // the last data row: the grid is now the header and that row, and deleting it would leave nothing under the header
  assert.throws(() => t.batch(del(t.id, 1, 2)), /not possible to delete all non-frozen rows/);
  t.batch({ insertDimension: { range: { sheetId: t.id, dimension: 'ROWS', startIndex: 2, endIndex: 3 } } }, del(t.id, 1, 2)); // a spare grid row first: allowed
  assert.strictEqual(t.sh.rows.length, 1);
  assert.strictEqual(t.sh.getMaxRows(), 2);
});

test('appends use the empty grid rows first and deletes take grid rows away', () => {
  const app = makeApp({});
  const t = tab(app, 'Grid3', 10);
  assert.strictEqual(t.sh.getMaxRows(), 1000, 'ten appended rows used empty rows of the grid');
  t.batch(del(t.id, 1, 11));
  assert.strictEqual(t.sh.getMaxRows(), 990);
  t.batch(append(t.id, 1200));
  assert.strictEqual(t.sh.getMaxRows(), 1201, 'an append past the grid grows it');
});

test('a range with no rows or columns, or outside the grid, is refused', () => {
  const app = makeApp({});
  const t = tab(app, 'Grid4', 0);
  assert.throws(() => t.sh.getRange(1, 1, 0, 1), /at least 1/);
  assert.throws(() => t.sh.getRange(1, 1, 1, 0), /at least 1/);
  assert.throws(() => t.sh.getRange(1000, 1, 2, 1), /outside the dimensions/);
  assert.throws(() => t.sh.getRange(1, 27, 1, 1), /outside the dimensions/);
  assert.doesNotThrow(() => t.sh.getRange(1000, 26, 1, 1));
});

test('a cell over 50,000 characters, a Script Property over 9 KB, a cache key over 250 bytes and a value over 100 KB are refused', () => {
  const app = makeApp({});
  const t = tab(app, 'Grid5', 0);
  assert.throws(() => t.batch({ appendCells: { sheetId: t.id, fields: '*', rows: [{ values: [{ userEnteredValue: { stringValue: bytes(50001) } }] }] } }), /50000 characters/);
  assert.doesNotThrow(() => t.batch({ appendCells: { sheetId: t.id, fields: '*', rows: [{ values: [{ userEnteredValue: { stringValue: bytes(50000) } }] }] } }));
  const props = app.ctx.PropertiesService.getScriptProperties(), cache = app.ctx.CacheService.getScriptCache();
  assert.throws(() => props.setProperty('BIG', bytes(9217)), /too large/);
  assert.doesNotThrow(() => props.setProperty('BIG', bytes(9216)));
  assert.throws(() => cache.put(bytes(251), 'v', 60), /too large/);
  assert.throws(() => cache.put('k', bytes(102401), 60), /too large/);
  assert.doesNotThrow(() => cache.put(bytes(250), bytes(102400), 60));
});

test('a script with 20 triggers cannot make a 21st; the properties of all keys together stop at 500 KB', () => {
  const app = makeApp({});
  const n = app.gas.state.triggers.length;
  for (let i = n; i < 20; i++) app.ctx.ScriptApp.newTrigger('jobTick').timeBased().after(1000).create();
  assert.throws(() => app.ctx.ScriptApp.newTrigger('jobTick').timeBased().after(1000).create(), /too many triggers/);
  assert.strictEqual(app.gas.state.triggers.length, 20);
  const props = app.ctx.PropertiesService.getScriptProperties();
  for (let i = 0; i < 60; i++) { try { props.setProperty('P' + i, bytes(9000)); } catch (e) { assert.match(e.message, /500 KB/); return; } }
  assert.fail('no limit on the size of all properties');
});

test('a Sheets API call while a SpreadsheetApp write is not flushed is a warning, and a flush, a read or the whole-tab read clears it', () => {
  const app = makeApp({});
  const t = tab(app, 'Grid6', 0);
  captured.warnings.length = 0;
  t.sh.getRange(2, 1, 1, 1).setValues([['v']]);
  t.batch(append(t.id, 1));
  assert.strictEqual(captured.warnings.length, 1);
  assert.match(captured.warnings[0], /Sheets.batchUpdate while SpreadsheetApp writes are not flushed \(setValues\)/);
  t.sh.getRange(2, 1, 1, 1).setValues([['w']]);
  app.ctx.SpreadsheetApp.flush();
  t.batch(append(t.id, 1));
  assert.strictEqual(captured.warnings.length, 1, 'flush() clears it');
  captured.warnings.length = 0;
});
