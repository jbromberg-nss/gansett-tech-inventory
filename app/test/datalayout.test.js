// The tabs of the master record when the code is newer than a tab: a header that is the start of the schema still reads
// (the missing columns are blank) and the first write widens it; Schools and District are read by column name, and a
// header that is off shows as a problem line on its Management page.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(as || ADMIN);
  app.sheet = (tab) => app.gas.book.getSheetByName(tab);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}
// Makes a tab as an older copy had it: only the first n columns.
function cutTo(app, tab, n) {
  const sh = app.sheet(tab);
  sh.rows = sh.rows.map((r) => r.slice(0, n));
  sh.maxCols = n;
  app.ctx.Schools.forget();
  app.ctx.District.forget();
}

// --- Store.read and the first write ---------------------------------------------------------------

test('a tab whose header is the start of the schema reads: the missing columns are blank', () => {
  const app = fresh(TECH);
  const T = app.ctx.Schema.tabs;
  assert.strictEqual(T.Devices[T.Devices.length - 1], 'Deliberate_Spare');
  app.dev('FXVM0SD'); // exists
  cutTo(app, 'Devices', T.Devices.length - 2);
  const rows = plain(app.ctx.Store.read('Devices'));
  assert.ok(rows.length > 50);
  assert.strictEqual(rows[0].name, '');
  assert.strictEqual(rows.find((d) => d.serial === 'FXVM0SD').updated !== undefined, true);
  assert.ok(app.call('lookup', 'FXVM0SD').value, 'the device page still opens');
});

test('the first write to a short tab widens it: the grid and the header get the new column, the row is whole', () => {
  const app = fresh(TECH);
  const T = app.ctx.Schema.tabs;
  cutTo(app, 'Devices', T.Devices.length - 1);
  const r = app.call('setDeviceNotes', 'FXVM0SD', 'Cracked hinge').value;
  assert.ok(r && r.ok, JSON.stringify(r));
  const sh = app.sheet('Devices');
  assert.strictEqual(sh.rows[0].join('|'), T.Devices.join('|'), 'the header is whole again');
  assert.strictEqual(sh.getMaxColumns(), T.Devices.length);
  assert.strictEqual(app.dev('FXVM0SD').notes, 'Cracked hinge');
  assert.strictEqual(app.dev('FXVM0SD').name, '');
  // a device added after it carries every cell
  const add = app.call('addDevice', { serial: 'FXWIDE001', school: 'NPS', role: 'spare', model: 'Chromebook 3110', name: 'Hall printer' }).value;
  assert.strictEqual(add.ok, true, JSON.stringify(add));
  assert.strictEqual(app.dev('FXWIDE001').name, 'Hall printer');
});

test('the Log tab can be short too: actions still read it and write their rows, and the write widens it', () => {
  const app = fresh(TECH);
  const T = app.ctx.Schema.tabs;
  assert.strictEqual(T.Log[T.Log.length - 1], 'Result');
  cutTo(app, 'Log', T.Log.length - 1);
  const r = app.call('setDeviceNotes', 'FXVM0SD', 'Cracked hinge').value;
  assert.ok(r && r.ok, JSON.stringify(r));
  const sh = app.sheet('Log');
  assert.strictEqual(sh.rows[0].join('|'), T.Log.join('|'));
  assert.ok(app.rows('Log').some((l) => l.field === 'notes' && l.result === 'done'));
});

test('a header that is not the start of the schema is still refused: a renamed, reordered or inserted column, or none at all', () => {
  const T = fresh().ctx.Schema.tabs;
  const bad = (edit) => { const app = fresh(TECH); edit(app.sheet('Devices').rows[0]); return app.call('lookup', 'FXVM0SD').error; };
  assert.match(bad((h) => { h[1] = 'Building'; }), /Devices tab header does not match/);
  assert.match(bad((h) => { const x = h[1]; h[1] = h[2]; h[2] = x; }), /Devices tab header does not match/);
  // (a column added after the last one is not refused: it is a newer version's column after a rollback, see rolling-back-to-an-earlier-version.test.js)
  assert.match(bad((h) => { h.splice(1, 0, 'Extra'); }), /Devices tab header does not match/, 'an extra column in the middle');
  assert.match(bad((h) => { h.length = 0; }), /Devices tab header does not match/, 'no header at all');
  const app = fresh(TECH); // a short header with something written under the missing columns is not a short tab
  const sh = app.sheet('Devices');
  sh.rows = sh.rows.map((r) => r.slice(0, T.Devices.length - 1));
  sh.maxCols = T.Devices.length - 1;
  sh.rows[1][T.Devices.length - 1] = 'stray';
  sh.rows[0].length = T.Devices.length - 2;
  assert.match(app.call('lookup', 'FXVM0SD').error, /Devices tab header does not match/);
});

// --- Schools and District, read by column name ---------------------------------------------------------

test('Schools reads a tab by its header names: a copy that had Ranges before the three T70 columns still shows every setting', () => {
  const app = fresh();
  const T = app.ctx.Schema.tabs.Schools;
  const old = ['Code', 'Name', 'Staff_Ou', 'Student_Ou', 'Spare_Ou', 'Library_Loaner_Ou', 'Repair_Loaner_Ou', 'Lab_Station_Ou', 'Kiosk_Ou', 'Usage', 'Ranges'];
  const sh = app.sheet('Schools');
  const col = (name) => T.indexOf(name);
  const rows = sh.rows.slice(1).map((r) => old.map((h) => r[col(h)]));
  rows[1][old.indexOf('Ranges')] = JSON.stringify({ 'lab station': '1-24' }); // the second school
  const code = rows[1][0];
  sh.rows = [old.slice()].concat(rows);
  sh.maxCols = old.length;
  app.ctx.Schools.forget();
  const st = app.call('schoolsState').value;
  assert.strictEqual(st.source, 'tab');
  const s = st.schools.find((x) => x.code === code);
  assert.deepStrictEqual(plain(s.ranges), { 'lab station': { from: 1, to: 24 } }, 'Ranges is read from its own column, not from the old position');
  assert.strictEqual(s.iiqLocation, '', 'a column the tab lacks reads blank');
  assert.ok(st.problems.some((p) => /Schools tab has no Iiq_Location, Host_Prefix, Transition_Ou/.test(p)), JSON.stringify(st.problems));
  assert.ok(st.problems.some((p) => /setupSheet/.test(p)));
});

