// T72 (ADR-0005 rule 65): a number range per numbered role per school (Management → Schools), and one "Missing numbers"
// finding per school and role in place of the number-move check. Auto-numbering takes the lowest free number in the range.
// Rules 5-9 and 17 are checked on every path that gives or frees a number.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const find = (a, id) => a.findings.find((f) => f.id === id);
const MISSING = (school, role) => 'missingNumbers:' + school + ':' + role.replace(/ /g, '-');

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  app.as(as || ADMIN);
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.audit = (school) => app.call('auditList', school || '').value;
  return app;
}
// Saves ranges for one school as an admin would: { 'library loaner': [1, 5] } (or ['', ''] to clear one).
function setRanges(app, code, ranges) {
  const was = app.gas.state.active;
  app.as(ADMIN);
  const list = app.call('schoolsState').value.schools;
  const s = list.find((x) => x.code === code);
  s.ranges = Object.assign({}, s.ranges);
  Object.keys(ranges).forEach((r) => { s.ranges[r] = { from: ranges[r][0], to: ranges[r][1] }; });
  const out = app.call('saveSchools', list);
  app.as(was);
  assert.ok(!out.error, out.error);
  return out.value;
}
// NES has no numbered devices in the fixtures: library loaners L1, L2, L4 and L7 make L3, L5 and L6 missing from 1-7.
function nesLoaners(app, numbers) {
  numbers.forEach((n, i) => {
    const r = app.call('addDevice', { serial: 'FXLN000' + (i + 1), school: 'NES', role: 'library loaner', number: n, model: 'Chromebook 3110' });
    assert.ok(r.value && r.value.ok, JSON.stringify(r));
  });
}

// --- the Schools tab ----------------------------------------------------------------------

test('Ranges is the second-last column of Schools (Lowest_Device_Grade, rule 74, follows); a copy set up before them only gains header cells and its rows read as no range', () => {
  const app = fresh();
  const T = app.ctx.Schema.tabs;
  assert.strictEqual(T.Schools[T.Schools.length - 1], 'Lowest_Device_Grade');
  assert.strictEqual(T.Schools[T.Schools.length - 2], 'Ranges');
  assert.strictEqual(T.Schools[T.Schools.length - 3], 'Transition_Ou', 'appended after every earlier column (T70 added three before it)');
  assert.strictEqual(T.Schools[T.Schools.length - 6], 'Usage');
  const sh = app.gas.book.getSheetByName('Schools');
  const kept = plain(sh.rows.slice(1).map((r) => r.slice(0, T.Schools.length - 2)));
  sh.rows = sh.rows.map((r) => r.slice(0, T.Schools.length - 2));
  sh.maxCols = T.Schools.length - 2;
  app.ctx.Schools.forget();
  app.gas.state.active = app.gas.state.owner;
  const r = app.call('setupSheet');
  assert.ok(r.value || !r.error, r.error);
  assert.strictEqual(sh.rows[0].join('|'), T.Schools.join('|'));
  assert.deepStrictEqual(plain(sh.rows.slice(1).map((x) => x.slice(0, T.Schools.length - 2))), kept, 'the rows kept their values');
  app.as(ADMIN);
  app.ctx.Schools.forget();
  const st = app.call('schoolsState').value;
  assert.strictEqual(st.source, 'tab');
  st.schools.forEach((s) => assert.deepStrictEqual(s.ranges, {}, s.code + ' has no range'));
  assert.deepStrictEqual(plain(st.numberRoles), ['lab station', 'library loaner', 'repair loaner']);
});

