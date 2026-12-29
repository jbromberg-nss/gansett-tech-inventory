// Numbers (ADR-0005 rules 39, 65, 67): one definition of "the same number" for every path that checks who holds a loaner
// or station number, a typed number checked for shape on every path, and only roles that take a number hold one.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';      // Andrea Stella, NPS technician
const ADMIN = 'sdomenicali@nssk12.org';
const BAD = 'L1234567890123!';          // 15 characters and a "!"

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(as || TECH);
  let clock = Date.parse('2026-12-09T15:00:00.000Z');
  app.ctx.now_ = () => new Date(clock);
  app.tick = () => { clock += 60000; };
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}
function put(a, rec) { a.gas.book.getSheetByName('Devices').rows.push(a.ctx.Schema.toRow('Devices', Object.assign({ updated: '' }, rec))); }
const csvOf = (rows) => ['Serial,Model,School,Role,Number'].concat(rows).join('\r\n');

// --- one definition ------------------------------------------------------------------------------

test('Plan.numberKey: L3, L03 and a bare 3 are one number for a role; a number with another letter, or a place code, is another', () => {
  const P = fresh().ctx.Plan;
  const key = (role, n) => P.numberKey(role, n);
  assert.strictEqual(key('library loaner', 'L3'), key('library loaner', 'L03'));
  assert.strictEqual(key('library loaner', 'l003'), key('library loaner', 'L3'));
  assert.strictEqual(key('library loaner', '3'), key('library loaner', 'L3'), 'bare digits take the role\'s prefix');
  assert.strictEqual(key('lab station', '07'), key('lab station', 'S7'));
  assert.notStrictEqual(key('library loaner', 'L3'), key('library loaner', 'L30'), 'leading zeros only, never trailing ones');
  assert.notStrictEqual(key('library loaner', 'L3'), key('lab station', 'S3'), 'S3 is not L3');
  assert.strictEqual(key('kiosk', 'K-CAF1'), 'K-CAF1', 'a place code is compared as text');
  assert.strictEqual(key('kiosk', 'K-CAF01'), 'K-CAF01', 'only prefix and digits fold: a place code keeps its zeros');
  assert.strictEqual(key('', 'L03'), key('', 'L3'), 'a number of a device with no numbered role still folds');
  assert.strictEqual(key('library loaner', ''), '');
});

test('a typed number is stored without leading zeros: L03 becomes L3, 07 becomes L7; a kiosk place code is kept', () => {
  const P = fresh().ctx.Plan;
  assert.strictEqual(P.normaliseNumber('library loaner', 'L03'), 'L3');
  assert.strictEqual(P.normaliseNumber('library loaner', ' l 03 '), 'L3');
  assert.strictEqual(P.normaliseNumber('library loaner', '07'), 'L7');
  assert.strictEqual(P.normaliseNumber('lab station', 'S010'), 'S10');
  assert.strictEqual(P.normaliseNumber('kiosk', 'caf1'), 'K-CAF1');
  assert.strictEqual(P.normaliseNumber('kiosk', 'k-hall'), 'K-HALL');
  assert.strictEqual(P.normaliseNumber('library loaner', ''), '');
});

test('next free number: L03 holds 3, and a number another role carries does not count (a role is its own set of numbers)', () => {
  const app = fresh();
  put(app, { serial: 'FXNUM0001', school: 'NES', role: 'library loaner', number: 'L03', model: 'Chromebook 3110' });
  put(app, { serial: 'FXNUM0002', school: 'NES', role: 'repair loaner', number: 'L1', model: 'Chromebook 3110' }); // typed with the wrong letter
  put(app, { serial: 'FXNUM0003', school: 'NES', role: 'library loaner', number: 'L2', model: 'Chromebook 3110' });
  assert.strictEqual(app.ctx.Plan.nextFreeNumber('library loaner', 'NES', app.rows('Devices')), 'L1');
  put(app, { serial: 'FXNUM0004', school: 'NES', role: 'library loaner', number: 'L1', model: 'Chromebook 3110' });
  assert.strictEqual(app.ctx.Plan.nextFreeNumber('library loaner', 'NES', app.rows('Devices')), 'L4');
});

// --- Number… (setNumber) and Change role --------------------------------------------------------

test('Number…: L01 is taken while L1 is held, and so is a bare 1; a free number is stored without its zeros', () => {
  const app = fresh();
  assert.strictEqual(app.dev('FXW6W40').number, 'L1');
  const a = app.call('setNumber', 'FXZVAF1', 'L01', {}).value;
  assert.deepStrictEqual([a.ok, a.taken && a.taken.serial], [false, 'FXW6W40']);
  const b = app.call('setNumber', 'FXZVAF1', '01', {}).value;
  assert.deepStrictEqual([b.ok, b.taken && b.taken.serial], [false, 'FXW6W40']);
  assert.strictEqual(app.dev('FXZVAF1').number, 'L2', 'nothing was written');
  const c = app.call('setNumber', 'FXZVAF1', 'L0030', {}).value;
  assert.strictEqual(c.ok, true, JSON.stringify(c));
  assert.strictEqual(app.dev('FXZVAF1').number, 'L30');
});

