// The same rule as the-waiting-queue-empties-..., on the small tabs: a tab that has taken about 999 appends in its life has no spare grid row,
// and Google Sheets refuses the delete that would empty it. Here the "no spare row" state is made directly (every tab's grid is its rows
// before each batch) and the ordinary page calls that remove the last row of Person_Flags, Audit_Hidden and Deleted_Devices are made. Each
// must work.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

function noSpareRow() {
  const app = runCopies(makeApp({ as: ADMIN })).schools();
  const inner = app.ctx.Sheets.Spreadsheets.batchUpdate, refused = app.refused = [];
  app.ctx.Sheets.Spreadsheets.batchUpdate = function () {
    app.gas.book.sheets.forEach((s) => { s.grid = s.rows.length; });
    try { return inner.apply(this, arguments); } catch (e) { if (/delete all non-frozen rows/.test(e.message)) refused.push('refused'); throw e; }
  };
  return app;
}

test('clearing a student\'s only flag works when Person_Flags has no spare row', () => {
  const app = noSpareRow();
  const p = app.rows('People').find((x) => x.role === 'student' && x.suspended !== 'yes');
  assert.ok(app.call('setFlag', p.email, 'OOD', '').value.ok);
  const r = app.call('clearFlag', p.email, 'OOD');
  assert.ok(r.value && r.value.ok, 'clearFlag: ' + JSON.stringify(r).slice(0, 120) + ' refused on ' + app.refused);
});

test('unhiding the only hidden finding works when Audit_Hidden has no spare row', () => {
  const app = noSpareRow();
  const f = app.call('auditList', '').value.findings[0];
  assert.ok(app.call('hideFinding', f.id, '', 7).value.ok);
  const r = app.call('unhideFinding', f.id, []);
  assert.ok(r.value && r.value.ok, 'unhideFinding: ' + JSON.stringify(r).slice(0, 120) + ' refused on ' + app.refused);
});

test('removing the only deleted device for good works when Deleted_Devices has no spare row', () => {
  const app = noSpareRow();
  const d = app.rows('Devices').find((x) => x.role === 'spare');
  assert.ok(app.call('deleteDevice', d.serial, 'broken', { warrantyOk: true }).value.ok);
  const r = app.call('removeForGood', d.serial);
  assert.ok(r.value && r.value.ok, 'removeForGood: ' + JSON.stringify(r).slice(0, 120) + ' refused on ' + app.refused);
});