test('a range is saved per school and role: preview and Log say it in words, one line per range, tab column holds it; admins only', () => {
  const app = fresh();
  app.as(ADMIN);
  const list = app.call('schoolsState').value.schools;
  const nps = list.find((s) => s.code === 'NPS');
  nps.ranges = { 'lab station': { from: '1', to: '24' }, 'library loaner': { from: 1, to: 25 } };
  const p = app.call('previewSchools', list).value;
  assert.deepStrictEqual(p.changes.map((c) => [c.label, c.old, c['new']]),
    [['NPS lab station number range', 'no range', 'S1 to S24'], ['NPS library loaner number range', 'no range', 'L1 to L25']]);
  assert.strictEqual(app.rows('Schools').filter((r) => r.ranges).length, 0, 'a preview writes nothing');
  const st = app.call('saveSchools', list).value;
  assert.deepStrictEqual(plain(st.schools.find((s) => s.code === 'NPS').ranges), { 'lab station': { from: 1, to: 24 }, 'library loaner': { from: 1, to: 25 } });
  assert.deepStrictEqual(st.schools.find((s) => s.code === 'NHS').ranges, {});
  const log = app.rows('Log').filter((r) => r.action === 'School settings');
  assert.deepStrictEqual(log.map((r) => r['new']), ['NPS lab station number range: S1 to S24', 'NPS library loaner number range: L1 to L25']);
  assert.deepStrictEqual(log.map((r) => r.old), ['NPS lab station number range: no range', 'NPS library loaner number range: no range']);
  assert.strictEqual(new Set(log.map((r) => r.txId)).size, 1, 'one transaction');
  assert.strictEqual(app.rows('Schools').find((r) => r.code === 'NPS').ranges.length > 0, true);
  // saving the same again writes nothing; a change is one line; clearing a range is a line too
  app.call('saveSchools', app.call('schoolsState').value.schools);
  assert.strictEqual(app.rows('Log').filter((r) => r.action === 'School settings').length, 2);
  const again = app.call('schoolsState').value.schools;
  again.find((s) => s.code === 'NPS').ranges['lab station'] = { from: '', to: '' };
  again.find((s) => s.code === 'NPS').ranges['library loaner'] = { from: 2, to: 30 };
  const st2 = app.call('saveSchools', again).value;
  assert.deepStrictEqual(plain(st2.schools.find((s) => s.code === 'NPS').ranges), { 'library loaner': { from: 2, to: 30 } });
  assert.deepStrictEqual(app.rows('Log').filter((r) => r.action === 'School settings').slice(2).map((r) => [r.old, r['new']]),
    [['NPS lab station number range: S1 to S24', 'NPS lab station number range: no range'], ['NPS library loaner number range: L1 to L25', 'NPS library loaner number range: L2 to L30']]);
  // not a technician's setting
  assert.match(app.as(TECH).call('saveSchools', list).error, /admin/i);
  assert.match(app.as(TECH).call('previewSchools', list).error, /admin/i);
});

test('a range is refused whole when it is nonsense, naming the school and role; nothing is written', () => {
  const app = fresh();
  app.as(ADMIN);
  const bad = (edit, re) => {
    const list = app.call('schoolsState').value.schools;
    edit(list.find((s) => s.code === 'NPS'));
    assert.match(app.call('previewSchools', list).error, re);
    assert.match(app.call('saveSchools', list).error, re);
    assert.strictEqual(app.rows('Log').filter((r) => r.action === 'School settings').length, 0, 'nothing written');
  };
  bad((s) => { s.ranges = { 'lab station': { from: '5', to: '' } }; }, /NPS lab station: give both the first and the last number, or leave both blank/);
  bad((s) => { s.ranges = { 'lab station': { from: '', to: '9' } }; }, /NPS lab station: give both/);
  bad((s) => { s.ranges = { 'lab station': { from: '9', to: '3' } }; }, /NPS lab station: the first number cannot be above the last/);
  bad((s) => { s.ranges = { 'library loaner': { from: '0', to: '5' } }; }, /NPS library loaner: numbers are whole numbers from 1 to 999/);
  bad((s) => { s.ranges = { 'library loaner': { from: '1', to: '1000' } }; }, /NPS library loaner: numbers are whole numbers from 1 to 999/);
  bad((s) => { s.ranges = { 'repair loaner': { from: 'a', to: '5' } }; }, /NPS repair loaner: numbers are whole numbers/);
  bad((s) => { s.ranges = { 'repair loaner': { from: '1.5', to: '5' } }; }, /NPS repair loaner: numbers are whole numbers/);
  bad((s) => { s.ranges = { kiosk: { from: '1', to: '5' } }; }, /Only lab stations, library loaners and repair loaners have a number range/);
  bad((s) => { s.ranges = { 'sub loaner': { from: '1', to: '5' } }; }, /Only lab stations/);
});