test('Number…: a held number written with a leading zero moves like any other when the technician says so', () => {
  const app = fresh();
  const r = app.call('setNumber', 'FXZVAF1', 'L01', { move: true }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev('FXZVAF1').number, app.dev('FXW6W40').number], ['L1', '']);
});

test('Number… is refused on a role that takes no number, naming the role; a number such a device already carries can still be cleared', () => {
  const app = fresh();
  const assigned = app.rows('Devices').find((d) => d.role === 'assigned' && d.person && d.school === 'NPS');
  const r = app.call('setNumber', assigned.serial, 'L99', {}).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /assigned device has no number/);
  assert.strictEqual(app.dev(assigned.serial).number, '');
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS');
  assert.match(app.call('setNumber', spare.serial, 'L98', {}).value.message, /spare has no number/);
  assert.strictEqual(app.dev(spare.serial).number, '');
  // a stray number from before the rule is cleared by typing nothing
  put(app, { serial: 'FXNUM0004', school: 'NPS', role: 'spare', number: 'L55', model: 'Chromebook 3110' });
  assert.strictEqual(app.call('setNumber', 'FXNUM0004', '', {}).value.ok, true);
  assert.strictEqual(app.dev('FXNUM0004').number, '');
});

test('Change role to a numbered role: a typed L01 is taken while L1 is held; L050 is stored as L50', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS');
  const taken = app.call('setRole', spare.serial, 'library loaner', 'L01', {}).value;
  assert.deepStrictEqual([taken.ok, taken.taken && taken.taken.serial], [false, 'FXW6W40']);
  const ok = app.call('setRole', spare.serial, 'library loaner', 'L050', {}).value;
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(app.dev(spare.serial).number, 'L50');
});

// --- Add and Import -----------------------------------------------------------------------------------

test('Add refuses a number that is not letters, digits and dashes (12 at most); nothing is written', () => {
  const app = fresh();
  const before = app.rows('Devices').length;
  const r = app.call('addDevice', { serial: 'RVWNUM01', school: 'NPS', role: 'library loaner', model: 'Chromebook 3110', number: BAD });
  assert.ok((r.value && r.value.ok === false) || r.error, 'accepted: ' + JSON.stringify(r));
  assert.match(String(r.error || r.value.message), /letters, digits and dashes, 12 at most/);
  assert.strictEqual(app.rows('Devices').length, before);
});

test('Add: L03 is stored as L3, L01 is taken while L1 is held, and a number typed for a role that takes none is left off', () => {
  const app = fresh();
  const dup = app.call('addDevice', { serial: 'FXNUM0010', school: 'NPS', role: 'library loaner', model: 'Chromebook 3110', number: 'L01' }).value;
  assert.deepStrictEqual([dup.ok, dup.taken && dup.taken.serial], [false, 'FXW6W40']);
  assert.ok(!app.dev('FXNUM0010'));
  const ok = app.call('addDevice', { serial: 'FXNUM0011', school: 'NES', role: 'library loaner', model: 'Chromebook 3110', number: 'L03' }).value;
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(app.dev('FXNUM0011').number, 'L3');
  const none = app.call('addDevice', { serial: 'FXNUM0012', school: 'NES', role: 'spare', model: 'Chromebook 3110', number: 'L9' }).value;
  assert.strictEqual(none.ok, true, JSON.stringify(none));
  assert.strictEqual(app.dev('FXNUM0012').number, '');
});

test('Devices import: a number of the wrong shape is a problem row, L01 is taken while L1 is held, L03 is imported as L3', () => {
  const app = fresh(ADMIN);
  const csv = csvOf([
    'FXIMP0001,Chromebook 3110,NPS,library loaner,' + BAD,
    'FXIMP0002,Chromebook 3110,NPS,library loaner,L01',
    'FXIMP0003,Chromebook 3110,NES,library loaner,L03',
    'FXIMP0004,Chromebook 3110,NES,library loaner,L3'
  ]);
  const p = app.call('previewImport', csv, 'devices', {}).value;
  const by = (s) => p.rows.find((r) => r.serial === s);
  assert.strictEqual(by('FXIMP0001').status, 'problem');
  assert.strictEqual(by('FXIMP0001').asks[0].kind, 'number');
  assert.match(by('FXIMP0001').problem, /letters, digits and dashes, 12 at most/);
  assert.strictEqual(by('FXIMP0002').status, 'problem');
  assert.match(by('FXIMP0002').problem, /already on another device at NPS/);
  assert.strictEqual(by('FXIMP0003').status, 'new');
  assert.strictEqual(by('FXIMP0003').number, 'L3');
  assert.strictEqual(by('FXIMP0004').status, 'problem', 'L3 and L03 in one file are the same number');
  const r = app.call('runImport', csv, 'devices', {}).value;
  assert.ok(!r.ok, 'a file with problem rows is not run');
  assert.ok(!app.dev('FXIMP0001') && !app.dev('FXIMP0003'));
});

