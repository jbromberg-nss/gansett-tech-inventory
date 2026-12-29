// A Schools tab saved before the Transition OU setting existed has it blank. That must never mark a Transition Academy
// student as graduated: with no school naming a Transition OU, an OU called Transition still marks the student, the summer
// step leaves their Chromebook alone, and Management says the setting is missing (review H1).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const classOf = (app, email) => app.ctx.Core.classYearFromEmail(email);

// The F1 copy, then a Schools tab as it was before the setting: every Transition OU blank.
function oldTab() {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  const list = app.call('schoolsState').value.schools;
  list.forEach((s) => { s.transitionOu = ''; });
  const r = app.call('saveSchools', plain(list));
  assert.ok(!r.error, r.error);
  app.ctx.Schools.forget();
  assert.ok(app.ctx.Schools.get().list.every((s) => !s.transitionOu));
  return app;
}
const transitionKids = (app) => app.rows('People').filter((p) => /\/Transition$/.test(p.orgUnit));

test('with no Transition OU saved, the nightly people copy still marks a student sitting in an OU named Transition', () => {
  const app = oldTab();
  const kids = transitionKids(app);
  assert.ok(kids.length >= 3);
  runCopies(app, ['people']);
  transitionKids(app).forEach((p) => assert.strictEqual(p.transition, 'yes', p.email + ' stays a Transition Academy student'));
  assert.strictEqual(transitionKids(app).length, kids.length);
});

test('with no Transition OU saved, the summer step does not turn a Transition student\'s Chromebook into a spare', () => {
  const app = oldTab();
  runCopies(app, ['people']);
  app.ctx.now_ = () => new Date('2027-09-02T12:00:00Z'); // the class of 2025 and 2026 have graduated
  const rows = app.call('summerState', 'NHS').value.steps.find((s) => s.id === 'leavingSpares').rows;
  const mine = new Set(transitionKids(app).map((p) => p.email));
  assert.ok(mine.size >= 3 && transitionKids(app).every((p) => classOf(app, p.email) <= 2027));
  assert.deepStrictEqual(plain(rows.filter((r) => mine.has(r.person))), [], 'no Transition student on the list');
  assert.ok(rows.length > 10, 'the real graduates are still listed');
});

test('a school that has a Transition OU decides: an OU named Transition at a school that did not set one is not it', () => {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  assert.ok(app.ctx.Schools.get().list.some((s) => s.transitionOu));
  const C = app.ctx.Core;
  assert.strictEqual(C.transitionKid('/NPS/Students/Transition'), true);
  assert.strictEqual(C.transitionKid('/NES/Students/Transition'), false, 'the setting is the school\'s: no school names this OU');
  assert.strictEqual(C.transitionKid('/NPS/Students/2033'), false);
});

test('Management warns when no school has a Transition OU, and stops warning once one does', () => {
  const app = oldTab();
  const warn = (a) => a.call('schoolsState').value.problems.filter((p) => /Transition OU/.test(p));
  assert.strictEqual(warn(app).length, 1, JSON.stringify(warn(app)));
  assert.match(warn(app)[0], /recognised only by an OU named Transition/);
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NPS').transitionOu = '/NPS/Students/Transition';
  assert.ok(!app.call('saveSchools', plain(list)).error);
  assert.deepStrictEqual(plain(warn(app)), []);
});
