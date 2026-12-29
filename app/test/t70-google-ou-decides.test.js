// T70 (ADR-0005 rules 45 to 47 and 63): the Google OU decides a device's school and class-year OU, and schools
// are data in the code too. A student's device follows the OU the student sits in (People's orgUnit, read
// nightly); IIQ's school and the email's year are hints for a student whose OU says nothing. A mismatch is
// reported once, by the other-school finding. IIQ location names, hostname prefixes and the Transition OU are
// settings on Management → Schools; the staff OU words Audit's person-and-device check uses are a District setting.
// Rollover step 3 also counts devices still assigned to former users of the graduated class.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const find = (list, id) => list.findings.find((f) => f.id === id);
const of = (list, check) => list.findings.filter((f) => f.check === check);

const kid = (o) => Object.assign({ email: 'vliuzzi32@nssk12.org', role: 'student', school: 'NPS', grade: '6', firstName: 'V', lastName: 'L', transition: false, orgUnit: '' }, o);
const dev = { school: 'NPS', role: 'assigned' };

// --- Core: where a student's device goes -------------------------------------------------------------------

test('the OU the student sits in decides the device\'s OU: a retained student (OU 2033, email 32) gets 2033, never 2032', () => {
  const C = makeApp().ctx.Core;
  assert.strictEqual(C.ouFor(dev, kid({ orgUnit: '/NPS/Students/2033' })), '/NPS/Students/2033');
  // The email's year is only a hint, used when the OU says nothing.
  assert.strictEqual(C.ouFor(dev, kid({ orgUnit: '' })), '/NPS/Students/2032');
  assert.strictEqual(C.ouFor(dev, kid({ orgUnit: '/NPS/Students/Testing' })), '/NPS/Students/2032', 'an OU that is no class-year OU says nothing');
});

test('IIQ\'s school is only a hint: a class IIQ has raised to a school whose class-year OU does not exist keeps the OU the student is in', () => {
  const C = makeApp().ctx.Core;
  const raised = kid({ email: 'x31@nssk12.org', school: 'NHS', orgUnit: '/NPS/Students/2031' });
  assert.strictEqual(C.ouFor({ school: 'NPS', role: 'assigned' }, raised), '/NPS/Students/2031', 'not /NHS/Students/2031, which Google Admin does not have');
  assert.strictEqual(C.ouFor({ school: 'NPS', role: 'assigned' }, kid({ email: 'x31@nssk12.org', school: 'NHS', orgUnit: '' })), '/NHS/Students/2031', 'with no OU the school hint is used');
});

test('the annotated location names the school of the student\'s OU, with the grade as before', () => {
  const C = makeApp().ctx.Core;
  const raised = kid({ email: 'x31@nssk12.org', school: 'NHS', grade: '9', orgUnit: '/NPS/Students/2031' });
  assert.strictEqual(C.annotatedLocation(dev, raised), 'NPS (9th)');
  assert.strictEqual(C.annotatedLocation(dev, kid({ orgUnit: '' })), 'NPS (6th)', 'no OU: the person\'s school, as before');
  const staff = { email: 'twolff@nssk12.org', role: 'staff', school: 'CO', grade: '' };
  assert.strictEqual(C.annotatedLocation({ school: 'CO', role: 'assigned' }, staff), 'CO (Staff)', 'staff are untouched');
});

test('Transition Academy students: the OU they sit in; with none known, a school\'s Transition OU; none set at all leaves the OU alone', () => {
  const C = makeApp().ctx.Core;
  const t = kid({ email: 'hnoda26@nssk12.org', transition: true, orgUnit: '/NPS/Students/Transition' });
  assert.strictEqual(C.ouFor(dev, t), '/NPS/Students/Transition');
  assert.strictEqual(C.ouFor(dev, kid({ email: 'hnoda26@nssk12.org', transition: true })), '/NPS/Students/Transition', 'from the school that has a Transition OU');
  const none = C.sampleSchools().map((s) => Object.assign({}, s, { transitionOu: '' }));
  assert.strictEqual(C.ouFor(dev, kid({ email: 'hnoda26@nssk12.org', transition: true }), '', none), null, 'no Transition OU set: the OU is left alone, never guessed');
});

// --- the nightly People copy and the page ------------------------------------------------------------------

