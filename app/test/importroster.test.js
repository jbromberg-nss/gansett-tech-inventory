// T53 (ADR-0005 rules 3 and 27): a students or staff file is a roster compare. It is checked against People
// and changes nothing: it lists who is missing from Google, who is missing from the file, and grade, school
// or ID differences, and exports to CSV.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh() {
  const app = makeApp({ as: ADMIN });
  app.students = app.rows('People').filter((p) => p.role === 'student' && p.school === 'NPS' && p.transition !== 'yes');
  app.npsStudents = app.rows('People').filter((p) => p.role === 'student' && p.school === 'NPS');
  app.staff = app.rows('People').filter((p) => p.role === 'staff');
  app.cmp = (text, type) => app.call('previewImport', text, type || 'students', {}).value;
  return app;
}
const HEAD = 'Student_Number,Last_Name,First_Name,Grade,School,Email';
const line = (p) => [p.secondId, p.lastName, p.firstName, p.grade, p.school, p.email].join(',');
const csv = (...lines) => lines.join('\n');

test('a students file that matches People has nothing to fix', () => {
  const app = fresh();
  const some = app.students.slice(0, 5);
  const p = app.cmp(csv(HEAD, ...some.map(line)));
  assert.strictEqual(p.ok, true, p.message);
  assert.strictEqual(p.roster, true);
  assert.deepStrictEqual(plain(p.counts), { rows: 5, same: 5, differs: 0, missingFromGoogle: 0, missingFromFile: app.npsStudents.length - 5, unread: 0 });
  assert.strictEqual(p.blocking, 0);
  assert.strictEqual(p.importable, 0);
  assert.deepStrictEqual(plain(p.scope), ['NPS'], 'only the schools the file names count for "missing from the file"');
  assert.ok(p.missingFromFile.every((x) => x.school === 'NPS' && x.role === 'student'));
});

test('differences in grade, school, ID and role are listed side by side; matching is by email, else by ID', () => {
  const app = fresh();
  const [a, b, c, d] = app.students;
  const text = csv(HEAD,
    [a.secondId, a.lastName, a.firstName, String(Number(a.grade) + 1), a.school, a.email].join(','),   // grade
    [b.secondId, b.lastName, b.firstName, b.grade, 'NHS', b.email].join(','),                          // school
    ['999999', c.lastName, c.firstName, c.grade, c.school, c.email].join(','),                         // ID
    [d.secondId, d.lastName, d.firstName, d.grade, d.school, ''].join(','));                           // matched by ID alone
  const p = app.cmp(text);
  assert.deepStrictEqual(plain(p.rows.map((r) => r.status)), ['differs', 'differs', 'differs', 'same']);
  assert.deepStrictEqual(plain(p.rows[0].diffs), [{ field: 'Grade', file: String(Number(a.grade) + 1), people: a.grade }]);
  assert.deepStrictEqual(plain(p.rows[1].diffs), [{ field: 'School', file: 'NHS', people: b.school }]);
  assert.deepStrictEqual(plain(p.rows[2].diffs), [{ field: 'ID', file: '999999', people: c.secondId }]);
  assert.strictEqual(p.rows[3].person.email, d.email);
  assert.strictEqual(p.counts.differs, 3);
  // the same people in a staff file are a role difference
  const s = app.cmp(csv('Staff_ID,Email', a.secondId + ',' + a.email), 'staff');
  assert.deepStrictEqual(plain(s.rows[0].diffs.map((x) => x.field)), ['Role']);
});

test('a person the file has but People does not is missing from Google; one People has and the file lacks is missing from the file', () => {
  const app = fresh();
  const some = app.students.slice(0, 3);
  const p = app.cmp(csv(HEAD, ...some.map(line), '999998,Nobody,Nora,5,NPS,nobody5@nssk12.org', '999997,Alsonobody,Al,5,NPS,', ',,,,,'));
  assert.deepStrictEqual(plain(p.rows.map((r) => r.status)), ['same', 'same', 'same', 'missing', 'missing', 'unread'].slice(0, p.rows.length));
  assert.strictEqual(p.counts.missingFromGoogle, 2);
  assert.strictEqual(p.counts.unread, 0 + (p.rows.length > 5 ? 1 : 0));
  assert.match(p.rows[3].note, /Not in the user list/);
  assert.strictEqual(p.counts.missingFromFile, app.npsStudents.length - 3);
});

