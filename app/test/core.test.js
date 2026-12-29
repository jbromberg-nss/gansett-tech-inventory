// Core: pure logic, loaded alone into an EMPTY context. Any use of an Apps
// Script service would be a ReferenceError here, which is the purity check.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Core.js'), 'utf8'), ctx, { filename: 'Core.js' });
const Core = ctx.Core;
const plain = (v) => JSON.parse(JSON.stringify(v));

const max = { email: 'mchilton33@nssk12.org', firstName: 'Max', lastName: 'Chilton', role: 'student', secondId: '999123', grade: '6', school: 'NPS' };
const toto = { email: 'twolff@nssk12.org', firstName: 'Toto', lastName: 'Wolff', role: 'staff', secondId: '9001', grade: '', school: 'CO' };

test('Core loads with no Apps Script globals at all', () => {
  assert.deepStrictEqual(Object.keys(ctx), ['Core']);
});

test('school year ends in the June after July 1', () => {
  assert.strictEqual(Core.schoolYearEnd('2026-12-09'), 2027);
  assert.strictEqual(Core.schoolYearEnd('2027-06-30'), 2027);
  assert.strictEqual(Core.schoolYearEnd('2027-07-01'), 2028);
});

test('class year from grade, and back', () => {
  // fixtures/README: class year = 2039 - grade in 2026-27
  assert.strictEqual(Core.classYearFromGrade('K', 2027), 2039);
  assert.strictEqual(Core.classYearFromGrade(6, 2027), 2033);
  assert.strictEqual(Core.classYearFromGrade('12', 2027), 2027);
  assert.strictEqual(Core.classYearFromGrade('Staff', 2027), null);
  assert.strictEqual(Core.gradeFromClassYear(2033, 2027), '6');
  assert.strictEqual(Core.gradeFromClassYear(2039, 2027), 'K');
  assert.strictEqual(Core.gradeFromClassYear(2026, 2027), null); // graduated or Transition Academy
});

test('class year and user role from email', () => {
  assert.strictEqual(Core.classYearFromEmail('mchilton33@nssk12.org'), 2033);
  assert.strictEqual(Core.classYearFromEmail('twolff@nssk12.org'), null);
  assert.strictEqual(Core.classYearFromEmail('someone33@example.com'), null);
  assert.strictEqual(Core.userRole('MChilton33@NSSK12.org'), 'student');
  assert.strictEqual(Core.userRole('twolff@nssk12.org'), 'staff');
});

test('OU the tool writes for an assigned device: a class-year OU by student OU pattern, a staff OU only where one is set (rule 51)', () => {
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'assigned' }, max), '/NPS/Students/2033');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'assigned' }, Object.assign({}, max, { email: 'hnoda26@nssk12.org', transition: true })), '/NPS/Students/Transition');
  // Staff: blank at every school but the elementary school by default, so the OU is left alone.
  assert.strictEqual(Core.ouFor({ school: 'CO', role: 'assigned' }, toto), null);
  assert.strictEqual(Core.ouFor({ school: 'NHS', role: 'assigned' }, toto), null);
  assert.strictEqual(Core.ouFor({ school: 'NES', role: 'assigned' }, toto), '/NES/Faculty');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'spare' }, null), null, 'no spare OU set: left alone');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'assigned' }, null), null);
});

test('T57: a device that is not assigned goes to its school\'s role OU; a blank box or a role with no setting leaves the OU alone', () => {
  const schools = Core.sampleSchools();
  const nps = schools.find((s) => s.code === 'NPS');
  Object.assign(nps.roleOus, { spare: '/Fake NPS/Spares', 'library loaner': '/Fake NPS/Library', kiosk: '/Fake NPS/Kiosks' });
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'spare' }, null, '', schools), '/Fake NPS/Spares');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'library loaner' }, max, '', schools), '/Fake NPS/Library', 'a borrower does not change it');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'repair loaner' }, null, '', schools), null, 'blank box');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'sub loaner' }, null, '', schools), null, 'no setting for sub loaners');
  assert.strictEqual(Core.ouFor({ school: 'NHS', role: 'spare' }, null, '', schools), null, 'another school\'s box');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'assigned' }, max, '', schools), '/NPS/Students/2033', 'assigned still goes by the person');
  assert.deepStrictEqual(plain(Core.ROLE_OU_ROLES), ['spare', 'library loaner', 'repair loaner', 'lab station', 'kiosk']);
});