test('a retained student\'s device keeps its OU when it is edited (it used to move to the 2032 OU; a notes edit, because an assigned device has no room)', () => {
  const app = runCopies(makeApp({ as: TECH }));
  const g = app.ctx.Services.gadmin();
  assert.strictEqual(g.getDevice('FXSKQ44').orgUnitPath, '/NPS/Students/2033');
  const r = app.call('editDevice', 'FXSKQ44', { notes: 'checked in at the desk' }, {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(g.getDevice('FXSKQ44').orgUnitPath, '/NPS/Students/2033');
  assert.ok(!app.rows('Log').some((l) => l.serial === 'FXSKQ44' && l.field === 'orgUnitPath'), 'no OU move in the Log');
  const a = app.call('auditList', '').value;
  assert.strictEqual(find(a, 'ou:FXSKQ44'), undefined, 'and no wrong-OU finding for it');
});

test('a class IIQ has moved to another school: the OU and earlier-change findings the old code made do not appear, and nothing asks Google for an OU it lacks', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const S = app.ctx.Store;
  const kids = S.read('People').filter((p) => p.role === 'student' && p.orgUnit === '/NPS/Students/2031');
  assert.ok(kids.length >= 10);
  S.commit({ updates: kids.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, { school: 'NHS' }) })) });
  const mine = new Set(kids.map((p) => p.email));
  const devices = S.read('Devices').filter((d) => d.role === 'assigned' && mine.has(d.person));
  assert.ok(devices.length >= 10);
  const a = app.call('auditList', '').value;
  assert.deepStrictEqual(plain(devices.filter((d) => find(a, 'ou:' + d.serial)).map((d) => d.serial)), [], 'the OU they sit in already is the OU to write');
  // A resync writes nothing to the OU.
  const g = app.ctx.Services.gadmin();
  const before = devices.map((d) => g.getDevice(d.serial).orgUnitPath);
  devices.slice(0, 3).forEach((d) => app.call('resyncDevice', d.serial));
  assert.deepStrictEqual(plain(devices.map((d) => g.getDevice(d.serial).orgUnitPath)), plain(before));
  assert.strictEqual(app.rows('Log').filter((l) => l.system === 'GAdmin' && l.field === 'orgUnitPath').length, 0);
});

test('a mismatch is reported once, by the other-school finding: the device\'s own school check stays quiet for the same device', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const S = app.ctx.Store;
  const people = Object.fromEntries(S.read('People').map((p) => [p.email, p]));
  const d = S.read('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && people[x.person] && people[x.person].orgUnit === '/NPS/Students/2032' && app.ctx.Services.gadmin().getDevice(x.serial));
  S.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, { school: 'NES' }) }] });
  // The record says NES, the student's class is at NPS and the device already sits in the student's OU.
  const a = app.call('auditList', '').value;
  const mine = a.findings.filter((f) => f.serial === d.serial && ['otherSchool', 'school', 'ou'].includes(f.check)).map((f) => f.check).sort();
  assert.ok(mine.includes('otherSchool'), mine.join());
  assert.ok(!mine.includes('school'), 'the same mismatch is not reported twice: ' + mine.join());
});

// --- schools are data in the code too ----------------------------------------------------------------------

test('Management → Schools holds an IIQ location name, a hostname prefix and a Transition OU for each school; the sample ones are made up', () => {
  const app = makeApp({ as: ADMIN });
  const st = app.call('schoolsState').value;
  const by = Object.fromEntries(st.schools.map((s) => [s.code, s]));
  assert.deepStrictEqual(st.schools.map((s) => [s.code, s.iiqLocation, s.hostPrefix, s.transitionOu]), [
    ['NES', 'Elementary school', 'NES', ''], ['NPS', 'Middle school', 'NPS', '/NPS/Students/Transition'], ['NHS', 'High school', 'NHS', ''],
    ['CO', 'Central Office', 'CO', ''], ['OOD', 'Out of district', '', '']]);
  assert.ok(Object.keys(by.NPS.dflt).includes('iiqLocation') && by.NPS.dflt.hostPrefix === 'NPS', 'each has its Default');
  assert.strictEqual(app.book.tab('Schools').length, 1, 'the tab stays empty until a save');
});

