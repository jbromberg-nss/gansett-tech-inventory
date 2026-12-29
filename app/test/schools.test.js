// T59 (ADR-0005 rules 45 and 51): schools are data. Management → Schools has a button per school and Add a
// school; a school has a permanent code, a name, a staff OU, a student OU pattern and a role OU per role.
// Retiring is refused until the school holds nothing. Every save previews, writes one Log entry, and is admin-only.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const logOf = (app) => app.rows('Log').filter((r) => r.action === 'School settings');

test('an empty Schools tab: the sample schools, staff OU only at the elementary school, no role OU; admins only', () => {
  const app = makeApp({ as: ADMIN });
  const st = app.call('schoolsState').value;
  assert.strictEqual(st.source, 'sample');
  assert.deepStrictEqual(st.schools.map((s) => s.code), ['NES', 'NPS', 'NHS', 'CO', 'OOD']);
  assert.deepStrictEqual(plain(app.ctx.Core.SCHOOLS), ['NES', 'NPS', 'NHS', 'CO', 'OOD']);
  assert.deepStrictEqual(st.schools.map((s) => s.staffOu), ['/NES/Faculty', '', '', '', ''], 'staff OU is blank everywhere but NES (rule 51)');
  assert.deepStrictEqual(st.schools.map((s) => s.studentOu), ['/NES/Students/<class year>', '/NPS/Students/<class year>', '/NHS/Students/<class year>', '', '']);
  assert.ok(st.schools.every((s) => s.name && Object.values(s.roleOus).every((v) => v === '')), 'a name each, and no role OU set');
  assert.strictEqual(app.book.tab('Schools').length, 1, 'only the header: nothing written');
  assert.match(app.as(TECH).call('schoolsState').error, /admin/i);
  assert.match(app.as(TECH).call('saveSchools', st.schools).error, /admin/i);
  assert.match(app.as(TECH).call('previewSchools', st.schools).error, /admin/i);
  assert.match(app.as(TECH).call('schoolHolds', 'NPS').error, /admin/i);
});

test('Schools.ous(code) answers a school\'s staff OU, student OU pattern and role OUs for the summer checklist', () => {
  const app = makeApp({ as: ADMIN }).schools();
  assert.deepStrictEqual(plain(app.ctx.Schools.ous('NPS')), { code: 'NPS', name: 'Middle school', staffOu: '', studentOu: '/NPS/Students/<class year>',
    roleOus: { spare: '/NPS/Students/Spares', 'library loaner': '/NPS/Students/Library Loaners', 'repair loaner': '/NPS/Students/Repair Loaners',
      'lab station': '/NPS/Students/Computer Lab', kiosk: '/NPS/Students/Kiosks' },
    iiqLocation: 'Middle school', hostPrefix: 'NPS', transitionOu: '/NPS/Students/Transition', lowestDeviceGrade: '' });
  assert.strictEqual(app.ctx.Schools.ous('NES').roleOus.spare, '');
  assert.strictEqual(app.ctx.Schools.ous('ZZZ'), null);
});