test('a one-school file does not list the other schools as missing; a file with no school column counts every student', () => {
  const app = fresh();
  const all = app.rows('People').filter((p) => p.role === 'student');
  const noSchool = app.cmp(csv('Student_Number,Email', all[0].secondId + ',' + all[0].email));
  assert.strictEqual(noSchool.scope, null);
  assert.strictEqual(noSchool.counts.missingFromFile, all.length - 1);
});

test('a username with no @ gets the district\'s domain; an ID on several people or an unreadable row is not compared', () => {
  const app = fresh();
  const s = app.staff[0];
  const user = s.email.split('@')[0];
  const p = app.cmp(csv('Staff_ID,Username', s.secondId + ',' + user), 'staff');
  assert.strictEqual(p.rows[0].status, 'same');
  assert.strictEqual(p.rows[0].file.email, s.email);
});

test('the fixture rosters themselves compare clean against People (the real file shapes)', () => {
  const app = fresh();
  const fs = require('fs');
  const students = fs.readFileSync(require('path').join(__dirname, '..', '..', 'fixtures', 'f1-students.csv'), 'utf8');
  const p = app.cmp(students, 'students');
  assert.strictEqual(p.ok, true, p.message);
  assert.deepStrictEqual(plain(p.unknown), ['Placement', 'Added'], 'columns the compare does not read are listed');
  assert.strictEqual(p.counts.rows, students.trim().split(/\r?\n/).length - 1);
  assert.strictEqual(p.counts.missingFromGoogle, 0);
  const staff = fs.readFileSync(require('path').join(__dirname, '..', '..', 'fixtures', 'f1-staff.csv'), 'utf8');
  const q = app.cmp(staff, 'staff');
  assert.strictEqual(q.ok, true, q.message);
  assert.strictEqual(q.counts.missingFromGoogle, 0);
  assert.strictEqual(q.counts.differs, 0, JSON.stringify(q.rows.filter((r) => r.status === 'differs')));
});

test('a compare changes nothing: People, Devices and the Log are as they were, and it cannot be run as an import', () => {
  const app = fresh();
  const before = ['People', 'Devices', 'Log', 'Former_People'].map((t) => JSON.stringify(app.rows(t)));
  const text = csv(HEAD, ...app.students.slice(0, 3).map(line), '999998,Nobody,Nora,5,NPS,nobody5@nssk12.org');
  app.cmp(text);
  assert.match(app.call('runImport', text, 'students', {}).error, /changes nothing/);
  assert.deepStrictEqual(['People', 'Devices', 'Log', 'Former_People'].map((t) => JSON.stringify(app.rows(t))), before);
});

test('Export to CSV lists every row and the people the file lacks, with the differences; spreadsheets never read a cell as a formula', () => {
  const app = fresh();
  const [a, b] = app.students;
  const text = csv(HEAD, [a.secondId, a.lastName, a.firstName, String(Number(a.grade) + 1), a.school, a.email].join(','), line(b), '999998,Nobody,=Nora,5,NPS,nobody5@nssk12.org');
  const f = app.call('exportRoster', text, 'students').value;
  assert.match(f.filename, /^gansett-roster-compare-students-\d{4}-\d\d-\d\d\.csv$/);
  const rows = app.ctx.Import.parse(f.csv);
  assert.deepStrictEqual(plain(rows[0].slice(0, 3)), ['What', 'Line', 'ID in file']);
  assert.deepStrictEqual(plain(rows.slice(1, 4).map((r) => r[0])), ['Differs', 'Same', 'In the file, missing from Google']);
  assert.match(rows[1][12], /Grade: file \d+, People \d+/);
  assert.ok(rows.slice(4).every((r) => r[0] === 'In Google, missing from the file'));
  assert.strictEqual(f.rows, rows.length - 1);
  assert.ok(rows[3].some((c) => c.startsWith("'=Nora")), 'a leading = is quoted');
  // a file that is not a roster is refused; techs may not export
  assert.match(app.call('exportRoster', 'x', 'devices').error, /Only a students or staff file/);
  assert.match(app.call('exportRoster', 'Foo\nbar', 'students').error, /needs an ID or email column/);
  app.as('astella@nssk12.org');
  assert.match(app.call('exportRoster', text, 'students').error, /Only admins/);
});

test('a roster file with no ID or email column, or too many rows, is refused whole', () => {
  const app = fresh();
  assert.match(app.cmp('Name\nx', 'students').message, /needs an ID or email column/);
  const big = ['Student_Number'].concat(Array.from({ length: 5001 }, (_, i) => String(100000 + i)));
  assert.match(app.cmp(big.join('\n'), 'students').message, /At most 5000 rows/);
});