test('a range leaves a school untouched by a save that does not name it (a field left out keeps its value)', () => {
  const app = fresh();
  setRanges(app, 'NPS', { 'lab station': [1, 24] });
  app.as(ADMIN);
  const list = app.call('schoolsState').value.schools.map((s) => ({ code: s.code, name: s.name }));
  app.call('saveSchools', list);
  assert.deepStrictEqual(plain(app.call('schoolsState').value.schools.find((s) => s.code === 'NPS').ranges), { 'lab station': { from: 1, to: 24 } });
});

// --- the Missing numbers finding -------------------------------------------------------------

test('Missing numbers: one finding per school and role lists the numbers in the range no device holds; Check level; no range, no finding', () => {
  const app = fresh();
  nesLoaners(app, ['L1', 'L2', 'L4', 'L7']);
  assert.ok(!find(app.audit(), MISSING('NES', 'library loaner')), 'no range set: no finding');
  assert.ok(!app.audit().findings.some((f) => f.check === 'missingNumbers'), 'no school has a range yet');
  setRanges(app, 'NES', { 'library loaner': [1, 7] });
  const f = find(app.audit(), MISSING('NES', 'library loaner'));
  assert.ok(f, 'the finding is there');
  assert.strictEqual(f.check, 'missingNumbers');
  assert.strictEqual(f.level, 'check');
  assert.strictEqual(f.school, 'NES');
  assert.match(f.text, /^Missing numbers: L3, L5, L6\. /);
  assert.match(f.text, /NES library loaners run L1 to L7/);
  assert.deepStrictEqual([f.serial, f.person, f.fixes.length, f.chips.length], ['', '', 0, 0], 'a list for a school: no device, no fix, no chips');
  assert.strictEqual(f.hidden, null);
  // every number held: the finding goes
  app.call('setNumber', 'FXLN0001', 'L1', {});
  ['L3', 'L5', 'L6'].forEach((n, i) => app.call('addDevice', { serial: 'FXLN001' + i, school: 'NES', role: 'library loaner', number: n, model: 'Chromebook 3110' }));
  assert.ok(!find(app.audit(), MISSING('NES', 'library loaner')), 'nothing missing, no finding');
});

test('Missing numbers: a number counts only at its own school and role; S09 holds S9; numbers outside the range are not missing and not counted', () => {
  const app = fresh();
  setRanges(app, 'NES', { 'library loaner': [1, 4], 'repair loaner': [1, 3], 'lab station': [1, 2] });
  const put = (serial, role, number, school) => assert.ok(app.call('addDevice', { serial, school: school || 'NES', role, number, model: 'Chromebook 3110' }).value.ok);
  put('FXA00001', 'library loaner', 'L1');
  put('FXA00002', 'library loaner', 'L09'); // not in 1-4
  put('FXA00003', 'library loaner', 'L03'); // L03 holds L3
  put('FXA00004', 'repair loaner', 'R2');
  put('FXA00005', 'library loaner', 'L2', 'CO'); // another school's L2 holds nothing at NES
  put('FXA00006', 'repair loaner', 'R4'); // above the range
  const a = app.audit();
  assert.match(find(a, MISSING('NES', 'library loaner')).text, /^Missing numbers: L2, L4\. /);
  assert.match(find(a, MISSING('NES', 'repair loaner')).text, /^Missing numbers: R1, R3\. /);
  assert.match(find(a, MISSING('NES', 'lab station')).text, /^Missing numbers: S1, S2\. /, 'a lab station range with no lab station holds both');
  // the repair loaner R2 does not hold library L2
  assert.ok(!/L2\b/.test(find(a, MISSING('NES', 'repair loaner')).text.split('.')[0]));
});