test('T59: a school\'s OUs as one pure answer (staff OU, student OU pattern, role OUs); an unknown code is null', () => {
  const schools = Core.sampleSchools();
  schools[1].roleOus.kiosk = '/Fake NPS/Kiosks';
  assert.deepStrictEqual(plain(Core.schoolOus(schools, 'NPS')), { code: 'NPS', name: 'Middle school', staffOu: '', studentOu: '/NPS/Students/<class year>',
    roleOus: { spare: '', 'library loaner': '', 'repair loaner': '', 'lab station': '', kiosk: '/Fake NPS/Kiosks' },
    iiqLocation: 'Middle school', hostPrefix: 'NPS', transitionOu: '/NPS/Students/Transition', lowestDeviceGrade: '' });
  assert.strictEqual(Core.schoolOus(schools, 'NES').staffOu, '/NES/Faculty');
  assert.strictEqual(Core.schoolOus(schools, 'XYZ'), null);
  assert.strictEqual(Core.fillStudentOu('/NPS/Students/<class year>', 2034), '/NPS/Students/2034');
  assert.strictEqual(Core.fillStudentOu('/NPS/Students/<class year>', null), null);
  assert.strictEqual(Core.fillStudentOu('/OOD', 2034), '/OOD', 'a pattern with no year is one OU for the school');
  assert.strictEqual(Core.fillStudentOu('', 2034), null);
});

test('T59: schools are data: setSchools changes Core.SCHOOLS in place; a student OU pattern of its own places students and class years', () => {
  const was = plain(Core.getSchools());
  const ref = Core.SCHOOLS;
  try {
    const list = Core.sampleSchools();
    list.push({ code: 'NMS', name: 'Another school', studentOu: '/Schools/NMS/Pupils/<class year>' });
    Core.setSchools(list);
    assert.strictEqual(ref, Core.SCHOOLS, 'same array, changed in place');
    assert.deepStrictEqual(plain(Core.SCHOOLS), ['NES', 'NPS', 'NHS', 'CO', 'OOD', 'NMS']);
    const kid = Object.assign({}, max, { school: 'NMS' });
    assert.strictEqual(Core.ouFor({ school: 'NMS', role: 'assigned' }, kid), '/Schools/NMS/Pupils/2033');
    assert.deepStrictEqual(plain(Core.classYearSchools(['/Schools/NMS/Pupils/2034', '/NPS/Students/2034', '/NPS/Students/Transition'])), { 2034: ['NMS', 'NPS'] });
    assert.deepStrictEqual(plain(Core.classYearOu('/Schools/NMS/Pupils/2034')), { school: 'NMS', classYear: '2034' });
    assert.strictEqual(Core.classYearOu('/Schools/NMS/Pupils/20345'), null);
    Core.setSchools(list.filter((s) => s.code !== 'NMS'));
    assert.deepStrictEqual(plain(Core.SCHOOLS), ['NES', 'NPS', 'NHS', 'CO', 'OOD']);
    assert.strictEqual(Core.ouFor({ school: 'NMS', role: 'assigned' }, kid), null, 'a school that is gone places nothing');
  } finally { Core.setSchools(was); }
});

test('GAdmin annotated user in the T08 format, shrunk to 100', () => {
  assert.strictEqual(Core.annotatedUser(max), 'Max Chilton (6) 999123 mchilton33@nssk12.org');
  assert.strictEqual(Core.annotatedUser(toto), 'Toto Wolff (Staff) 9001 twolff@nssk12.org');
  assert.strictEqual(Core.annotatedUser(null), '');
  const long = Object.assign({}, max, { firstName: 'Maximilian', lastName: 'X'.repeat(90) });
  const au = Core.annotatedUser(long);
  assert.strictEqual(au.length, 100);
  assert.ok(au.startsWith('M. XXX'));
  assert.ok(au.endsWith(' (6) 999123 mchilton33@nssk12.org'));
});

test('GAdmin annotated location', () => {
  assert.strictEqual(Core.annotatedLocation({ school: 'NPS', role: 'assigned' }, max), 'NPS (6th)');
  assert.strictEqual(Core.annotatedLocation({ school: 'CO', role: 'assigned' }, toto), 'CO (Staff)');
  assert.strictEqual(Core.annotatedLocation({ school: 'NES', role: 'assigned' }, Object.assign({}, max, { grade: 'K', school: 'NES' })), 'NES (K)');
  assert.strictEqual(Core.annotatedLocation({ school: 'NHS', role: 'assigned' }, Object.assign({}, max, { grade: '12', school: 'NHS' })), 'NHS (12th)');
  assert.strictEqual(Core.annotatedLocation({ school: 'NPS', role: 'spare' }, null), 'NPS (Spare)');
  assert.strictEqual(Core.annotatedLocation({ school: 'NPS', role: 'library loaner' }, null), 'NPS (Library loaner)');
});