test('the three settings are saved with the Schools tab, one Log line each, and checked: no two schools share a location or a prefix', () => {
  const app = makeApp({ as: ADMIN });
  const list = app.call('schoolsState').value.schools;
  const nps = list.find((s) => s.code === 'NPS');
  Object.assign(nps, { iiqLocation: 'Pier Middle', hostPrefix: 'PIER', transitionOu: '/NPS/Students/Academy' });
  const p = app.call('previewSchools', list).value;
  assert.deepStrictEqual(p.changes.map((c) => [c.label, c.old, c['new']]), [
    ['NPS IIQ location name', 'Middle school', 'Pier Middle'], ['NPS hostname prefix', 'NPS', 'PIER'], ['NPS Transition OU', '/NPS/Students/Transition', '/NPS/Students/Academy']]);
  const st = app.call('saveSchools', list).value;
  assert.deepStrictEqual(st.schools.find((s) => s.code === 'NPS').hostPrefix, 'PIER');
  assert.strictEqual(app.book.tab('Schools')[0].length, app.ctx.Schema.tabs.Schools.length);
  const log = app.rows('Log').filter((r) => r.action === 'School settings');
  assert.ok(log.some((l) => l.old === 'NPS hostname prefix: NPS' && l['new'] === 'NPS hostname prefix: PIER'));
  // A second school with the same IIQ location or prefix is refused whole.
  const dup = plain(st.schools);
  dup.find((s) => s.code === 'NHS').iiqLocation = 'pier middle ';
  assert.match(app.call('saveSchools', dup).error, /IIQ location .* NPS/i);
  const dup2 = plain(st.schools);
  dup2.find((s) => s.code === 'NHS').hostPrefix = 'pier';
  assert.match(app.call('saveSchools', dup2).error, /prefix .* NPS/i);
  const bad = plain(st.schools);
  bad.find((s) => s.code === 'NHS').hostPrefix = 'N H S!';
  assert.match(app.call('saveSchools', bad).error, /prefix/i);
  const badOu = plain(st.schools);
  badOu.find((s) => s.code === 'NPS').transitionOu = 'NPS/Students/Academy';
  assert.match(app.call('saveSchools', badOu).error, /OU path/);
  // A blank is allowed and means the setting is off for that school.
  const blank = plain(st.schools);
  blank.find((s) => s.code === 'NPS').hostPrefix = '';
  assert.strictEqual(app.call('saveSchools', blank).value.schools.find((s) => s.code === 'NPS').hostPrefix, '');
});

test('IIQ location names come from the schools: renaming one changes which school the nightly copy gives people', () => {
  const app = makeApp({ as: ADMIN });
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NPS').iiqLocation = 'Renamed in IIQ';
  app.call('saveSchools', list);
  runCopies(app);
  const people = app.rows('People').filter((p) => p.role === 'student' && /^\/NPS\/Students\/\d{4}$/.test(p.orgUnit));
  assert.ok(people.length > 100);
  // IIQ's name no longer matches: the school comes from the OU, and says so.
  assert.ok(people.every((p) => p.school === 'NPS' && p.schoolSource === 'GAdmin OU'), 'school from the OU when IIQ\'s name is not a school\'s');
  const nes = app.rows('People').filter((p) => p.role === 'student' && p.orgUnit.startsWith('/NES/'));
  assert.ok(nes.every((p) => p.school === 'NES' && p.schoolSource === 'IIQ'), 'the other schools still match');
});

test('the OU\'s top level names the school by the school\'s code, name or one of its OUs (Central Office\'s own OU is not its code)', () => {
  const C = makeApp().ctx.Core;
  assert.strictEqual(C.schoolOfOu('/NPS/Students/2033'), 'NPS');
  assert.strictEqual(C.schoolOfOu('/Central Office/Staff'), 'CO', 'by the school\'s name');
  assert.strictEqual(C.schoolOfOu('/Service Accounts'), '');
  assert.strictEqual(C.schoolOfOu(''), '');
  const list = C.sampleSchools().map((s) => s.code === 'NHS' ? Object.assign({}, s, { studentOu: '/Upper/Pupils/<class year>' }) : s);
  assert.strictEqual(C.schoolOfOu('/Upper/Pupils/2030', list), 'NHS', 'by the first level of its student OU pattern');
});

