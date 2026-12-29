// Review 4, M3: the OUs typed on Management → Schools are held against Google Admin's OU list. A typo cannot be seen at the one moment it is
// typed (no OU copy exists yet), and used to be seen never after that (only a changed value was compared, and only against a copy). Now:
// Schools offers "Check the OUs now" (the list read live, before any copy), every OU copy runs the same check, and Status and Audit say
// which OU: one that does not exist, one that differs only in capitals or spaces (and the one probably meant), one under another school.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const F1 = require('../../fixtures/district.sample.json').schools;
const withRole = (code, role, ou) => F1.map((s) => (s.code === code ? Object.assign({}, s, { roleOus: Object.assign({}, s.roleOus, { [role]: ou }) }) : s));

test('before any copy has run, Check now reads the OU list live and names each wrong OU in words', () => {
  const app = makeApp({ as: ADMIN });
  app.schools(withRole('NPS', 'spare', '/NPS/Students/Spares-TYPO'));
  assert.deepStrictEqual(app.call('status').value.schools.ouCheck, { checked: false, ous: 0, problems: [] }, 'nothing copied yet: not checked');
  const r = app.call('checkSchoolOus').value;
  assert.strictEqual(r.problems.length, 1, JSON.stringify(r.problems));
  assert.strictEqual(r.problems[0].kind, 'missing');
  assert.match(r.problems[0].text, /^NPS spare OU \u201c\/NPS\/Students\/Spares-TYPO\u201d is not an OU in Google Admin\.$/);
  assert.ok(r.named > 5 && r.ous > 5);
  assert.strictEqual(app.rows('OU_Copy').length, 0, 'the live check writes nothing');
});

test('Check now takes the settings as typed on the page, saved or not', () => {
  const app = makeApp({ as: ADMIN });
  app.schools();
  assert.deepStrictEqual(app.call('checkSchoolOus').value.problems, [], 'the saved F1 schools are all in Google Admin');
  const draft = withRole('NHS', 'kiosk', '/NHS/Students/Kiosks ');
  assert.deepStrictEqual(app.call('checkSchoolOus', draft).value.problems, [], 'trailing spaces are trimmed by the save, so nothing is wrong');
  const bad = app.call('checkSchoolOus', withRole('NHS', 'kiosk', '/nhs/students/kiosks')).value.problems;
  assert.strictEqual(bad.length, 1);
  assert.deepStrictEqual([bad[0].kind, bad[0].suggest], ['case', '/NHS/Students/Kiosks']);
  assert.match(bad[0].text, /differs only in capitals or spaces from \u201c\/NHS\/Students\/Kiosks\u201d: probably that one\.$/);
  const sp = app.call('checkSchoolOus', withRole('NHS', 'library loaner', '/NHS/Students/ Library')).value.problems;
  assert.deepStrictEqual([sp.length, sp[0].kind, sp[0].suggest], [1, 'case', '/NHS/Students/Library'], 'a space is the same kind of difference');
  assert.ok(app.call('checkSchoolOus', withRole('NHS', 'kiosk', 'not a path')).error, 'a value that is no OU path at all is refused as the save would');
});

test('an OU that exists but sits under another school is named, with that school', () => {
  const app = makeApp({ as: ADMIN });
  app.schools(withRole('NPS', 'spare', '/NHS/Students/Spares'));
  const p = app.call('checkSchoolOus').value.problems;
  assert.strictEqual(p.length, 1, JSON.stringify(p));
  assert.deepStrictEqual([p[0].kind, p[0].other, p[0].code], ['other', 'NHS', 'NPS']);
  assert.match(p[0].text, /^NPS spare OU \u201c\/NHS\/Students\/Spares\u201d sits under NHS, another school\./);
  const both = app.call('checkSchoolOus', withRole('NPS', 'spare', '/NHS/Students/Nope')).value.problems[0];
  assert.deepStrictEqual([both.kind, both.other], ['missing', 'NHS']);
  assert.match(both.text, /is not an OU in Google Admin\. It also sits under NHS, another school\.$/);
});

test('every OU copy runs the check; Status and Audit show it, and a fixed OU leaves both', () => {
  const app = makeApp({ as: ADMIN });
  app.schools(withRole('NPS', 'spare', '/NPS/Students/spares').map((s) => (s.code === 'NHS' ? Object.assign({}, s, { staffOu: '/NHS/Facultee' }) : s)));
  runCopies(app, ['gadminDevices']);
  assert.strictEqual(JSON.parse(app.gas.state.props['COPY:gadminDevices']).ouProblems, 2, 'the copy recorded what its check found');
  const st = app.call('status').value.schools.ouCheck;
  assert.strictEqual(st.checked, true);
  assert.deepStrictEqual(st.problems.map((x) => [x.code, x.kind]).sort(), [['NHS', 'missing'], ['NPS', 'case']]);
  app.as(TECH);
  const found = app.call('auditList', '').value.findings.filter((f) => f.check === 'schoolOu');
  assert.strictEqual(found.length, 2);
  assert.deepStrictEqual(found.map((f) => f.school).sort(), ['NHS', 'NPS']);
  assert.ok(found.every((f) => f.level === 'check' && /^schoolOu:[A-Z]+:[a-z-]+$/.test(f.id)), JSON.stringify(found.map((f) => [f.id, f.level])));
  assert.match(found.find((f) => f.school === 'NPS').text, /probably that one\.$/);
  assert.match(found[0].facts || '', /An admin fixes it in Management/, 'it names who fixes it: a technician cannot open Management');
  // The values are corrected, the next copy runs the check again.
  app.as(ADMIN);
  app.schools();
  runCopies(app, ['gadminDevices']);
  assert.strictEqual(JSON.parse(app.gas.state.props['COPY:gadminDevices']).ouProblems, 0);
  assert.deepStrictEqual(app.call('status').value.schools.ouCheck.problems, []);
  assert.strictEqual(app.call('auditList', '').value.findings.filter((f) => f.check === 'schoolOu').length, 0);
});

test('a value saved before the copy is still found after it (only a changed value was compared before)', () => {
  const app = makeApp({ as: ADMIN });
  app.schools(withRole('NPS', 'spare', '/NPS/Spares-TYPO'));
  runCopies(app, ['gadminDevices']);
  const pv = app.call('previewSchools', withRole('NPS', 'spare', '/NPS/Spares-TYPO').map((s) => (s.code === 'NES' ? Object.assign({}, s, { name: 'Elementary' }) : s))).value;
  assert.strictEqual(pv.ouProblems.length, 1, 'the preview of an unrelated change still says it');
  assert.strictEqual(app.call('status').value.schools.ouCheck.problems.length, 1);
});

test('the sample schools (an empty Schools tab) are not held against Google Admin', () => {
  const app = runCopies(makeApp({ as: ADMIN }), ['gadminDevices']);
  assert.deepStrictEqual(app.call('status').value.schools.ouCheck, { checked: false, ous: app.call('status').value.schools.ouCheck.ous, problems: [] });
});

test('Check now is for admins', () => {
  const app = makeApp({ as: TECH });
  assert.ok(app.call('checkSchoolOus').error);
});