test('saving fills the Schools tab; a role OU, one Log entry per changed setting in one transaction; nothing changed writes nothing', () => {
  const app = makeApp({ as: ADMIN });
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NES').roleOus.spare = '/Fake NES/Spares';
  list.find((s) => s.code === 'NES').name = 'Elementary school (renamed)';
  const p = app.call('previewSchools', list).value;
  assert.strictEqual(p.creates, true);
  assert.deepStrictEqual(p.changes.map((c) => [c.label, c.old, c['new']]), [['NES name', 'Elementary school', 'Elementary school (renamed)'], ['NES spare OU', '', '/Fake NES/Spares']]);
  assert.strictEqual(app.book.tab('Schools').length, 1, 'a preview writes nothing');
  const st = app.call('saveSchools', list).value;
  assert.strictEqual(st.source, 'tab');
  assert.strictEqual(st.schools[0].roleOus.spare, '/Fake NES/Spares');
  assert.strictEqual(app.book.tab('Schools').length, 6, 'one row per school');
  assert.deepStrictEqual(plain(app.book.tab('Schools')[1].slice(0, 5)), ['NES', 'Elementary school (renamed)', '/NES/Faculty', '/NES/Students/<class year>', '/Fake NES/Spares']);
  const log = logOf(app);
  assert.deepStrictEqual(log.map((r) => r['new']), ['Filled in the Schools tab of the master record', 'NES name: Elementary school (renamed)', 'NES spare OU: /Fake NES/Spares']);
  assert.strictEqual(new Set(log.map((r) => r.txId)).size, 1, 'one transaction');
  assert.ok(log.every((r) => r.system === 'Setting' && r.tech === ADMIN));
  assert.strictEqual(log[2].old, 'NES spare OU: (blank)');
  app.call('saveSchools', app.call('schoolsState').value.schools);
  assert.strictEqual(logOf(app).length, 3, 'saving the same again writes nothing');
  // A later save changes the one setting.
  const again = app.call('schoolsState').value.schools;
  again.find((s) => s.code === 'NES').roleOus.spare = '';
  app.call('saveSchools', again);
  assert.deepStrictEqual(logOf(app).slice(3).map((r) => [r.old, r['new']]), [['NES spare OU: /Fake NES/Spares', 'NES spare OU: (blank)']]);
  assert.strictEqual(app.ctx.Core.roleOuFor('NES', 'spare'), null);
});

test('nonsense is refused whole, naming the box: a path with no leading slash, a trailing slash, a year in a role OU, two years, no name', () => {
  const app = makeApp({ as: ADMIN });
  const bad = (edit, re) => {
    const list = app.call('schoolsState').value.schools;
    edit(list.find((s) => s.code === 'NPS'));
    assert.match(app.call('previewSchools', list).error, re);
    assert.match(app.call('saveSchools', list).error, re);
    assert.strictEqual(app.book.tab('Schools').length, 1, 'nothing written');
  };
  bad((s) => { s.roleOus.spare = 'NPS/Spares'; }, /NPS spare OU is an OU path in Google Admin such as \/Parent\/Child/);
  bad((s) => { s.roleOus.kiosk = '/NPS/Kiosks/'; }, /NPS kiosk OU is an OU path/);
  bad((s) => { s.roleOus['lab station'] = '/NPS/<class year>'; }, /NPS lab station OU is an OU path/);
  bad((s) => { s.staffOu = '/NPS//Faculty'; }, /NPS staff OU is an OU path/);
  bad((s) => { s.studentOu = '/NPS/<class year>/<class year>'; }, /NPS student OU pattern is an OU path.*<class year>.*once/);
  bad((s) => { s.name = '  '; }, /NPS: give the school a name/);
  assert.match(app.call('saveSchools', []).error, /Keep at least one school/);
  assert.match(app.call('saveSchools', [{ code: 'NPS', name: 'A' }, { code: 'nps', name: 'B' }]).error, /same code/);
});

test('Add a school: a permanent code (2 to 8 capital letters or digits) and a name; its student OU pattern starts under its own Students OU', () => {
  const app = makeApp({ as: ADMIN }).schools();
  const list = app.call('schoolsState').value.schools;
  assert.match(app.call('saveSchools', list.concat([{ code: 'X', name: 'Too short' }])).error, /2 to 8 capital letters or digits/);
  assert.match(app.call('saveSchools', list.concat([{ code: '9AB', name: 'Starts with a digit' }])).error, /2 to 8 capital letters or digits/);
  assert.match(app.call('saveSchools', list.concat([{ code: 'NMS', name: '' }])).error, /The new school: give the school a name/);
  const st = app.call('saveSchools', list.concat([{ code: 'nms', name: 'New middle school' }])).value;
  const nms = st.schools.find((s) => s.code === 'NMS');
  assert.deepStrictEqual(plain([nms.name, nms.staffOu, nms.studentOu]), ['New middle school', '', '/NMS/Students/<class year>']);
  assert.deepStrictEqual(plain(app.ctx.Core.SCHOOLS), ['NES', 'NPS', 'NHS', 'CO', 'OOD', 'NMS'], 'the new school is a school everywhere at once');
  assert.deepStrictEqual(logOf(app).map((r) => r['new']), ['NMS school: New middle school']);
  // Its code is the key in every record: the page's pickers, a technician's home schools and a device's school accept it.
  assert.strictEqual(app.call('saveTech', 'newtech@nssk12.org', 'tech', 'NMS NPS').value.ok, true);
  app.as('astella@nssk12.org');
  const add = app.call('addDevice', { serial: 'FXNMS001', school: 'NMS', role: 'spare', model: 'Test' });
  assert.strictEqual(add.value.ok, true, JSON.stringify(add));
  // The code cannot be changed: a different code is a different school.
  app.as(ADMIN);
  const renamed = st.schools.map((s) => (s.code === 'NMS' ? Object.assign({}, s, { code: 'NMX' }) : s));
  assert.match(app.call('saveSchools', renamed).error, /NMS still holds 1 device/, 'NMS is missing from the list, so this is a retire of it, refused');
});

