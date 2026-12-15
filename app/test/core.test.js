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

test('OU the tool writes for an assigned device (T08; staff rule provisional until T14)', () => {
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'assigned' }, max), '/NPS/Students/2033');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'assigned' }, Object.assign({}, max, { email: 'hnoda26@nssk12.org', transition: true })), '/NPS/Students/Transition');
  assert.strictEqual(Core.ouFor({ school: 'CO', role: 'assigned' }, toto), '/Central Office');
  assert.strictEqual(Core.ouFor({ school: 'NHS', role: 'assigned' }, toto), '/NHS/Faculty');
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'spare' }, null), null);
  assert.strictEqual(Core.ouFor({ school: 'NPS', role: 'assigned' }, null), null);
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