test('Schools: a column the tool does not know is ignored and named; a header out of order reads right and says saving is refused', () => {
  const app = fresh();
  const T = app.ctx.Schema.tabs.Schools;
  const sh = app.sheet('Schools');
  // an extra column in the middle
  sh.rows = sh.rows.map((r, i) => r.slice(0, 2).concat([i === 0 ? 'Mascot' : 'Tigers'], r.slice(2)));
  sh.maxCols = T.length + 1;
  app.ctx.Schools.forget();
  let st = app.call('schoolsState').value;
  const before = plain(fresh().call('schoolsState').value.schools.map((s) => [s.code, s.name, s.staffOu, s.studentOu, s.iiqLocation, s.transitionOu]));
  assert.deepStrictEqual(plain(st.schools.map((s) => [s.code, s.name, s.staffOu, s.studentOu, s.iiqLocation, s.transitionOu])), before, 'every value is where its name says');
  assert.ok(st.problems.some((p) => /Mascot/.test(p) && /ignored/.test(p) && /Saving is refused/.test(p)), JSON.stringify(st.problems));
  const edit = plain(st.schools);
  edit[0].name = 'Renamed School';
  const out = app.call('saveSchools', edit);
  assert.match(out.error || '', /Schools tab header does not match/, 'saving needs a header the tool can write');
  assert.ok(!app.sheet('Schools').rows.some((r) => r.includes('Renamed School')), 'nothing was written');
  // swapped columns
  const app2 = fresh();
  const sh2 = app2.sheet('Schools');
  sh2.rows = sh2.rows.map((r) => { r = r.slice(); const x = r[1]; r[1] = r[2]; r[2] = x; return r; });
  app2.ctx.Schools.forget();
  const st2 = app2.call('schoolsState').value;
  assert.deepStrictEqual(plain(st2.schools.map((s) => s.name)), plain(fresh().call('schoolsState').value.schools.map((s) => s.name)));
  assert.ok(st2.problems.some((p) => /not in the usual order/.test(p) && /Saving is refused/.test(p)), JSON.stringify(st2.problems));
});

test('Schools: a tab from before the last columns reads with a problem line, and the first save adds the columns without setupSheet', () => {
  const app = fresh();
  const T = app.ctx.Schema.tabs.Schools;
  cutTo(app, 'Schools', T.length - 5); // before Iiq_Location, Host_Prefix, Transition_Ou, Ranges and Lowest_Device_Grade
  const st = app.call('schoolsState').value;
  assert.strictEqual(st.source, 'tab');
  assert.ok(st.problems.some((p) => /no Iiq_Location, Host_Prefix, Transition_Ou, Ranges, Lowest_Device_Grade/.test(p) && /first save adds/.test(p)), JSON.stringify(st.problems));
  const list = plain(st.schools);
  list.find((s) => s.code === 'NES').ranges = { 'lab station': { from: 1, to: 6 } };
  const out = app.call('saveSchools', list);
  assert.ok(!out.error, out.error);
  assert.strictEqual(app.sheet('Schools').rows[0].join('|'), T.join('|'));
  const after = app.call('schoolsState').value;
  assert.deepStrictEqual(plain(after.schools.find((s) => s.code === 'NES').ranges), { 'lab station': { from: 1, to: 6 } });
  assert.ok(!after.problems.some((p) => /Schools tab/.test(p)), JSON.stringify(after.problems));
});

test('District is read by its header names too, and a header that lacks Setting or Value says so', () => {
  const app = fresh();
  assert.strictEqual(app.call('saveDistrict', {}).error, undefined); // fills the tab (the copy starts with the sample values)
  const sh = app.sheet('District');
  const real = plain(app.call('districtState').value.fields.map((f) => [f.label, f.value]));
  // Value before Setting, and a note column of someone's own
  sh.rows = sh.rows.map((r, i) => [i === 0 ? 'Value' : r[1], 'Note', i === 0 ? 'Setting' : r[0], r[2]]);
  sh.rows[0] = ['Value', 'Note', 'Setting', 'Meaning'];
  app.ctx.District.forget();
  const st = app.call('districtState').value;
  assert.deepStrictEqual(plain(st.fields.map((f) => [f.label, f.value])), real);
  assert.ok(st.problems.some((p) => /District tab/.test(p) && /Note/.test(p)), JSON.stringify(st.problems));
  sh.rows[0] = ['Name', 'Wert', 'Meaning'];
  app.ctx.District.forget();
  const st2 = app.call('districtState').value;
  assert.strictEqual(st2.source, 'sample');
  assert.ok(st2.problems.some((p) => /District tab has no Setting, Value column/.test(p) && /sample values/.test(p)), JSON.stringify(st2.problems));
});

test('a tab with the exact header gives no problem line', () => {
  const app = fresh();
  assert.deepStrictEqual(plain(app.call('schoolsState').value.problems.filter((p) => /Schools tab/.test(p))), []);
  assert.deepStrictEqual(plain(app.call('districtState').value.problems), []);
});
