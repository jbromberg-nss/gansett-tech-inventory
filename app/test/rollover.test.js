// Management → Rollover, the summer wizard (T62, ADR-0005 rules 45 to 47): six steps read from the OUs and the record
// (T71 added the two that write: t71-summer-write-steps.test.js). Reading it writes nothing in Google Admin or the record: an admin picks Done
// (the tool re-reads and confirms), "I'll handle this by hand" or "Skip this year", per school year, and
// those choices are all the wizard stores (the Summer_Steps tab). Since T82 (rule 86) each school has its own six steps and its
// own choices: the class of 2027 graduated at NHS, the class of 2040 starts at NES, and the class of 2035 moves from NES to NPS.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

const plain = (x) => JSON.parse(JSON.stringify(x));
const at = (app, iso) => { app.ctx.now_ = () => new Date(iso + 'T12:00:00Z'); return app; };
const SEPT = '2027-09-02';   // summer 2027 is over: the school year 2027-28 has begun (E = 2028)
const JULY = '2027-07-15';   // inside the quiet window

// Fixtures: the school year 2026-27. For the summer of 2027 the seniors (class of 2027) have graduated,
// the class of 2035 (grade 4 at NES) moves up to NPS, and the class of 2040 starts kindergarten at NES.
function summer(opts) {
  opts = opts || {};
  const app = runCopies(makeApp({ as: ADMIN }));
  at(app, opts.today || SEPT);
  return app;
}
const step = (state, id) => state.steps.find((s) => s.id === id);
const state = (app, school) => app.call('summerState', school || 'NHS').value;
const choose = (app, id, choice, school) => app.call('summerStep', id, choice, school || 'NHS');

// Hide an OU from a live read of Google Admin (the fakes have no delete).
function dropOu(app, path) {
  const g = app.ctx.Services.gadmin(), orig = g.listOrgUnits;
  g.listOrgUnits = (o) => { const r = orig.call(g, o); r.organizationUnits = r.organizationUnits.filter((x) => x.orgUnitPath !== path); return r; };
}
const setPeople = (app, pick, change) => {
  const S = app.ctx.Store;
  const rows = S.read('People').filter(pick);
  S.commit({ updates: rows.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, change) })) });
  return rows.length;
};
const snapshot = (app) => JSON.stringify(['Devices', 'People', 'OU_Copy', 'GAdmin_Copy', 'Deleted_Devices'].map((t) => app.rows(t)));

test('the summer is the latest quiet window that has opened; its end is summer\'s end (rules 41, 47)', () => {
  const R = makeApp().ctx.Rollover;
  const v = { quietFrom: '06-20', quietTo: '09-01' };
  const s = (d, vals) => plain(R.summerOf(d, vals || v));
  assert.deepStrictEqual(s('2026-12-18'), { year: 2026, from: '2026-06-20', to: '2026-09-01', ended: true, end: 2027, schoolYear: '2026-27', label: 'Summer 2026' });
  assert.deepStrictEqual([s('2027-06-19').year, s('2027-06-19').ended], [2026, true], 'the next summer has not opened yet');
  assert.deepStrictEqual([s('2027-06-20').year, s('2027-06-20').ended, s('2027-06-20').schoolYear], [2027, false, '2027-28']);
  assert.strictEqual(s('2027-08-31').ended, false);
  assert.strictEqual(s('2027-09-01').ended, true, 'the end date itself is the first day of the school year');
  assert.deepStrictEqual([s('2028-01-10').year, s('2028-01-10').end], [2027, 2028]);
  // The District dates move it: a summer from 1 July to 15 August.
  const late = { quietFrom: '07-01', quietTo: '08-15' };
  assert.deepStrictEqual([s('2027-06-25', late).year, s('2027-07-02', late).year, s('2027-08-14', late).ended, s('2027-08-15', late).ended], [2026, 2027, false, true]);
});

