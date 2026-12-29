// Review round 3, year part M2 (ADR-0005 rule 63). The email's last two digits used to decide a student's class year AND whether the
// account is a student at all, so a staff address such as jsmith07@ (a second John Smith, a room account) was a graduating student, and
// the first summer's "Devices of the leaving classes become spares" listed that teacher's laptop. The OU the account sits in decides;
// the ending of the address only fills in where the OU says nothing.
'use strict';

const assert = require('assert');
const { world } = require('./year-world');

test('Core.roleOf: a Faculty or staff-named OU is staff, a class-year, Transition or Students OU is a student, whatever the address ends in', () => {
  const app = world();
  const C = app.ctx.Core, words = 'Faculty, Staff, Admin';
  assert.strictEqual(C.roleOf('jsmith07@nssk12.org', '/NES/Faculty', words), 'staff');
  assert.strictEqual(C.roleOf('bandroom12@nssk12.org', '/NHS/Staff/Music', words), 'staff');
  assert.strictEqual(C.roleOf('jsmith07@nssk12.org', '/NPS/Students/2033', words), 'student');
  assert.strictEqual(C.roleOf('student@nssk12.org', '/NPS/Students/2033', words), 'student', 'a student whose address ends in no year');
  assert.strictEqual(C.roleOf('student@nssk12.org', '/NPS/Students/Transition', words), 'student');
  assert.strictEqual(C.roleOf('a.student@nssk12.org', '/NHS/Students/2031/Sections', words), 'student', 'anywhere under a Students OU');
  assert.strictEqual(C.roleOf('jsmith07@nssk12.org', '', words), 'student', 'no OU read yet: the email guesses');
  assert.strictEqual(C.roleOf('jsmith@nssk12.org', '/Suspended', words), 'staff', 'an OU that says neither: the email guesses');
  assert.strictEqual(C.roleOf('kid33@nssk12.org', '/Suspended', words), 'student');
  assert.strictEqual(C.staffOuPath('/NPS/Students/2033', words), false, 'a class-year OU is never a staff OU');
});

test('the People copy and the summer wizard take a Faculty account with two trailing digits as staff', () => {
  const app = world({ start: '2027-09-01T15:00:00Z' });
  const users = app.coll('gadminUsers');
  const base = users.all().find((u) => u.orgUnitPath === '/Central Office');
  const email = 'jsmith07@nssk12.org';
  users.put(email, Object.assign({}, base, { primaryEmail: email, orgUnitPath: '/NES/Faculty', name: { givenName: 'Test', familyName: 'Smith', fullName: 'Test Smith' }, externalIds: [{ value: '9777', type: 'organization' }] }));
  app.nightly('2027-08-31');
  const p = app.person(email);
  assert.strictEqual(p.role, 'staff');
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NES' && app.gdev(d.serial));
  app.at('2027-09-01', 10);
  const r = app.fresh('assignDevice', spare.serial, email, { personalOk: true });
  assert.ok(!r.error, r.error);
  const rows = app.fresh('summerState', 'NES').value.steps.find((s) => s.id === 'leavingSpares').rows.filter((x) => x.person === email);
  assert.deepStrictEqual(rows.map((x) => x.why), [], 'the staff member’s laptop is not on the "class has graduated" list');
});

test('an account that sits in a class-year OU is a student even when its address ends in no year, and a technician must not be one', () => {
  const app = world();
  const users = app.coll('gadminUsers');
  const base = users.all().find((u) => u.orgUnitPath === '/NPS/Students/2033');
  users.put('plainname@nssk12.org', Object.assign({}, base, { primaryEmail: 'plainname@nssk12.org', name: { givenName: 'Plain', familyName: 'Name', fullName: 'Plain Name' } }));
  users.put('teacher07@nssk12.org', Object.assign({}, base, { primaryEmail: 'teacher07@nssk12.org', orgUnitPath: '/NES/Faculty', name: { givenName: 'Tea', familyName: 'Cher', fullName: 'Tea Cher' } }));
  app.nightly('2026-12-10');
  assert.strictEqual(app.person('plainname@nssk12.org').role, 'student');
  assert.strictEqual(app.person('teacher07@nssk12.org').role, 'staff');
  const bad = app.call('saveTech', 'plainname@nssk12.org', 'tech', 'NPS');
  assert.ok(/student account cannot be a technician/i.test(bad.error || ''), 'a student account: ' + JSON.stringify(bad));
  const ok = app.call('saveTech', 'teacher07@nssk12.org', 'tech', 'NES');
  assert.ok(!ok.error, 'a staff address ending in digits may be a technician: ' + ok.error);
});