test('Missing numbers: the fixture lab stations S1-S24 at NPS miss S9 (the replaced one is gone from the record); a long list is cut with a count', () => {
  const app = fresh();
  setRanges(app, 'NPS', { 'lab station': [1, 24], 'library loaner': [1, 25], 'repair loaner': [1, 25] });
  const a = app.audit();
  assert.match(find(a, MISSING('NPS', 'lab station')).text, /^Missing numbers: S9\. NPS lab stations run S1 to S24, and no device holds that number\./);
  assert.ok(!find(a, MISSING('NPS', 'library loaner')) && !find(a, MISSING('NPS', 'repair loaner')), 'L1-L25 and R1-R25 are all held');
  setRanges(app, 'NES', { 'library loaner': [1, 999] });
  const long = find(app.audit(), MISSING('NES', 'library loaner')).text;
  assert.match(long, /^Missing numbers: L1, L2, L3, .*L60 and 939 more\. /, long.slice(0, 120));
  assert.ok(long.length < 600, 'the page never gets a 999-number line');
});

test('Missing numbers hides like any finding (for good, for 30 days), shows under its school filter only, and turns off with its check', () => {
  const app = fresh();
  nesLoaners(app, ['L1', 'L2', 'L4']);
  setRanges(app, 'NES', { 'library loaner': [1, 4] });
  const id = MISSING('NES', 'library loaner');
  assert.ok(find(app.audit('NES'), id));
  assert.ok(!find(app.audit('NPS'), id), 'not under another school');
  assert.ok(find(app.audit(''), id));
  assert.ok(app.call('hideFinding', id, 'we have only three', 30).value.ok);
  assert.ok(find(app.audit('NES'), id).hidden, 'hidden for 30 days');
  assert.ok(app.call('unhideFinding', id).value.ok);
  assert.strictEqual(find(app.audit('NES'), id).hidden, null);
  // the check is in Management → Audit flags: switch it off and no finding is made
  app.as(ADMIN);
  const flags = app.call('saveAuditFlags', [{ id: 'missingNumbers', on: false }]);
  assert.ok(!flags.error, flags.error);
  assert.ok(!find(app.audit('NES'), id), 'switched off');
  app.call('saveAuditFlags', [{ id: 'missingNumbers', on: true }, { id: 'missingNumbers', level: 'info' }]);
  assert.strictEqual(find(app.audit('NES'), id).level, 'info', 'an admin may make it an Info');
});

test('Missing numbers marks no device row on Search (a list for a school, like the other school-wide lists)', () => {
  const app = fresh();
  nesLoaners(app, ['L1', 'L2', 'L4']);
  setRanges(app, 'NES', { 'library loaner': [1, 4] });
  const a = app.audit();
  const all = [].concat(...Object.values(a.marks));
  assert.ok(!all.includes(MISSING('NES', 'library loaner')));
});

// --- a number is freed at once (rule 7) --------------------------------------------------------