test('the six steps come in order and each says what the tool expects and whether it is true now', () => {
  const app = summer();
  const st = state(app);
  assert.deepStrictEqual(st.steps.map((s) => s.id), ['incoming', 'movedUp', 'advanceGrades', 'leavingSpares', 'graduatedClass', 'graduatedAccounts']);
  assert.deepStrictEqual([st.summer.label, st.summer.schoolYear, st.summer.ended, st.summer.to], ['Summer 2027', '2027-28', true, '2027-09-01']);
  assert.strictEqual(st.source, 'live', 'the OUs are read from Google Admin when the page opens');
  st.steps.forEach((s) => assert.ok(s.title && Array.isArray(s.expects) && s.expects.length && typeof s.ok === 'boolean', s.id));

  // 1: the class of 2040 starts kindergarten at NES; its OU is already there. NHS has no incoming class to make an OU for.
  const nes = step(state(app, 'NES'), 'incoming');
  assert.strictEqual(nes.ok, true);
  assert.match(nes.expects[0], /class of 2040 .*\/NES\/Students\/2040/);
  assert.strictEqual(step(st, 'incoming').ok, true);
  assert.match(step(st, 'incoming').expects[0], /^No class starts kindergarten at NHS this year \(the class of 2040 starts at NES\)/);
  // 2: IIQ has not moved anyone yet in the fixtures, so nothing is out of place.
  assert.strictEqual(step(st, 'movedUp').ok, true);
  // 5 and 6: the class of 2027 graduated, and is still all there (steps 3 and 4 are the two that write).
  const c = step(st, 'graduatedClass'), a = step(st, 'graduatedAccounts');
  assert.strictEqual(c.ok, false);
  // Out of district has no student OU pattern in the sample schools, so its class-year OU is not one the wizard knows.
  assert.deepStrictEqual(c.ous.map((o) => o.path).sort(), ['/NHS/Students/2027']);
  assert.strictEqual(c.counts.devices, c.rows.length);
  assert.ok(c.rows.length >= 30 && c.rows.every((r) => r.classYear === 2027));
  assert.match(c.expects.join(' '), /\d+ devices still assigned to the class of 2027: “Devices of the leaving classes become spares”/);
  assert.match(c.expects.join(' '), /\/NHS\/Students\/2027/);
  assert.strictEqual(a.ok, false);
  assert.ok(a.rows.length >= 30 && a.rows.every((r) => r.classYear === 2027 && r.name && r.email));
  assert.match(a.expects.join(' '), /Deactivate \d+ accounts of the class of 2027/);
  // Transition Academy students are not a graduated class however old their email year is.
  assert.ok(!a.rows.some((r) => /^(evandepoele|hnoda|mpapis)/.test(r.email)));
});

test('step 1: the incoming class\'s OU is missing, or sits at the wrong school, or the tool cannot tell where it goes', () => {
  const app = summer();
  dropOu(app, '/NES/Students/2040');
  let s = step(state(app, 'NES'), 'incoming');
  assert.strictEqual(s.ok, false);
  assert.match(s.expects[0], /^Make \/NES\/Students\/2040: the class of 2040 starts kindergarten at NES this year\.$/);
  assert.deepStrictEqual(plain(s.rows), [{ path: '/NES/Students/2040', school: 'NES', classYear: 2040, present: false }]);
  // The class before it has no OU at all: the tool cannot guess a school.
  dropOu(app, '/NES/Students/2039');
  s = step(state(app, 'NES'), 'incoming');
  assert.deepStrictEqual([s.ok, s.unclear], [false, true]);
  assert.deepStrictEqual([step(state(app, 'NHS'), 'incoming').ok, step(state(app, 'NHS'), 'incoming').unclear], [false, true], 'at every school: nobody can say where the class starts');
  assert.match(s.expects[0], /cannot tell which school .*class of 2040/);
});