test('retiring a school is refused until it holds no devices, deleted devices or technician home schools; the page can list what is left', () => {
  const app = makeApp({ as: ADMIN }).schools();
  const keep = (without) => app.call('schoolsState').value.schools.filter((s) => s.code !== without);
  let err = app.call('saveSchools', keep('NPS')).error;
  assert.match(err, /^NPS still holds \d+ devices?, .*technician.* with it as a home school, so it cannot be retired\. Move or delete the devices in Management → Bulk actions/);
  assert.ok(!/@|nssk12/.test(err), 'an error names no person');
  const h = app.call('schoolHolds', 'NPS').value;
  assert.ok(h.devices > 100 && h.techs.includes('astella@nssk12.org'));
  assert.deepStrictEqual(app.call('schoolHolds', 'OOD').value.techs, []);
  // A school with nothing in it: add, then retire.
  app.call('saveSchools', app.call('schoolsState').value.schools.concat([{ code: 'TMP', name: 'Temporary' }]));
  assert.deepStrictEqual(plain(app.call('schoolHolds', 'TMP').value), { code: 'TMP', devices: 0, deleted: 0, techs: [] });
  assert.strictEqual(app.call('saveSchools', keep('TMP')).value.schools.some((s) => s.code === 'TMP'), false);
  assert.deepStrictEqual(plain(app.ctx.Core.SCHOOLS), ['NES', 'NPS', 'NHS', 'CO', 'OOD']);
  assert.strictEqual(logOf(app).filter((r) => r['new'] === 'TMP school: (blank)').length, 1, 'history keeps the code and the name');
  assert.strictEqual(logOf(app).filter((r) => r.old === 'TMP school: Temporary').length, 1);
  // A deleted device holds a school too, until it is undeleted or the school is kept.
  app.call('saveSchools', app.call('schoolsState').value.schools.concat([{ code: 'TMP', name: 'Temporary' }]));
  app.as(TECH);
  assert.strictEqual(app.call('addDevice', { serial: 'FXTMP001', school: 'TMP', role: 'spare', model: 'Test' }).value.ok, true);
  assert.strictEqual(app.call('deleteDevice', 'FXTMP001', 'other: test', { warrantyOk: true }).value.ok, true);
  app.as(ADMIN);
  assert.deepStrictEqual(plain(app.call('schoolHolds', 'TMP').value), { code: 'TMP', devices: 0, deleted: 1, techs: [] });
  assert.match(app.call('saveSchools', keep('TMP')).error, /^TMP still holds 1 deleted device, so it cannot be retired/);
});