test('every way a lab or loaner device stops holding its number puts it in Missing numbers at once: delete, bulk delete, unassign-to-spare role change, personal use', () => {
  const app = fresh();
  nesLoaners(app, ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
  setRanges(app, 'NES', { 'library loaner': [1, 6] });
  assert.ok(!find(app.audit(), MISSING('NES', 'library loaner')), 'all six held');
  const text = () => (find(app.audit(), MISSING('NES', 'library loaner')) || { text: '' }).text.replace(/\. .*/, '');
  // Delete (device page, Audit fix and replacement delete all call deleteDevice)
  assert.ok(app.call('deleteDevice', 'FXLN0002', 'e-waste: cracked', {}).value.ok);
  assert.strictEqual(text(), 'Missing numbers: L2');
  assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === 'FXLN0002').number, '', 'rule 7: a deleted device has no number');
  // Bulk delete
  const run = app.call('runBulk', 'delete', 'lost', 'FXLN0003', {});
  assert.ok(run.value && run.value.ok !== false, JSON.stringify(run).slice(0, 200));
  assert.strictEqual(text(), 'Missing numbers: L2, L3');
  // Change role away from a numbered role
  assert.ok(app.call('setRole', 'FXLN0004', 'spare', '', {}).value.ok);
  assert.strictEqual(text(), 'Missing numbers: L2, L3, L4');
  // Becoming a person's own device (loaners are not lent: the number is freed, rule 55)
  const kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NES');
  const given = app.call('assignDevice', 'FXLN0005', kid.email, { others: 'spare', personalOk: true });
  assert.ok(given.value && given.value.ok, JSON.stringify(given).slice(0, 200));
  assert.strictEqual(app.dev('FXLN0005').number, '');
  assert.strictEqual(text(), 'Missing numbers: L2, L3, L4, L5');
});

// --- auto-numbering takes the lowest free number in the range -------------------------------------

test('Plan.nextFreeNumber: the lowest free number in the range; a full range goes on above it; no range is as before', () => {
  const app = fresh();
  const P = app.ctx.Plan;
  const dev = (number, role, school) => ({ school: school || 'NES', role: role || 'library loaner', number });
  assert.strictEqual(P.nextFreeNumber('library loaner', 'NES', [dev('L1'), dev('L2')]), 'L3', 'no range: lowest free from 1, as before');
  setRanges(app, 'NES', { 'library loaner': [3, 5], 'lab station': [10, 11] });
  assert.strictEqual(P.nextFreeNumber('library loaner', 'NES', [dev('L1'), dev('L2')]), 'L3', 'the range starts at 3');
  assert.strictEqual(P.nextFreeNumber('library loaner', 'NES', []), 'L3');
  assert.strictEqual(P.nextFreeNumber('library loaner', 'NES', [dev('L3'), dev('L5')]), 'L4', 'the lowest free one, a hole inside the range');
  assert.strictEqual(P.nextFreeNumber('library loaner', 'NES', [dev('L3'), dev('L04'), dev('L5')]), 'L6', 'a full range goes on above it, never blank and never reused');
  assert.strictEqual(P.nextFreeNumber('library loaner', 'NES', [dev('L3'), dev('L4'), dev('L5'), dev('L6')]), 'L7');
  assert.strictEqual(P.nextFreeNumber('lab station', 'NES', [dev('S10', 'lab station')]), 'S11');
  assert.strictEqual(P.nextFreeNumber('repair loaner', 'NES', []), 'R1', 'a role with no range at this school is as before');
  assert.strictEqual(P.nextFreeNumber('library loaner', 'NPS', []), 'L1', 'another school has its own range (none)');
  assert.strictEqual(P.nextFreeNumber('library loaner', 'NES', [dev('L3', 'repair loaner'), dev('L4', 'library loaner', 'NPS')]), 'L3', 'only this school and this role hold numbers');
  assert.strictEqual(P.nextFreeNumber('kiosk', 'NES', []), '', 'kiosks have place codes: no suggestion');
});