test('step 2: a class IIQ has moved to another school, whose OU is still at the old one', () => {
  const app = summer();
  const n = setPeople(app, (p) => p.role === 'student' && p.orgUnit === '/NES/Students/2035', { school: 'NPS' });
  assert.ok(n >= 10);
  const s = step(state(app, 'NES'), 'movedUp');
  assert.strictEqual(s.ok, false);
  assert.deepStrictEqual(plain(s.rows.map((r) => [r.classYear, r.from, r.school, r.fromPath, r.toPath, r.toExists])), [[2035, 'NES', 'NPS', '/NES/Students/2035', '/NPS/Students/2035', false]]);
  // It is a step of the school the class left and of the school it joined, and of no other.
  assert.deepStrictEqual([step(state(app, 'NPS'), 'movedUp').ok, step(state(app, 'NPS'), 'movedUp').rows.length], [false, 1]);
  assert.deepStrictEqual([step(state(app, 'NHS'), 'movedUp').ok, step(state(app, 'NHS'), 'movedUp').rows.length], [true, 0]);
  assert.strictEqual(s.rows[0].students, n);
  assert.ok(s.rows[0].devices >= 10);
  assert.match(s.expects[0], new RegExp('^The class of 2035: IIQ puts its ' + n + ' students at NPS, but /NES/Students/2035 is still at NES \\(' + s.rows[0].devices + ' Chromebooks in it\\)\\. Move it to /NPS/Students/2035\\.'));
  assert.deepStrictEqual(plain(s.counts), { classes: 1, students: n, devices: s.rows[0].devices });
  // The OU moved by hand (the old path gone, the new one there): true again.
  const g = app.ctx.Services.gadmin(), orig = g.listOrgUnits;
  g.listOrgUnits = (o) => { const r = orig.call(g, o); r.organizationUnits = r.organizationUnits.filter((x) => x.orgUnitPath !== '/NES/Students/2035').concat([{ orgUnitPath: '/NPS/Students/2035' }]); return r; };
  assert.strictEqual(step(state(app, 'NES'), 'movedUp').ok, true);
  // Both OUs there: the old one still lingers, and the new one exists to move into.
  g.listOrgUnits = (o) => { const r = orig.call(g, o); r.organizationUnits = r.organizationUnits.concat([{ orgUnitPath: '/NPS/Students/2035' }]); return r; };
  const both = step(state(app, 'NES'), 'movedUp');
  assert.strictEqual(both.ok, false);
  assert.strictEqual(both.rows[0].toExists, true);
  assert.match(both.expects[0], /\/NPS\/Students\/2035 is there too/);
});

test('step 2 does not guess: a split class, Transition Academy, OOD, suspended accounts and classes with no OU make no row', () => {
  const R = makeApp().ctx.Rollover;
  const P = (email, o) => Object.assign({ email, role: 'student', school: 'NPS', transition: '', suspended: '', orgUnit: '/NES/Students/2035', firstName: 'A', lastName: 'B' }, o);
  const run = (people, ouPaths) => plain(R.checks({ end: 2028, ouPaths: ouPaths || ['/NES/Students/2035', '/NES/Students/2036', '/NPS/Students/2034'], people, devices: [], deviceOu: {}, left: {} })).find((s) => s.id === 'movedUp');
  // A class split evenly between two schools has no plurality.
  assert.strictEqual(run([P('a35@nssk12.org'), P('b35@nssk12.org'), P('c35@nssk12.org', { school: 'NES' }), P('d35@nssk12.org', { school: 'NES' })]).ok, true);
  // One more at NPS is a plurality: the class moved up.
  assert.strictEqual(run([P('a35@nssk12.org'), P('b35@nssk12.org'), P('c35@nssk12.org', { school: 'NES' })]).ok, false);
  // Out-of-district, Transition Academy and suspended accounts do not vote, whatever school they list.
  const ignored = [P('o35@nssk12.org', { school: 'OOD' }), P('t35@nssk12.org', { transition: 'yes' }), P('s35@nssk12.org', { suspended: 'yes' })];
  assert.strictEqual(run(ignored.concat([P('c35@nssk12.org', { school: 'NES' })])).ok, true);
  // A class with no class-year OU at any school is not a move (Audit's "unclear" finding is for that).
  assert.strictEqual(run([P('a37@nssk12.org', { orgUnit: '' })]).ok, true);
  // A retained student's class year is the OU's, not the email's.
  assert.strictEqual(run([P('a33@nssk12.org', { orgUnit: '/NES/Students/2035' }), P('b33@nssk12.org', { orgUnit: '/NES/Students/2035' })]).rows[0].classYear, 2035);
});

test('steps 5 and 6: clearing the graduated class turns them true; a retained student is left out (rule 44), and can be put back', () => {
  const app = summer();
  let st = state(app);
  const seniors = step(st, 'graduatedAccounts').rows;
  const keep = seniors[0];
  // A standing exception for the retained student, the existing per-person hide, under the check "summer".
  assert.ok(app.call('hideForPerson', 'summer', keep.email, 'retained').value.ok);
  st = state(app);
  assert.strictEqual(step(st, 'graduatedAccounts').rows.length, seniors.length - 1);
  assert.deepStrictEqual(plain(step(st, 'graduatedAccounts').leftOut.map((p) => [p.email, p.classYear])), [[keep.email, 2027]]);
  assert.ok(!step(st, 'graduatedClass').rows.some((r) => r.person === keep.email));
  assert.ok(app.call('unhideFinding', 'person:summer:' + keep.email).value.ok);
  assert.strictEqual(step(state(app), 'graduatedAccounts').rows.length, seniors.length);

  // Devices unassigned, accounts deactivated, the OUs removed: every step true.
  const S = app.ctx.Store;
  const dead = step(state(app), 'graduatedClass').rows.map((r) => r.serial);
  S.commit({ updates: S.read('Devices').filter((d) => dead.includes(d.serial)).map((d) => ({ tab: 'Devices', row: d._row, record: Object.assign({}, d, { person: '', role: 'spare' }) })) });
  setPeople(app, (p) => p.role === 'student' && (p.orgUnit === '/NHS/Students/2027' || p.orgUnit === '/OOD/Students/2027'), { suspended: 'yes' });
  dropOu(app, '/NHS/Students/2027');
  st = state(app);
  assert.deepStrictEqual(st.steps.map((s) => [s.id, s.ok]), [['incoming', true], ['movedUp', true], ['advanceGrades', true], ['leavingSpares', true], ['graduatedClass', true], ['graduatedAccounts', true]]);
  assert.strictEqual(st.open, 0);
});