test('the preview counts Chromebooks that already sit elsewhere than a changed role OU, and OUs the nightly read did not see', () => {
  const app = runCopies(makeApp({ as: ADMIN })).schools();
  const list = app.call('schoolsState').value.schools;
  const nps = list.find((s) => s.code === 'NPS');
  nps.roleOus.spare = '/NPS/Students/Spares Moved';
  nps.roleOus.kiosk = '/NPS/Students/Kiosks'; // unchanged
  const p = app.call('previewSchools', list).value;
  const spares = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare' && app.rows('GAdmin_Copy').some((c) => c.serial === d.serial)).length;
  assert.deepStrictEqual(plain(p.effects), [{ code: 'NPS', role: 'spare', count: spares, ou: '/NPS/Students/Spares Moved' }]);
  assert.deepStrictEqual(plain(p.unknownOus), ['/NPS/Students/Spares Moved'], 'not in Google Admin as far as the last nightly read knows');
  assert.ok(spares > 0);
  // Saving moves nothing by itself.
  const g = app.ctx.Services.gadmin();
  const was = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare').map((d) => g.getDevice(d.serial) && g.getDevice(d.serial).orgUnitPath);
  app.call('saveSchools', list);
  assert.deepStrictEqual(app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare').map((d) => g.getDevice(d.serial) && g.getDevice(d.serial).orgUnitPath), was);
});

test('a student OU pattern of a school\'s own places its students and tells Audit which school holds a class year', () => {
  const app = runCopies(makeApp({ as: ADMIN })).schools();
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NPS').studentOu = '/NPS/Students/<class year>'; // unchanged
  const C = app.ctx.Core;
  assert.deepStrictEqual(plain(C.classYearSchools(['/NPS/Students/2034', '/NHS/Students/2030', '/NHS/Students/Spares'])), { 2034: ['NPS'], 2030: ['NHS'] });
  list.find((s) => s.code === 'NHS').studentOu = '/Upper/Pupils/<class year>';
  app.call('saveSchools', list);
  assert.deepStrictEqual(plain(C.classYearSchools(['/NPS/Students/2034', '/Upper/Pupils/2030', '/NHS/Students/2030'])), { 2034: ['NPS'], 2030: ['NHS'] });
  assert.strictEqual(C.ouFor({ school: 'NHS', role: 'assigned' }, { email: 'xyz30@nssk12.org', role: 'student', school: 'NHS' }), '/Upper/Pupils/2030');
  // Blank leaves the OU alone.
  list.find((s) => s.code === 'NHS').studentOu = '';
  app.call('saveSchools', list);
  assert.strictEqual(C.ouFor({ school: 'NHS', role: 'assigned' }, { email: 'xyz30@nssk12.org', role: 'student', school: 'NHS' }), null);
  assert.deepStrictEqual(plain(C.classYearSchools(['/Upper/Pupils/2030'])), {}, 'no pattern: no class year belongs here');
});

test('a staff OU is for Chromebooks: set at a school, a staff Chromebook goes there; blank leaves the OU alone', () => {
  const app = makeApp({ as: ADMIN }).schools();
  const C = app.ctx.Core;
  const staff = { email: 'twolff@nssk12.org', role: 'staff', school: 'CO' };
  assert.strictEqual(C.ouFor({ school: 'NES', role: 'assigned' }, staff), '/NES/Faculty');
  assert.strictEqual(C.ouFor({ school: 'NPS', role: 'assigned' }, staff), null);
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NPS').staffOu = '/NPS/Staff Chromebooks';
  app.call('saveSchools', list);
  assert.strictEqual(C.ouFor({ school: 'NPS', role: 'assigned' }, staff), '/NPS/Staff Chromebooks');
  assert.deepStrictEqual(logOf(app).map((r) => r['new']), ['NPS staff OU: /NPS/Staff Chromebooks']);
});

test('another execution sees a saved school at once (the cache is cleared), and a broken tab falls back to the samples with a note', () => {
  const app = makeApp({ as: ADMIN }).schools();
  app.call('saveSchools', app.call('schoolsState').value.schools.concat([{ code: 'NMS', name: 'New' }]));
  const key = Object.keys(app.gas.state.cache).filter((k) => /school/.test(k));
  assert.ok(key.length === 1 && JSON.parse(app.gas.state.cache[key[0]]).list.some((s) => s.code === 'NMS'), 'the cache holds the saved list, not the old one');
  assert.ok(app.call('schoolsState').value.schools.some((s) => s.code === 'NMS'));
  // A hand edit that leaves a duplicate row: the first wins, and the page says so.
  app.book.getSheetByName('Schools').rows.push(app.book.tab('Schools')[1].slice());
  app.ctx.Schools.forget();
  const st = app.call('schoolsState').value;
  assert.strictEqual(st.schools.filter((s) => s.code === 'NES').length, 1);
  assert.match(st.problems[0], /lists NES twice/);
});