test('hostname prefixes come from the schools: a renamed prefix moves the school checks with it, and a blank one is off', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const before = app.call('auditList', '').value;
  // Give NPS the prefix PIER: NPS-named laptops are no longer NPS's; NHS gets NPS as well.
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NPS').hostPrefix = 'PIER';
  list.find((s) => s.code === 'NHS').hostPrefix = '';
  app.call('saveSchools', list);
  const after = app.call('auditList', '').value;
  // With no school owning the NPS or NHS prefix, those hostnames count as factory names.
  assert.ok(of(after, 'pdqFactory').length > of(before, 'pdqFactory').length, 'hostnames with no known prefix are factory names');
  assert.ok(of(after, 'pdqFactory').some((f) => /^NPS|^NHS/i.test(f.text)));
});

test('hostname prefixes: with no school having one the factory-name check cannot run, and says nothing', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const list = app.call('schoolsState').value.schools;
  list.forEach((s) => { s.hostPrefix = ''; });
  app.call('saveSchools', list);
  const a = app.call('auditList', '').value;
  assert.deepStrictEqual(plain(of(a, 'pdqFactory').map((f) => f.id)), [], 'no prefix set anywhere: not every host is a factory name');
});

test('Core.hostSchool: the longest prefix wins, case does not matter', () => {
  const C = makeApp().ctx.Core;
  const list = C.sampleSchools().map((s) => s.code === 'CO' ? Object.assign({}, s, { hostPrefix: 'COMP' }) : s);
  assert.strictEqual(C.hostSchool('nps7440-wolff', list), 'NPS');
  assert.strictEqual(C.hostSchool('COMP-ADMIN', list), 'CO');
  assert.strictEqual(C.hostSchool('CO-ADMIN', list), '');
  assert.strictEqual(C.hostSchool('DESKTOP-FX4K2LM'), '');
  assert.strictEqual(C.hostSchool('', list), '');
});

test('staff OU words are a District setting: Audit\'s person-and-device check reads them, and class-year OUs come from the schools\' patterns', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  const st = app.call('districtState').value;
  const f = st.fields.find((x) => x.key === 'staffOuWords');
  assert.ok(f, 'a District field');
  assert.strictEqual(f.value, 'Faculty, Staff, Admin');
  assert.strictEqual(f.sample, 'Faculty, Staff, Admin');
  assert.match(app.call('saveDistrict', { staffOuWords: '   ' }).error, /staff OU/i);
  assert.match(app.call('saveDistrict', { staffOuWords: 'Fa/culty' }).error, /staff OU/i);
  // A student holding a Chromebook in a staff OU: changing the words changes the finding.
  const S = app.ctx.Store;
  const people = Object.fromEntries(S.read('People').map((p) => [p.email, p]));
  const d = S.read('Devices').find((x) => x.role === 'assigned' && people[x.person] && people[x.person].role === 'student' && !people[x.person].transition && app.ctx.Services.gadmin().getDevice(x.serial));
  const g = app.ctx.Services.gadmin();
  app.ctx.FakeControl.addOrgUnit({ name: 'Teachers', parentOrgUnitPath: '/NPS' });
  g.moveDevices([d.serial], '/NPS/Teachers');
  runCopies(app, ['gadminDevices']);
  const has = () => !!find(app.call('auditList', '').value, 'dontFit:' + d.serial);
  assert.strictEqual(has(), false, 'Teachers is no staff OU yet');
  assert.ok(app.call('saveDistrict', { staffOuWords: 'Faculty, Teachers' }).value);
  assert.strictEqual(has(), true, 'the district\'s own word');
  // And a staff member's device in a class-year OU is found by the schools' pattern, not a regex.
  const s = S.read('Devices').find((x) => x.role === 'assigned' && people[x.person] && people[x.person].role === 'staff' && g.getDevice(x.serial));
  if (s) {
    g.moveDevices([s.serial], '/NPS/Students/2033');
    runCopies(app, ['gadminDevices']);
    assert.ok(find(app.call('auditList', '').value, 'dontFit:' + s.serial));
    const list = app.call('schoolsState').value.schools;
    list.find((x) => x.code === 'NPS').studentOu = '/NPS/Pupils/<class year>';
    app.call('saveSchools', list);
    assert.strictEqual(find(app.call('auditList', '').value, 'dontFit:' + s.serial), undefined, 'the school\'s pattern changed: that is no class-year OU any more');
  }
});