test('Done re-reads and confirms: it sticks only when the step is true now; by hand and skip always stick; any step, any order', () => {
  const app = summer();
  assert.strictEqual(choose(app, 'graduatedClass', 'done').value.ok, false);
  assert.match(choose(app, 'graduatedClass', 'done').value.message, /Not done yet at NHS: .*\/NHS\/Students\/2027/);
  assert.strictEqual(app.rows('Summer_Steps').length, 0, 'a refused Done writes nothing');
  assert.strictEqual(app.rows('Log').filter((l) => l.action === 'Summer checklist').length, 0);

  // Step 3 first, by hand; step 4 skipped; step 1 is true so Done sticks.
  const hand = choose(app, 'graduatedClass', 'hand').value;
  assert.ok(hand.ok);
  assert.deepStrictEqual(plain(step(hand.state, 'graduatedClass').choice).state, 'hand');
  assert.strictEqual(choose(app, 'graduatedAccounts', 'skip').value.ok, true);
  const done = choose(app, 'incoming', 'done').value;
  assert.ok(done.ok, done.message);
  assert.match(done.message, /confirmed/i);
  const st = state(app);
  assert.deepStrictEqual(st.steps.map((s) => [s.id, s.choice && s.choice.state, s.choice && s.choice.tech]), [
    ['incoming', 'done', ADMIN], ['movedUp', null, null], ['advanceGrades', null, null], ['leavingSpares', null, null], ['graduatedClass', 'hand', ADMIN], ['graduatedAccounts', 'skip', ADMIN]]);
  assert.strictEqual(st.open, 2, 'open = not true now and not skipped: graduatedClass (by hand is not done) and leavingSpares (not run yet)');

  // Left and returned to: a changed mind replaces the choice; clearing removes it; one row per step per year.
  assert.ok(choose(app, 'graduatedClass', 'skip').value.ok);
  assert.ok(choose(app, 'incoming', '').value.ok);
  assert.deepStrictEqual(plain(app.rows('Summer_Steps').map((r) => [r.schoolYear, r.step, r.state, r.tech, r.school])), [
    ['2027-28', 'graduatedClass', 'skip', ADMIN, 'NHS'], ['2027-28', 'graduatedAccounts', 'skip', ADMIN, 'NHS']]);
  // Each change is a Log line naming the school year and the step, and writes nothing else.
  const log = app.rows('Log').filter((l) => l.action === 'Summer checklist');
  assert.ok(log.length >= 5 && log.every((l) => l.system === 'Setting' && l.field === 'summer step' && l.tech === ADMIN));
  assert.ok(log.some((l) => l.old === 'Incoming class has its OU (2027-28, NHS): not chosen' && l['new'] === 'Incoming class has its OU (2027-28, NHS): Done'));
  assert.ok(log.some((l) => l.old === 'Incoming class has its OU (2027-28, NHS): Done' && l['new'] === 'Incoming class has its OU (2027-28, NHS): not chosen'));
  assert.strictEqual(log.every((l) => !l.serial && !l.person), true, 'no device or person in these lines');
  assert.match(choose(app, 'nonsense', 'done').error, /not a step/i);
  assert.match(choose(app, 'incoming', 'later').error, /Done, .*by hand or Skip/i);
  assert.match(app.call('summerStep', 'incoming', 'done').error, /Pick the school this is for \(NES, NPS, NHS\)/);
  assert.match(choose(app, 'incoming', 'done', 'CO').error, /^That is not a school with classes/);
});