test('Change role, Add, Bulk change role and Import give the lowest free number in the range', () => {
  const app = fresh();
  setRanges(app, 'NES', { 'library loaner': [3, 5], 'repair loaner': [20, 22] });
  const r1 = app.call('addDevice', { serial: 'FXAUTO01', school: 'NES', role: 'library loaner', model: 'Chromebook 3110' });
  assert.ok(r1.value.ok, JSON.stringify(r1));
  assert.strictEqual(app.dev('FXAUTO01').number, 'L3', 'Add');
  app.call('addDevice', { serial: 'FXAUTO02', school: 'NES', role: 'spare', model: 'Chromebook 3110' });
  assert.ok(app.call('setRole', 'FXAUTO02', 'library loaner', '', {}).value.ok);
  assert.strictEqual(app.dev('FXAUTO02').number, 'L4', 'Change role');
  app.call('addDevice', { serial: 'FXAUTO03', school: 'NES', role: 'spare', model: 'Chromebook 3110' });
  const bulk = app.call('runBulk', 'role', 'repair loaner', 'FXAUTO03', {});
  assert.ok(bulk.value && bulk.value.ok !== false, JSON.stringify(bulk).slice(0, 200));
  assert.strictEqual(app.dev('FXAUTO03').number, 'R20', 'Bulk change role');
  // the device page's Number… box suggests the same one
  assert.strictEqual(app.call('devicePage', 'FXAUTO03').value.nextNumber, 'R21');
  // Import (a devices file, a new serial with a numbered role and no number)
  const csv = 'Serial,School,Role,Number,Model\nFXAUTO04,NES,library loaner,,Chromebook 3110\n';
  const pv = app.call('previewImport', csv, 'devices', {});
  assert.ok(pv.value, JSON.stringify(pv).slice(0, 300));
  const done = app.call('runImport', csv, 'devices', {}, null);
  assert.ok(done.value && done.value.ok !== false, JSON.stringify(done).slice(0, 300));
  assert.strictEqual(app.dev('FXAUTO04').number, 'L5', 'Import');
});

// --- the number-move check is gone ------------------------------------------------------------

test('the number-move check is dropped: no numberMove check, finding or fix; Number… on the device page still moves a number by hand', () => {
  const app = fresh();
  app.ctx.now_ = () => new Date('2026-12-10T12:00:00Z'); // the fixtures' day: the old check fired here
  const a = app.audit();
  assert.ok(!a.flags.some((f) => f.id === 'numberMove'), 'not a check any more');
  assert.ok(!a.findings.some((f) => f.check === 'numberMove' || /^numberMove:/.test(f.id)));
  assert.ok(a.flags.some((f) => f.id === 'missingNumbers' && f.level === 'check' && f.on), 'the new check is on, at Check');
  // the lab station that replaced S9: delete the old one, S9 is missing, the new one takes it by Number…
  setRanges(app, 'NPS', { 'lab station': [1, 24] });
  const sv = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'lab station' && !d.number);
  assert.ok(sv, 'the replacement station has no number');
  assert.match(find(app.audit(), MISSING('NPS', 'lab station')).text, /^Missing numbers: S9\./);
  assert.ok(app.call('setNumber', sv.serial, 'S9', {}).value.ok);
  assert.ok(!find(app.audit(), MISSING('NPS', 'lab station')), 'it holds S9 now');
  // a number held by another device is still moved only on a technician's say-so (rule 39)
  const holder = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'lab station' && d.number === 'S10');
  assert.deepStrictEqual(plain(app.call('setNumber', sv.serial, 'S10', {}).value.taken), { number: 'S10', serial: holder.serial });
  assert.ok(app.call('setNumber', sv.serial, 'S10', { move: true }).value.ok);
  assert.strictEqual(app.dev(holder.serial).number, '');
  assert.match(find(app.audit(), MISSING('NPS', 'lab station')).text, /^Missing numbers: S9\./, 'S9 is free again: the move left it');
});

// --- the rules every path keeps ----------------------------------------------------------------

