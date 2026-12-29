// Round 2 architecture review M3. A version that adds a column at the end of a tab widens it on its first write. Putting the
// previous version back (Deploy > Manage deployments, the usual first move when a new version misbehaves) used to stop every page:
// the older code saw a header LONGER than its schema, called it damaged and refused to read the tab. A longer header whose first
// columns are the schema's is fine: the known columns read and write by position and the extra ones are left alone.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

// The code of the version before the last column of Devices and Deleted_Devices (rule 88), run against a tab the newer version widened.
function rolledBack() {
  const app = runCopies(makeApp({ as: TECH }).schools());
  const d = app.rows('Devices').find((x) => x.role === 'spare');
  assert.ok(app.call('editDevice', d.serial, { room: 'Room 5' }).value.ok, 'the newer version writes Devices (and widens it)');
  const T = app.ctx.Schema.tabs;
  const last = T.Devices[T.Devices.length - 1];
  const sh = app.gas.book.getSheetByName('Devices');
  const at = (serial) => sh.rows.findIndex((r) => r[T.Devices.indexOf('Serial')] === serial);
  sh.rows[at(d.serial)][T.Devices.length - 1] = 'yes'; // what the newer version kept in its column
  app.newExecution();
  const S = app.ctx.Schema.tabs;
  S.Devices = S.Devices.slice(0, -1); S.Deleted_Devices = S.Deleted_Devices.slice(0, -1);
  return { app, d, sh, last, width: S.Devices.length, at };
}

test('the previous version still opens Search, the device page and Audit on a tab a newer version widened', () => {
  const { app, d } = rolledBack();
  const list = app.call('searchList', '');
  assert.ok(!list.error, list.error);
  assert.ok(!app.call('devicePage', d.serial).error);
  assert.ok(!app.call('lookup', d.serial).error);
  assert.ok(!app.call('auditList', '').error);
});

test('writes go in by position: the newer version\'s column keeps its value, for an edit, an add and a delete of a row above it', () => {
  const { app, d, sh, width, at } = rolledBack();
  const r = app.call('editDevice', d.serial, { room: 'Room 6' });
  assert.ok(!r.error && r.value.ok, r.error || r.value.message);
  const row = sh.rows[at(d.serial)];
  assert.strictEqual(row[width], 'yes', 'the extra column was not touched by the edit');
  assert.strictEqual(row[app.ctx.Schema.tabs.Devices.indexOf('Room')], 'Room 6');
  const add = app.call('addDevice', { serial: 'FXBACK001', school: 'NPS', role: 'spare', model: 'Chromebook 3110' });
  assert.ok(add.value && add.value.ok, JSON.stringify(add));
  assert.ok(app.rows('Devices').some((x) => x.serial === 'FXBACK001'));
  const count = app.rows('Devices').length;
  const gone = app.rows('Devices').find((x) => x.serial !== d.serial && sh.rows.findIndex((r) => r[0] === x.serial) < at(d.serial)).serial;
  const del = app.call('deleteDevice', gone, 'lost', {});
  assert.ok(del.value && del.value.ok, JSON.stringify(del));
  assert.strictEqual(app.rows('Devices').length, count - 1);
  assert.strictEqual(sh.rows[at(d.serial)][width], 'yes', 'the extra column still belongs to the same device after a row above it left');
});

test('setupSheet run by the older version does not delete the newer version\'s columns', () => {
  const { app, sh, width } = rolledBack();
  const cols = sh.getMaxColumns();
  assert.ok(cols > width);
  app.as(app.gas.state.owner);
  const r = app.call('setupSheet');
  assert.ok(!r.error, r.error);
  assert.strictEqual(sh.getMaxColumns(), cols, 'the grid keeps its extra column');
  assert.strictEqual(sh.rows[0].length, width + 1, 'and its header');
});

test('a tab with nothing beyond the schema is still trimmed by setupSheet (the Log would otherwise cost 26 cells a row)', () => {
  const app = makeApp({ as: TECH });
  app.as(app.gas.state.owner).call('setupSheet');
  const T = app.ctx.Schema.tabs;
  Object.keys(T).filter((tab) => !Object.values(app.ctx.LogIndex.TABS).includes(tab)).forEach((tab) => assert.strictEqual(app.gas.book.getSheetByName(tab).getMaxColumns(), T[tab].length, tab)); // the two Log summaries are made later
});

test('Schools and District read and save with a column after the last one, and leave it', () => {
  const app = makeApp({ as: ADMIN }).schools();
  app.call('saveDistrict', {});
  for (const tab of ['Schools', 'District']) {
    const sh = app.gas.book.getSheetByName(tab);
    sh.rows = sh.rows.map((r, i) => r.concat([i === 0 ? 'Mascot' : 'Tigers']));
    sh.maxCols = (sh.maxCols === undefined ? 26 : sh.maxCols) + 1;
  }
  app.ctx.Schools.forget(); app.ctx.District.forget();
  const st = app.call('schoolsState').value;
  assert.strictEqual(st.source, 'tab');
  assert.ok(st.problems.some((p) => /Mascot/.test(p) && /A save leaves them as they are/.test(p)), JSON.stringify(st.problems));
  const list = plain(st.schools);
  list[0].name = 'Renamed';
  assert.ok(!app.call('saveSchools', list).error);
  assert.ok(!app.call('saveDistrict', { failStop: '9' }).error);
  assert.ok(app.gas.book.getSheetByName('Schools').rows.slice(1).every((r) => r[r.length - 1] === 'Tigers'), 'Schools keeps its column');
  assert.ok(app.gas.book.getSheetByName('District').rows.slice(1).every((r) => r[r.length - 1] === 'Tigers'), 'District keeps its column');
  assert.strictEqual(app.rows('Schools')[0].name, 'Renamed');
});

test('a header that is not the start of the schema is still refused', () => {
  const app = makeApp({ as: TECH });
  const sh = app.gas.book.getSheetByName('Devices');
  sh.rows[0].splice(1, 0, 'Extra');
  assert.match(app.call('lookup', 'FXVM0SD').error, /Devices tab header does not match/);
});