test('the choices belong to a school year: the next summer starts with none', () => {
  const app = summer();
  choose(app, 'graduatedClass', 'hand');
  assert.strictEqual(step(state(app), 'graduatedClass').choice.state, 'hand');
  at(app, '2028-07-04');
  const st = state(app);
  assert.deepStrictEqual([st.summer.schoolYear, st.summer.ended], ['2028-29', false]);
  assert.ok(st.steps.every((s) => s.choice === null));
  assert.strictEqual(app.rows('Summer_Steps').length, 1, 'last year\'s row stays as history');
});

test('it is admins only, and it writes nothing to Google Admin, OUs, devices or people', () => {
  const app = summer();
  const before = snapshot(app), ous = JSON.stringify(app.ctx.Services.gadmin().listOrgUnits({ orgUnitPath: '/', type: 'all' }));
  app.call('summerState');
  choose(app, 'graduatedClass', 'hand');
  choose(app, 'incoming', 'done');
  choose(app, 'graduatedAccounts', 'skip');
  assert.strictEqual(snapshot(app), before, 'the record and the nightly copies are as they were');
  assert.strictEqual(JSON.stringify(app.ctx.Services.gadmin().listOrgUnits({ orgUnitPath: '/', type: 'all' })), ous);
  assert.deepStrictEqual(app.rows('Log').filter((l) => l.action === 'Summer checklist').every((l) => l.system === 'Setting'), true);
  assert.deepStrictEqual(app.rows('Log').filter((l) => l.system === 'GAdmin').length, 0, 'no Google Admin write was even attempted');
  app.as(TECH);
  assert.match(app.call('summerState').error, /Only admins/);
  assert.match(choose(app, 'incoming', 'done').error, /Only admins/);
  // The old Rollover's device moves are gone.
  const names = Object.keys(app.ctx).filter((k) => /Rollover/.test(k));
  assert.deepStrictEqual(names, ['Rollover']);
  assert.strictEqual(app.ctx.Rollover.run, undefined);
  assert.strictEqual(app.ctx.Rollover.plan, undefined);
  assert.strictEqual(app.ctx.previewRollover, undefined);
  assert.strictEqual(app.ctx.runRollover, undefined);
});

test('the OUs are read from Google Admin when the page opens; if that fails the nightly copy answers, and says so', () => {
  const app = summer();
  assert.strictEqual(state(app).source, 'live');
  app.ctx.FakeControl.fail({ system: 'gadmin', method: 'listOrgUnits', status: 403 });
  const st = state(app);
  assert.strictEqual(st.source, 'copy');
  assert.match(st.problem, /Google Admin could not be read just now/);
  assert.ok(st.copied, 'the nightly copy\'s date');
  assert.strictEqual(step(st, 'incoming').ok, true, 'the copy still answers');
  // No copy yet and no live read: the OU steps say so instead of guessing; the two write steps and the account list do not need OUs.
  const bare = makeApp({ as: ADMIN });
  at(bare, SEPT);
  bare.ctx.FakeControl.fail({ system: 'gadmin', method: 'listOrgUnits', status: 403 });
  const b = state(bare, 'NHS');
  assert.deepStrictEqual(b.steps.map((s) => [s.id, s.ok, !!s.unclear]), [['incoming', false, true], ['movedUp', false, true], ['advanceGrades', true, false], ['leavingSpares', false, false], ['graduatedClass', false, true], ['graduatedAccounts', false, false]]);
  assert.match(b.steps[0].expects[0], /OU list could not be read/);
});

test('Done on step 1 follows the live OU list, not the older nightly copy', () => {
  const app = summer();
  dropOu(app, '/NES/Students/2040');
  assert.strictEqual(app.rows('OU_Copy').some((o) => o.path === '/NES/Students/2040'), true, 'the nightly copy still lists it');
  const r = choose(app, 'incoming', 'done', 'NES').value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /Make \/NES\/Students\/2040/);
});