test('Devices import: a file that is clear writes the numbers without leading zeros', () => {
  const app = fresh(ADMIN);
  const csv = csvOf(['FXIMP0005,Chromebook 3110,NES,library loaner,L03', 'FXIMP0006,Chromebook 3110,NES,lab station,05']);
  const r = app.call('runImport', csv, 'devices', {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev('FXIMP0005').number, app.dev('FXIMP0006').number], ['L3', 'S5']);
});

// --- Edit school and Bulk Change school -----------------------------------------------------------------

test('Edit school: a number the new school holds written with a leading zero counts as held, and the next free number is in the school\'s range', () => {
  const app = fresh();
  put(app, { serial: 'FXNUM0020', school: 'NES', role: 'library loaner', number: 'L01', model: 'Chromebook 3110' });
  const ask = app.call('editDevice', 'FXW6W40', { school: 'NES' }, {}).value; // FXW6W40 is L1 at NPS
  assert.strictEqual(ask.ok, false);
  assert.deepStrictEqual(ask.numberMove, { serial: 'FXW6W40', number: 'L1', to: 'L2', school: 'NES' });
});

test('Edit school into a school with a number range: the next free number is the lowest free one in that range', () => {
  const app = fresh(ADMIN);
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NES').ranges = { 'library loaner': { from: 5, to: 9 } };
  assert.ok(!app.call('saveSchools', list).error);
  put(app, { serial: 'FXNUM0021', school: 'NES', role: 'library loaner', number: 'L1', model: 'Chromebook 3110' });
  app.as(TECH);
  const ask = app.call('editDevice', 'FXW6W40', { school: 'NES' }, {}).value;
  assert.strictEqual(ask.numberMove.to, 'L5');
});

test('Bulk Change school renumbers a held number like Edit school (rule 67): the preview says old and new, the run writes it', () => {
  const app = fresh(ADMIN);
  put(app, { serial: 'FXNUM0030', school: 'NES', role: 'library loaner', number: 'L1', model: 'Chromebook 3110' });
  put(app, { serial: 'FXNUM0031', school: 'NES', role: 'library loaner', number: 'L02', model: 'Chromebook 3110' });
  const text = 'FXW6W40 FXZVAF1'; // NPS library loaners L1 and L2
  const p = app.call('previewBulk', 'school', 'NES', text).value;
  assert.deepStrictEqual(p.counts, { change: 2, same: 0, problem: 0 }, JSON.stringify(p.rows));
  assert.match(p.rows[0].text, /L1 is already used at NES, so it becomes L3/);
  assert.match(p.rows[1].text, /L2 is already used at NES, so it becomes L4/);
  const r = app.call('runBulk', 'school', 'NES', text, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual([app.dev('FXW6W40').school, app.dev('FXW6W40').number, app.dev('FXZVAF1').school, app.dev('FXZVAF1').number], ['NES', 'L3', 'NES', 'L4']);
  const seen = {};
  app.rows('Devices').filter((d) => d.school === 'NES' && d.number).forEach((d) => { assert.ok(!seen[d.number], 'two devices hold ' + d.number); seen[d.number] = d.serial; });
  // a number the school does not hold goes with the device, with no line about it
  const q = app.call('previewBulk', 'school', 'NHS', 'FXNUM0030').value;
  assert.ok(!/already used/.test(q.rows[0].text), q.rows[0].text);
});

test('Bulk Change school: two devices with the same number moving to one school do not take the same number', () => {
  const app = fresh(ADMIN);
  put(app, { serial: 'FXNUM0040', school: 'NHS', role: 'library loaner', number: 'L5', model: 'Chromebook 3110' });
  put(app, { serial: 'FXNUM0041', school: 'NES', role: 'library loaner', number: 'L1', model: 'Chromebook 3110' });
  put(app, { serial: 'FXNUM0042', school: 'NPS', role: 'library loaner', number: 'L5', model: 'Chromebook 3110' });
  const r2 = app.call('runBulk', 'school', 'NHS', 'FXNUM0041 FXNUM0042', {}).value; // L1 is held at NHS now; L5 is too
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  const nums = ['FXNUM0041', 'FXNUM0042'].map((s) => app.dev(s).number);
  assert.notStrictEqual(nums[0], nums[1]);
  const seen = {};
  app.rows('Devices').filter((d) => d.school === 'NHS' && /^L\d+$/.test(d.number)).forEach((d) => { assert.ok(!seen[d.number], 'two devices hold ' + d.number); seen[d.number] = d.serial; });
});

// --- Audit -------------------------------------------------------------------------------------------------

test('Audit\'s "number on two devices" finding sees L03 and L3 at one school as the same number', () => {
  const app = fresh();
  put(app, { serial: 'FXNUM0050', school: 'NES', role: 'library loaner', number: 'L03', model: 'Chromebook 3110' });
  put(app, { serial: 'FXNUM0051', school: 'NES', role: 'library loaner', number: 'L3', model: 'Chromebook 3110' });
  const f = app.call('auditList', 'NES').value.findings.find((x) => x.check === 'number');
  assert.ok(f, 'no finding');
  assert.deepStrictEqual(f.devices.slice().sort(), ['FXNUM0050', 'FXNUM0051']);
});