test('rules 7, 8, 9: a deleted device has no number and is given none, however many numbers are missing; Undelete brings it back bare', () => {
  const app = fresh();
  nesLoaners(app, ['L1', 'L2', 'L3']);
  setRanges(app, 'NES', { 'library loaner': [1, 5] });
  assert.ok(app.call('deleteDevice', 'FXLN0002', 'lost: left on the bus', {}).value.ok);
  assert.match(find(app.audit(), MISSING('NES', 'library loaner')).text, /^Missing numbers: L2, L4, L5\./);
  const del = app.rows('Deleted_Devices').find((d) => d.serial === 'FXLN0002');
  assert.strictEqual(del.number, '', 'rule 7');
  // rule 8: nothing gives a deleted device a number, by hand, by role or by the auto-numbering
  const said = (r) => (r.value && r.value.message) || r.error || '';
  assert.match(said(app.call('setNumber', 'FXLN0002', 'L2', {})), /deleted/i);
  assert.match(said(app.call('setRole', 'FXLN0002', 'library loaner', '', {})), /deleted/i);
  assert.ok(!app.dev('FXLN0002'), 'still not in inventory');
  assert.strictEqual(app.rows('Deleted_Devices').find((d) => d.serial === 'FXLN0002').number, '');
  // rule 9: Undelete returns it as a bare Spare: no number, and the finding still lists L2
  assert.ok(app.call('undeleteDevice', 'FXLN0002', {}).value.ok);
  assert.deepStrictEqual([app.dev('FXLN0002').role, app.dev('FXLN0002').number, app.dev('FXLN0002').person], ['spare', '', '']);
  assert.match(find(app.audit(), MISSING('NES', 'library loaner')).text, /^Missing numbers: L2, L4, L5\./);
});

test('rule 17: Undo of the change that auto-numbered a device frees the number again; Undo of a delete does not bring the number back', () => {
  const app = fresh();
  nesLoaners(app, ['L1', 'L2']);
  setRanges(app, 'NES', { 'library loaner': [1, 4] });
  app.call('addDevice', { serial: 'FXUND001', school: 'NES', role: 'spare', model: 'Chromebook 3110' });
  const r = app.call('setRole', 'FXUND001', 'library loaner', '', {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(app.dev('FXUND001').number, 'L3');
  assert.match(find(app.audit(), MISSING('NES', 'library loaner')).text, /^Missing numbers: L4\./);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.ok(u.ok, JSON.stringify(u));
  assert.strictEqual(app.dev('FXUND001').number, '');
  assert.match(find(app.audit(), MISSING('NES', 'library loaner')).text, /^Missing numbers: L3, L4\./);
  // a delete, then its Undo: the device comes back a bare Spare with no number (rules 7 and 9)
  const d = app.call('deleteDevice', 'FXLN0001', 'e-waste: cracked', {}).value;
  assert.ok(d.ok);
  assert.match(find(app.audit(), MISSING('NES', 'library loaner')).text, /^Missing numbers: L1, L3, L4\./);
  const ud = app.call('undoTransaction', d.txId, '', {}).value;
  assert.ok(ud.ok, JSON.stringify(ud));
  assert.deepStrictEqual([app.dev('FXLN0001').role, app.dev('FXLN0001').number], ['spare', '']);
  assert.match(find(app.audit(), MISSING('NES', 'library loaner')).text, /^Missing numbers: L1, L3, L4\./);
});

test('rules 5, 6: auto-numbering never assigns a person or blanks a required field; a numbered role with a full range still gets a number', () => {
  const app = fresh();
  setRanges(app, 'NES', { 'library loaner': [1, 1] });
  app.call('addDevice', { serial: 'FXFULL01', school: 'NES', role: 'library loaner', model: 'Chromebook 3110' });
  app.call('addDevice', { serial: 'FXFULL02', school: 'NES', role: 'library loaner', model: 'Chromebook 3110' });
  assert.deepStrictEqual([app.dev('FXFULL01').number, app.dev('FXFULL02').number], ['L1', 'L2']);
  [app.dev('FXFULL01'), app.dev('FXFULL02')].forEach((d) => assert.deepStrictEqual([d.person, d.school, d.role], ['', 'NES', 'library loaner']));
  // required: a role-less add is refused as before
  assert.match(app.call('addDevice', { serial: 'FXFULL03', school: 'NES', role: '', model: 'Chromebook 3110' }).error, /role/i);
});