test('Audit: after summer ends each open step is one finding, unless skipped; none during summer or with the check off', () => {
  const app = summer();
  const list = () => app.call('auditList', '').value.findings.filter((f) => f.check === 'summer');
  const ids = () => list().map((f) => f.id).sort();
  // One finding per open step per school (rule 86): the class of 2027 graduated at NHS, so NHS is the school with open steps.
  assert.deepStrictEqual(ids(), ['summer:graduatedAccounts:NHS:2027-28', 'summer:graduatedClass:NHS:2027-28']);
  const f = list().find((x) => x.id === 'summer:graduatedClass:NHS:2027-28');
  assert.strictEqual(f.school, 'NHS');
  assert.match(f.text, /^Summer checklist for NHS, step 5 of 6: /);
  assert.match(f.text, /class of 2027/);
  assert.ok(f.facts && f.fixes.length === 0, 'a finding with no fix button: the wizard is in Management → Rollover');
  // By hand does not hide it; Skip this year does (that step at that school only).
  choose(app, 'graduatedClass', 'hand');
  assert.strictEqual(ids().length, 2);
  choose(app, 'graduatedClass', 'skip');
  assert.deepStrictEqual(ids(), ['summer:graduatedAccounts:NHS:2027-28']);
  choose(app, 'graduatedClass', '');
  assert.strictEqual(ids().length, 2);
  // The incoming class's OU missing is step 1.
  dropOu(app, '/NES/Students/2040');
  const k = app.ctx.Store.read('OU_Copy').find((r) => r.path === '/NES/Students/2040');
  app.ctx.Store.deleteWhere('OU_Copy', (r) => r.path === k.path);
  assert.ok(ids().includes('summer:incoming:NES:2027-28'));
  assert.ok(!ids().includes('summer:incoming:NHS:2027-28'), 'only the school the class starts at');
  assert.match(list().find((x) => x.id === 'summer:incoming:NES:2027-28').text, /for NES, step 1 of 6: .*\/NES\/Students\/2040/);
  assert.strictEqual(list().find((x) => x.id === 'summer:incoming:NES:2027-28').school, 'NES');
  // The check switched off in Management → Audit flags: nothing.
  app.call('saveAuditFlags', [{ id: 'summer', on: false }]);
  assert.deepStrictEqual(ids(), []);
  app.call('saveAuditFlags', [{ id: 'summer', on: true }]);
  // During summer (the quiet window), nothing yet.
  at(app, JULY);
  assert.deepStrictEqual(ids(), []);
});

test('the quiet window\'s end is summer\'s end: moving the District date moves when the findings start', () => {
  const app = summer({ today: '2027-08-20' });
  const ids = () => app.call('auditList', '').value.findings.filter((f) => f.check === 'summer').length;
  assert.strictEqual(ids(), 0, 'the window runs to 09-01');
  app.call('saveDistrict', { quietTo: '08-15' });
  assert.strictEqual(ids(), 2);
  assert.strictEqual(state(app).summer.to, '2027-08-15');
});

test('school facts come from Management → Schools: the student OU pattern names the paths, and a school with a pattern holds classes', () => {
  const app = summer();
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === 'NES').studentOu = '/NES/Kids/<class year>';
  list.find((s) => s.code === 'OOD').studentOu = '/OOD/Students/<class year>';
  app.call('saveSchools', list);
  const R = app.ctx.Rollover;
  assert.deepStrictEqual(plain(R.schools_()), ['NES', 'NPS', 'NHS', 'OOD']);
  assert.strictEqual(R.classOuPath_('NES', 2040), '/NES/Kids/2040');
  assert.strictEqual(R.classOuPath_('CO', 2040), null, 'a school with no pattern has no class-year OU');
  assert.deepStrictEqual(plain(R.parseClassOu_('/NES/Kids/2040')), { school: 'NES', classYear: 2040, path: '/NES/Kids/2040' });
  assert.strictEqual(R.parseClassOu_('/NES/Students/2040'), null, 'the old naming is no class-year OU of NES now');
  // Step 1 names the OU by the pattern; the graduated OUs include OOD now that it has a pattern.
  const ous = ['/NES/Kids/2039', '/NHS/Students/2027', '/OOD/Students/2027'];
  const run = (paths) => plain(R.checks({ end: 2028, ouPaths: paths, people: [], devices: [], deviceOu: {}, left: {} }));
  assert.strictEqual(run(ous)[0].rows[0].path, '/NES/Kids/2040');
  assert.match(run(ous)[0].expects[0], /^Make \/NES\/Kids\/2040: /);
  assert.deepStrictEqual(run(ous)[4].ous.map((o) => o.path), ['/NHS/Students/2027', '/OOD/Students/2027']);
});

test('the old device moves are gone: nothing here reads ROLLOVER_STAY or changes a device', () => {
  const app = summer({ today: '2027-09-02' });
  app.ctx.Settings.set('ROLLOVER_STAY', 'NPS');
  setPeople(app, (p) => p.role === 'student' && p.orgUnit === '/NPS/Students/2034', { school: 'NHS' });
  const before = JSON.stringify(app.rows('Devices'));
  state(app);
  assert.strictEqual(JSON.stringify(app.rows('Devices')), before);
});
