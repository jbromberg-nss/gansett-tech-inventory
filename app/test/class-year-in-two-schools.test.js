// ADR-0005 rule 85 (jbromberg, 2026-12-22): a class year that sits inside one school belongs to that school; one that sits in two belongs, as a
// rule, to the higher school. Outside the summer switching (the quiet window) a class year in two schools at once is a top-level Audit finding:
// "Class year in two schools", a Fix, the first check in the list, with both OUs and their device counts as evidence.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const find = (list, id) => list.findings.find((f) => f.id === id);

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(TECH);
  app.audit = (school) => app.call('auditList', school || '').value;
  // the nightly copy has seen a second OU for a class year that already has one (NPS holds 2033; NHS gets one too)
  app.addOu = (path) => app.ctx.Store.commit({ appends: [{ tab: 'OU_Copy', record: { path, copied: 'x' } }] });
  app.today = (iso) => { const day = new Date(iso + 'T12:00:00Z'); app.ctx.now_ = () => day; };
  return app;
}

test('it is the first check in the list, a Fix, and on by default', () => {
  const app = makeApp({ as: ADMIN });
  const c = app.ctx.Audit.CHECKS[0];
  assert.deepStrictEqual([c.id, c.level, c.label], ['classYearTwoSchools', 'fix', 'Class year in two schools']);
  const flag = app.ctx.Audit.flags()[0];
  assert.deepStrictEqual([flag.id, flag.on, flag.level], ['classYearTwoSchools', true, 'fix']);
  assert.strictEqual(app.ctx.Audit.flags().length, 62, 'five checks more than before (a write parked after three refusals; a person added by hand joined to an account; a renamed address; one more join check; a school OU Google Admin does not hold)');
});

test('no finding while every class year sits in one school (the F1 data)', () => {
  const app = fresh();
  assert.ok(!app.audit().findings.some((f) => f.check === 'classYearTwoSchools'));
});

test('a class year under two schools: one finding, both OUs and their device counts as evidence, naming the higher school', () => {
  const app = fresh();
  app.addOu('/NHS/Students/2033'); // 2033 is NPS's class; NHS now has an OU for it too
  const f = find(app.audit(), 'classYearTwoSchools:2033');
  assert.ok(f, 'the finding');
  assert.strictEqual(f.level, 'fix');
  assert.match(f.text, /^The class of 2033 has an OU at NPS and NHS in Google Admin\. It probably belongs to NHS, the higher school\.$/);
  assert.strictEqual(f.evidence.length, 2, 'one line per OU');
  assert.match(f.evidence[0], /^NPS\/Students\/2033: \d+ devices? in Google Admin, \d+ students?\.$/);
  assert.match(f.evidence[1], /^NHS\/Students\/2033: 0 devices in Google Admin, 0 students\.$/);
  assert.ok(Number(/: (\d+) device/.exec(f.evidence[0])[1]) > 0, 'NPS holds this class\u2019s devices');
  assert.strictEqual(f.fixes.length, 1);
  assert.match(f.fixes[0].label, /Fix it in Google Admin/);
  assert.match(f.fixes[0].manual, /creates and moves no OU/);
  // first among the Fix findings
  const fixes = app.audit().findings.filter((x) => x.level === 'fix');
  assert.strictEqual(fixes[0].check, 'classYearTwoSchools');
});

test('the higher school is the later one in Management → Schools, whichever OU came first; three schools name the highest', () => {
  const app = fresh();
  app.addOu('/NES/Students/2033');
  app.addOu('/NHS/Students/2033');
  const f = find(app.audit(), 'classYearTwoSchools:2033');
  assert.match(f.text, /at NES, NPS and NHS in Google Admin\. It probably belongs to NHS, the higher school\./);
  assert.strictEqual(f.evidence.length, 3);
});

test('the quiet window (the summer switching) silences it, and it comes back after; a school filter shows it under every school', () => {
  const app = fresh();
  app.addOu('/NHS/Students/2033');
  app.today('2027-07-10'); // inside the default quiet window, 06-20 to 09-01
  assert.ok(!app.audit().findings.some((f) => f.check === 'classYearTwoSchools'), 'quiet in summer');
  app.today('2027-09-02');
  assert.ok(find(app.audit(), 'classYearTwoSchools:2033'), 'back after the window');
  ['NES', 'NPS', 'NHS'].forEach((s) => {
    const f = find(app.audit(s), 'classYearTwoSchools:2033');
    assert.ok(f, 'shown under ' + s);
    assert.strictEqual(f.noSchool, true, 'and says it has no one school yet');
  });
});

test('turned off in Management → Audit flags it is not there; it hides like any finding', () => {
  const app = fresh();
  app.addOu('/NHS/Students/2033');
  const id = 'classYearTwoSchools:2033';
  assert.ok(app.call('hideFinding', id, '', 30).value.ok);
  assert.ok(find(app.audit(), id).hidden, 'hidden');
  app.call('unhideFinding', id);
  app.as(ADMIN);
  const list = app.call('auditList', '').value.flags.map((f) => (f.id === 'classYearTwoSchools' ? Object.assign({}, f, { on: false }) : f));
  assert.ok(app.call('saveAuditFlags', list).value, 'saved');
  assert.ok(!app.audit().findings.some((f) => f.check === 'classYearTwoSchools'));
});

test('a suspended student in the OU does not count as one of its students', () => {
  const app = fresh();
  app.addOu('/NHS/Students/2033');
  const S = app.ctx.Store;
  const people = S.read('People').filter((p) => p.orgUnit === '/NPS/Students/2033');
  const before = Number(/, (\d+) students?\.$/.exec(find(app.audit(), 'classYearTwoSchools:2033').evidence[0])[1]);
  const one = people[0];
  S.commit({ updates: [{ tab: 'People', row: one._row, record: Object.assign({}, one, { suspended: 'yes' }) }] });
  const after = Number(/, (\d+) students?\.$/.exec(find(app.audit(), 'classYearTwoSchools:2033').evidence[0])[1]);
  assert.strictEqual(after, before - 1);
});