test('lookup finds by serial, loaner number, email or student number', () => {
  const devices = [
    { serial: 'FXAAA01', number: '', person: 'mchilton33@nssk12.org' },
    { serial: 'FXBBB02', number: 'L7', person: '' }
  ];
  const people = [max];
  assert.deepStrictEqual(plain(Core.findRecords(' fxaaa01 ', devices, people).devices.map((d) => d.serial)), ['FXAAA01']);
  assert.deepStrictEqual(plain(Core.findRecords('l7', devices, people).devices.map((d) => d.serial)), ['FXBBB02']);
  const byEmail = Core.findRecords('MChilton33@nssk12.org', devices, people);
  assert.strictEqual(byEmail.people.length, 1);
  assert.strictEqual(byEmail.devices[0].serial, 'FXAAA01');
  assert.strictEqual(Core.findRecords('999123', devices, people).devices.length, 1);
  assert.strictEqual(Core.findRecords('', devices, people).devices.length, 0);
});

test('person tokens look like S33-XXXXX or T-XXXXX', () => {
  const bytes = [1, -2, 3, 120, -128, 9];
  assert.match(Core.personToken('mchilton33@nssk12.org', bytes), /^S33-[A-Z2-9]{5}$/);
  assert.match(Core.personToken('twolff@nssk12.org', bytes), /^T-[A-Z2-9]{5}$/);
});

test('scrub removes emails and long numbers from outside text', () => {
  assert.strictEqual(Core.scrub('user mchilton33@nssk12.org id 999123 not found'), 'user [email] id [number] not found');
});

test('fixture serials are recognised', () => {
  assert.strictEqual(Core.isFixtureSerial(' fx12345 '), true);
  assert.strictEqual(Core.isFixtureSerial('5CD123'), false);
});

test('scrub finds an email written as %40, as it appears in a URL or a query string (review M8)', () => {
  assert.strictEqual(Core.scrub('GET /admin/directory/v1/users/mchilton33%40nssk12.org failed'), 'GET /admin/directory/v1/users/[email] failed');
  assert.strictEqual(Core.scrub('q=email%3Dmchilton33%40nssk12.org&x=1'), 'q=email=[email]&x=1');
  assert.strictEqual(Core.scrub('mchilton33%40NSSK12.ORG'), '[email]', 'any case');
  assert.strictEqual(Core.scrub('100% sure about mchilton33%40nssk12.org'), '100% sure about [email]', 'a stray % in the text does not stop the decoding of the rest');
  assert.strictEqual(Core.scrub('rate 50%% done'), 'rate 50%% done', 'nothing to decode, nothing changed');
  assert.strictEqual(Core.scrub('mchilton33@nssk12.org'), '[email]');
});

test('scrub turns quoted text into its shape, so Apps Script errors that quote a cell name nobody', () => {
  assert.strictEqual(Core.scrub('Exception: Cannot convert "Max Chilton" to Date'), 'Exception: Cannot convert <text 11 chars: 10 letters, 0 digits, 1 spaces> to Date');
  assert.strictEqual(Core.scrub("Invalid value 'Chilton' in row 4"), 'Invalid value <text 7 chars: 7 letters, 0 digits> in row 4');
  assert.strictEqual(Core.scrub('Cannot parse “$1,200.50 ”'), 'Cannot parse <text 10 chars: 0 letters, 6 digits, 1 spaces, marks $,., space at an end>');
  // Property names come from the code; apostrophes are not quotes.
  assert.strictEqual(Core.scrub("TypeError: Cannot read properties of undefined (reading 'firstName')"), "TypeError: Cannot read properties of undefined (reading 'firstName')");
  assert.strictEqual(Core.scrub("The tool's copy didn't run"), "The tool's copy didn't run");
  assert.strictEqual(Core.shape(new Date('x')), '<date, invalid>');
  assert.strictEqual(Core.shape(''), '<empty>');
  assert.strictEqual(Core.shape(12), '<number>');
});

test('T60: a class year belongs to the school whose Students OU holds it; no grade bands', () => {
  const got = JSON.parse(JSON.stringify(Core.classYearSchools([
    '/NES/Students/2039', '/NPS/Students/2034', '/NPS/Students/2035', '/NES/Students/2035', // 2035 at two schools
    '/NHS/Students/Loaners', '/NPS/Students/Transition', '/OOD/Students/2039', '/CO/Students/2040', '/NHS/Students',
  ])));
  assert.deepStrictEqual(got, { 2039: ['NES'], 2034: ['NPS'], 2035: ['NPS', 'NES'] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(Core.classYearSchools([]))), {});
  assert.strictEqual(Core.GRADES, undefined);
});