// --- Rollover step 3 ---------------------------------------------------------------------------------------

test('Rollover step 3 also counts devices still assigned to former users of the graduated class: "N devices assigned to people who left"', () => {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z');
  const S = app.ctx.Store;
  const step = () => app.call('summerState', 'NHS').value.steps.find((s) => s.id === 'graduatedClass');
  const before = step();
  // One class-of-2027 student leaves the user list (the nightly copy moves them to Former_People).
  const senior = S.read('People').find((p) => p.role === 'student' && p.orgUnit === '/NHS/Students/2027' && S.read('Devices').some((d) => d.person === p.email));
  const dv = S.read('Devices').find((d) => d.person === senior.email);
  S.deleteWhere('People', (p) => p.email === senior.email);
  S.commit({ appends: [{ tab: 'Former_People', record: { email: senior.email, firstName: senior.firstName, lastName: senior.lastName, role: 'student', school: senior.school, grade: senior.grade, removed: '2027-07-01' } }] });
  const after = step();
  assert.strictEqual(after.rows.length, before.rows.length, 'the device is still counted (it was assigned to a person in People, now to one who left)');
  const row = after.rows.find((r) => r.serial === dv.serial);
  assert.ok(row && row.left === true && row.classYear === 2027, JSON.stringify(row));
  assert.strictEqual(after.counts.left, 1);
  assert.match(after.expects.join(' '), /1 device assigned to people who left/);
  // A former user of a class that has not graduated is not counted.
  const junior = S.read('People').find((p) => p.role === 'student' && p.orgUnit === '/NHS/Students/2028' && S.read('Devices').some((d) => d.person === p.email));
  S.deleteWhere('People', (p) => p.email === junior.email);
  S.commit({ appends: [{ tab: 'Former_People', record: { email: junior.email, firstName: junior.firstName, lastName: junior.lastName, role: 'student', school: junior.school, grade: junior.grade, removed: '2027-07-01' } }] });
  assert.strictEqual(step().rows.length, after.rows.length, 'class of 2028 has not graduated');
});

// --- the ADR-0005 rules this change could break ------------------------------------------------------------

test('rules 5, 6, 8, 9, 17 still hold on the paths the OU rule touches', () => {
  const app = runCopies(makeApp({ as: TECH }));
  const g = app.ctx.Services.gadmin();
  const S = app.ctx.Store;
  const spare = S.read('Devices').find((d) => d.role === 'spare' && d.school === 'NPS' && g.getDevice(d.serial));
  // Assign: the device goes to the OU the student sits in (rule 63), and Undo moves it back (rule 17).
  const ou0 = g.getDevice(spare.serial).orgUnitPath;
  const r = app.call('assignDevice', spare.serial, 'aalbon34@nssk12.org', {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  const stu = S.read('People').find((p) => p.email === 'aalbon34@nssk12.org');
  assert.strictEqual(g.getDevice(spare.serial).orgUnitPath, stu.orgUnit);
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.ok(u.ok, JSON.stringify(u));
  assert.strictEqual(S.read('Devices').find((d) => d.serial === spare.serial).person, '');
  assert.strictEqual(g.getDevice(spare.serial).orgUnitPath, ou0);
  // Rule 5: nobody who is not in People is assigned anything.
  assert.match(String(app.call('assignDevice', spare.serial, 'nobody99@nssk12.org', {}).error), /user list|not in/i);
  // Rule 8: a deleted device is not assigned and gets no OU.
  const gone = app.call('deleteDevice', spare.serial, 'broken: test').value;
  assert.ok(gone.ok, JSON.stringify(gone));
  assert.match(String(app.call('assignDevice', spare.serial, 'aalbon34@nssk12.org', {}).error), /deleted/i);
  // Rule 9: Undelete brings it back bare, a spare at its school (no user, room or number).
  const back = app.call('undeleteDevice', spare.serial, {}).value;
  assert.ok(back.ok, JSON.stringify(back));
  const rec = S.read('Devices').find((d) => d.serial === spare.serial);
  assert.deepStrictEqual([rec.role, rec.person, rec.room, rec.number], ['spare', '', '', '']);
  // Rule 6: a device without a school is refused.
  assert.ok(String(app.call('addDevice', { serial: 'FXT70ADD1', role: 'spare' }).error || '').length > 0);
});
