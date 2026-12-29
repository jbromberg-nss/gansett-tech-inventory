// T71 (ADR-0005 rule 64): the summer wizard has two write steps, enabled once the quiet window ends.
//   Advance grades: the grade in the annotated user and location of every assigned student device whose grade changed.
//   Devices of the leaving classes become spares: graduates, and a class that has left a school, become Spares at the school
//   they were at (that school's Spare OU), their annotated user reading "Spare from Class of 20XX" (a District setting).
// Each shows its full device list, an admin clicks Run, one transaction per run (parts of 300), one Undo, copies of the
// master record before and after, a Log entry. The tool still creates no OU and deactivates no account (rule 47).
// Audit's per-device "Google Admin is behind" and "assigned to a deactivated account" findings give way to the step
// when a whole class is behind (N or more devices, the batchSchool flag); a single stray device keeps its own.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');
const { drainQueue } = require('../local/queue');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const SEPT = '2027-09-02';  // summer 2027 is over (E = 2028): the class of 2027 has graduated
const JULY = '2027-07-15';  // inside the quiet window

function summer(today) {
  const app = runCopies(makeApp({ as: ADMIN }));
  at(app, today || SEPT);
  return app;
}
function at(app, iso) { app.ctx.now_ = () => new Date(iso + 'T12:00:00Z'); return app; }
// Each school has its own rollover (T82): the class of 2027 graduated at NHS, so NHS is the school these tests look at unless they say another.
const state = (app, school) => app.call('summerState', school || 'NHS').value;
const step = (app, id, school) => state(app, school).steps.find((s) => s.id === id);
// A run over more devices than the District setting allows queues its Google Admin writes (T75): they are written before the test looks.
const run = (app, id, opts) => { const r = app.call('runSummerWrite', id, Object.assign({ school: 'NHS' }, opts || {})); drainQueue(app); return r; };
const classOf = (app, email) => app.ctx.Core.classYearFromEmail(email);
const people = (app) => { const m = {}; app.rows('People').forEach((p) => { m[p.email] = p; }); return m; };
const setPeople = (app, pick, change) => {
  const S = app.ctx.Store;
  const rows = S.read('People').filter(pick);
  S.commit({ updates: rows.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, typeof change === 'function' ? change(p) : change) })) });
  return rows.length;
};
// The assigned student devices of one class year (by the year in the email, which the fixtures keep in step with the OU).
const devicesOfClass = (app, year, school) => {
  const by = people(app);
  return app.rows('Devices').filter((d) => d.role === 'assigned' && d.person && by[d.person] && by[d.person].role === 'student' &&
    classOf(app, d.person) === year && (!school || d.school === school));
};
const live = (app, serial) => app.ctx.Services.gadmin().getDevice(serial);
const gadminCalls = (app) => {
  const g = app.ctx.Services.gadmin(), calls = [];
  ['getDevice', 'listDevices', 'patchDevice', 'moveDevices', 'deprovisionDevice', 'getUser', 'listUsers', 'listOrgUnits', 'getOrgUnit'].forEach((m) => {
    const orig = g[m];
    g[m] = function () { calls.push(m); return orig.apply(g, arguments); };
  });
  return calls;
};
const withSpareOu = (app, code, path) => {
  const list = app.call('schoolsState').value.schools;
  list.find((s) => s.code === code).roleOus.spare = path;
  const r = app.call('saveSchools', list);
  assert.ok(!r.error, r.error && r.error);
};
// IIQ moved the class of 2035 from NES (grade 4) to NPS, and Google Admin moved the students' OU with it.
const moveClassUp = (app) => setPeople(app, (p) => p.role === 'student' && classOf(app, p.email) === 2035 && p.school === 'NES', { school: 'NPS', orgUnit: '/NPS/Students/2035' });
// IIQ's grade rolls over in the summer: everyone of a class goes up one.
const bumpGrade = (app, year) => setPeople(app, (p) => p.role === 'student' && classOf(app, p.email) === year, (p) => ({ grade: String(Number(p.grade) + 1) }));
// A student who holds no device yet, to hand a spare to (not a graduate, not in a leaving class).
const freeStudent = (app) => {
  const held = new Set(app.rows('Devices').filter((d) => d.person).map((d) => d.person));
  return app.rows('People').find((p) => p.role === 'student' && p.transition !== 'yes' && classOf(app, p.email) === 2033 && !held.has(p.email));
};
const findings = (app, check) => app.call('auditList', '').value.findings.filter((f) => f.check === check);

// --- the wizard ---------------------------------------------------------------------------------------------

test('the wizard has six steps; the two write steps come before the graduated class is cleared, and Audit counts six', () => {
  const app = summer();
  const st = state(app);
  assert.deepStrictEqual(st.steps.map((s) => s.id), ['incoming', 'movedUp', 'advanceGrades', 'leavingSpares', 'graduatedClass', 'graduatedAccounts']);
  assert.deepStrictEqual(st.steps.filter((s) => s.write).map((s) => s.id), ['advanceGrades', 'leavingSpares']);
  assert.ok(findings(app, 'summer').every((f) => /step \d of 6/.test(f.text)), findings(app, 'summer').map((f) => f.text).join(' | '));
});

test('the preview is the full list: every device of the leaving classes, with its person, school, class year and what it will read', () => {
  const app = summer();
  const st = step(app, 'leavingSpares');
  const want = app.rows('Devices').filter((d) => d.role === 'assigned' && d.person && people(app)[d.person] && classOf(app, d.person) <= 2027 && classOf(app, d.person) > 0 && d.school === 'NHS' && people(app)[d.person].transition !== 'yes');
  assert.ok(want.length > 20, 'the F1 graduates hold devices');
  assert.deepStrictEqual(plain(st.rows.filter((r) => !r.problem).map((r) => r.serial).sort()), want.map((d) => d.serial).sort());
  const row = st.rows.find((r) => !r.problem);
  assert.deepStrictEqual(Object.keys(row).filter((k) => ['serial', 'person', 'name', 'school', 'classYear', 'why', 'annotatedUser'].includes(k)).sort(), ['annotatedUser', 'classYear', 'name', 'person', 'school', 'serial', 'why']);
  assert.strictEqual(row.annotatedUser, 'Spare from Class of ' + row.classYear);
  assert.strictEqual(st.ok, false);
  assert.strictEqual(st.canRun, true, 'summer has ended');
  assert.strictEqual(st.parts, 1);
});

test('reading the wizard writes nothing: the record, Google Admin and the Log stay as they were (the preview is read-only)', () => {
  const app = summer();
  const snap = () => JSON.stringify(['Devices', 'People', 'GAdmin_Copy', 'Log', 'Summer_Steps', 'Deleted_Devices'].map((t) => app.rows(t)));
  const calls = gadminCalls(app);
  const before = snap();
  state(app);
  app.call('auditList', '');
  assert.strictEqual(snap(), before);
  assert.ok(!calls.includes('patchDevice') && !calls.includes('moveDevices'), 'no write: ' + calls.join());
});

test('the write steps are enabled once the quiet window ends: inside it the list shows but Run is refused', () => {
  const app = summer(JULY);
  const st = step(app, 'leavingSpares');
  assert.strictEqual(st.canRun, false);
  assert.ok(st.rows.length > 0, 'the list is still shown');
  const before = JSON.stringify(app.rows('Devices'));
  const r = run(app, 'leavingSpares');
  assert.match(r.error, /quiet window/i);
  assert.strictEqual(JSON.stringify(app.rows('Devices')), before);
  assert.match(run(app, 'advanceGrades').error, /quiet window/i);
  assert.match(run(app, 'graduatedClass').error, /not a step the tool runs|not one of the write steps/i, 'only the two write steps run');
});

// --- Devices of the leaving classes become spares ------------------------------------------------------------

test('Run turns the leaving classes\' devices into spares at the school they were at: no person, a Spare OU, "Spare from Class of 20XX", one transaction, one Log entry', () => {
  const app = summer();
  withSpareOu(app, 'NHS', '/NHS/Students/Spares');
  const list = step(app, 'leavingSpares').rows.filter((r) => !r.problem);
  const was = {}; app.rows('Devices').forEach((d) => { was[d.serial] = d; });
  const r = run(app, 'leavingSpares').value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.done, list.length);
  const after = {}; app.rows('Devices').forEach((d) => { after[d.serial] = d; });
  list.forEach((row) => {
    const d = after[row.serial];
    assert.strictEqual(d.role, 'spare', row.serial);
    assert.strictEqual(d.person, '', row.serial + ' has no person');
    assert.strictEqual(d.school, was[row.serial].school, 'at the school it was at');
    const g = live(app, row.serial);
    assert.strictEqual(g.annotatedUser, 'Spare from Class of ' + row.classYear);
    assert.strictEqual(g.annotatedLocation, row.school + ' (Spare)');
    assert.strictEqual(g.orgUnitPath, '/NHS/Students/Spares', 'the school\'s Spare OU');
  });
  // One transaction, labelled, with a Log entry per device.
  const log = app.rows('Log').filter((l) => l.txId === r.txId);
  assert.ok(log.length >= list.length * 2);
  assert.strictEqual(new Set(log.map((l) => l.action)).size, 1);
  assert.match(log[0].action, /Summer: Devices of the leaving classes become spares/);
  assert.strictEqual(new Set(log.filter((l) => l.system === 'Record').map((l) => l.serial)).size, list.length);
  // Nothing is left to run.
  assert.strictEqual(step(app, 'leavingSpares').rows.filter((x) => !x.problem).length, 0);
});

test('a school with no Spare OU set leaves the OU where it is, and the preview says so', () => {
  const app = summer();
  const row = step(app, 'leavingSpares').rows.find((r) => r.school === 'NHS');
  assert.match(row.ou, /no Spare OU set for NHS|OU not moved/i);
  const ou = live(app, row.serial).orgUnitPath;
  assert.ok(run(app, 'leavingSpares').value.ok);
  assert.strictEqual(live(app, row.serial).orgUnitPath, ou);
});

test('a class that left a school (IIQ and Google Admin moved the class of 2035 from NES to NPS) hands its NES devices back as NES spares', () => {
  const app = summer();
  moveClassUp(app);
  const rows = step(app, 'leavingSpares', 'NES').rows.filter((r) => r.classYear === 2035 && !r.problem);
  const nes = devicesOfClass(app, 2035, 'NES');
  assert.ok(nes.length >= 10);
  assert.deepStrictEqual(plain(rows.map((r) => r.serial).sort()), nes.map((d) => d.serial).sort());
  assert.ok(rows.every((r) => r.school === 'NES' && /left NES/i.test(r.why)), rows[0].why);
  assert.ok(run(app, 'leavingSpares', { school: 'NES' }).value.ok);
  const d = app.rows('Devices').find((x) => x.serial === nes[0].serial);
  assert.deepStrictEqual([d.role, d.school, d.person], ['spare', 'NES', '']);
  assert.strictEqual(live(app, d.serial).annotatedUser, 'Spare from Class of 2035');
  // The class that did not move stays assigned.
  assert.ok(devicesOfClass(app, 2036).every((x) => x.role === 'assigned'));
});

test('a student who moved school alone is not "a class": a device whose school differs from the student\'s OU, with one other like it, stays out', () => {
  const app = summer();
  // Only one student of the class of 2034 sits in an NHS OU: that is one stray device, which keeps its own finding.
  const one = devicesOfClass(app, 2034, 'NPS')[0];
  setPeople(app, (p) => p.email === one.person, { school: 'NHS', orgUnit: '/NHS/Students/2034' });
  assert.ok(!step(app, 'leavingSpares').rows.some((r) => r.serial === one.serial), 'one stray device is not the leaving class');
  assert.ok(findings(app, 'ou').some((f) => f.serial === one.serial), 'it keeps its own finding (wrong OU for the student\'s OU)');
});

test('Transition Academy students, retained students and loaners are not in the list; a deleted device is nowhere (rules 7, 8)', () => {
  const app = summer();
  const by = people(app);
  const trans = app.rows('Devices').filter((d) => d.person && by[d.person] && by[d.person].transition === 'yes');
  assert.ok(trans.length >= 1);
  const listed = (a) => step(a, 'leavingSpares').rows.map((r) => r.serial);
  trans.forEach((d) => assert.ok(!listed(app).includes(d.serial), 'Transition: ' + d.serial));
  // A deleted graduate device is no longer in Devices: not listed, not written, stays deleted.
  const grad = step(app, 'leavingSpares').rows.find((r) => !r.problem);
  assert.ok(app.call('deleteDevice', grad.serial, 'other: test').value.ok);
  assert.ok(!listed(app).includes(grad.serial));
  assert.ok(run(app, 'leavingSpares').value.ok);
  assert.ok(!app.rows('Devices').some((d) => d.serial === grad.serial), 'still deleted');
  assert.ok(app.rows('Deleted_Devices').some((d) => d.serial === grad.serial));
  // Rule 9: undeleting gives a bare spare, no person, no annotated "Spare from" text left over.
  assert.ok(app.call('undeleteDevice', grad.serial).value.ok);
  const back = app.rows('Devices').find((d) => d.serial === grad.serial);
  assert.deepStrictEqual([back.role, back.person, back.room, back.number], ['spare', '', '', '']);
});

test('a retained graduate (a standing exception, rule 44) keeps the device', () => {
  const app = summer();
  const keep = step(app, 'leavingSpares').rows.find((r) => !r.problem);
  assert.ok(app.call('hideFinding', 'person:summer:' + keep.person, '').value.ok);
  assert.ok(!step(app, 'leavingSpares').rows.some((r) => r.serial === keep.serial));
  run(app, 'leavingSpares');
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === keep.serial).person, keep.person);
});

test('a device blanked of its school by hand belongs to no school\'s rollover: named apart, left alone by every run, and the school\'s step does not wait on it (T82); the out-of-district school has a step of its own', () => {
  const app = summer();
  assert.deepStrictEqual(state(app).noSchool, [], 'the F1 out-of-district graduate\'s device sits at OOD: it is in OOD\'s own leaving step, not named apart');
  assert.ok(step(app, 'leavingSpares', 'OOD').rows.length >= 1, 'OOD lists it');
  const victim = step(app, 'leavingSpares', 'NHS').rows.find((r) => !r.problem);
  app.byHand('Devices', victim.serial, { school: '' });
  const none = state(app).noSchool;
  assert.ok(none.length >= 1 && none.some((r) => r.serial === victim.serial), 'a device with no school is named apart');
  assert.deepStrictEqual(Object.keys(none[0]).sort(), ['classYear', 'name', 'school', 'serial', 'step', 'why']);
  ['NES', 'NPS', 'NHS', 'OOD'].forEach((code) => assert.ok(!step(app, 'leavingSpares', code).rows.some((r) => r.serial === victim.serial), code));
  const r = run(app, 'leavingSpares').value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === victim.serial).role, 'assigned', 'left alone: a spare belongs to a school');
  assert.strictEqual(step(app, 'leavingSpares').ok, true, 'NHS\'s own devices are all spares now');
  assert.strictEqual(state(app).noSchool.length, none.length, 'and it is still named');
  assert.strictEqual(app.call('summerStep', 'leavingSpares', 'done', 'NHS').value.ok, true);
});

test('a device still assigned to a former user of a graduated class (rule 5 already broken) is in the list: Run frees it', () => {
  const app = summer();
  const S = app.ctx.Store;
  const row = step(app, 'leavingSpares').rows.find((r) => !r.problem && r.school === 'NHS');
  const p = S.read('People').find((x) => x.email === row.person);
  S.deleteWhere('People', (x) => x.email === row.person);
  S.commit({ appends: [{ tab: 'Former_People', record: { email: p.email, firstName: p.firstName, lastName: p.lastName, role: 'student', school: p.school, grade: p.grade, removed: '2027-07-01' } }] });
  const after = step(app, 'leavingSpares').rows.find((r) => r.serial === row.serial);
  assert.ok(after, 'listed');
  assert.match(after.why, /left the user list/i);
  assert.ok(run(app, 'leavingSpares').value.ok);
  const d = app.rows('Devices').find((x) => x.serial === row.serial);
  assert.deepStrictEqual([d.role, d.person], ['spare', '']);
  // With no People row and no Former_People row the tool has no class year to go by: such a device is not guessed at.
  const lone = app.rows('Devices').find((x) => x.role === 'assigned' && x.person && classOf(app, x.person) === 2034);
  S.deleteWhere('People', (x) => x.email === lone.person);
  assert.ok(!step(app, 'leavingSpares').rows.some((r) => r.serial === lone.serial));
});

test('suspended graduates are in the list: their devices become spares and the "assigned to a deactivated account" finding goes with them', () => {
  const app = summer();
  const n = setPeople(app, (p) => p.role === 'student' && classOf(app, p.email) === 2027, { suspended: 'yes' });
  assert.ok(n > 20);
  const rows = step(app, 'leavingSpares').rows.filter((r) => !r.problem);
  assert.ok(rows.length > 20);
  assert.ok(run(app, 'leavingSpares').value.ok);
  assert.strictEqual(app.rows('Devices').filter((d) => d.role === 'assigned' && d.person && classOf(app, d.person) === 2027 && d.school === 'NHS').length, 0);
});

test('Undo of the run puts every device back to its person and its Google Admin text and OU; a device reassigned since is left (rule 17)', () => {
  const app = summer();
  withSpareOu(app, 'NHS', '/NHS/Students/Spares');
  const list = step(app, 'leavingSpares').rows.filter((r) => !r.problem);
  const was = {}; list.forEach((r) => { const g = live(app, r.serial); was[r.serial] = { au: g.annotatedUser, al: g.annotatedLocation, ou: g.orgUnitPath }; });
  const dev0 = {}; app.rows('Devices').forEach((d) => { dev0[d.serial] = d; });
  const r = run(app, 'leavingSpares').value;
  // One spare goes to another student before the Undo: Undo must leave it (rule 17) and say so.
  const other = list[0], newcomer = freeStudent(app);
  assert.ok(app.call('assignDevice', other.serial, newcomer.email, { schoolMove: 'keep' }).value.ok); // T69: a student at another school asks first
  const pre = app.call('undoPreview', r.txId).value;
  assert.ok(pre.devices.some((d) => d.serial === other.serial && d.skipped.length), 'the preview says the reassigned one is skipped');
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  drainQueue(app); // the Undo of a big run queues its Google Admin writes like the run did
  const now = {}; app.rows('Devices').forEach((d) => { now[d.serial] = d; });
  list.slice(1).forEach((row) => {
    assert.strictEqual(now[row.serial].person, dev0[row.serial].person, row.serial);
    assert.strictEqual(now[row.serial].role, 'assigned');
    const g = live(app, row.serial);
    // Undo writes what the record says for the person again (the text before the run is not kept anywhere but the Log).
    assert.deepStrictEqual([g.annotatedUser, g.annotatedLocation], [plainAu(app, row.person), plainLoc(app, now[row.serial])], row.serial);
    assert.strictEqual(g.orgUnitPath, was[row.serial].ou, row.serial + ' goes back to the OU it left');
  });
  assert.strictEqual(now[other.serial].person, newcomer.email, 'the reassigned one stays with its new person');
});
// What the record says the annotated user of a person is (an Undo writes the record's text, not the old Google Admin text).
const plainLoc = (app, device) => app.ctx.Core.annotatedLocation(device, app.ctx.Actions.person(app.ctx.Store.read('People').find((p) => p.email === device.person)));
const plainAu = (app, email) => app.ctx.Core.annotatedUser(app.ctx.Actions.person(app.ctx.Store.read('People').find((p) => p.email === email)));

test('copies of the master record go before the first part and after the last, and a run in parts is one transaction per part with its own Undo', () => {
  const app = summer();
  app.ctx.Bulk.MAX = 10;
  const total = step(app, 'leavingSpares').rows.filter((r) => !r.problem).length;
  const parts = Math.ceil(total / 10);
  assert.ok(parts >= 3);
  assert.strictEqual(step(app, 'leavingSpares').parts, parts);
  const kinds = (r) => (r.copies || []).map((c) => c.kind);
  const results = [];
  for (let i = 1; i <= parts; i++) results.push(run(app, 'leavingSpares', { part: i, of: parts }).value);
  assert.deepStrictEqual(results.map((r) => r.ok), results.map(() => true));
  assert.deepStrictEqual(results.map(kinds), results.map((r, i) => i === 0 ? ['before'] : i === parts - 1 ? ['after'] : []));
  assert.deepStrictEqual(plain(results.map((r) => r.done)), results.map((r, i) => i < parts - 1 ? 10 : total - 10 * (parts - 1)));
  const actions = [...new Set(results.map((r) => app.rows('Log').find((l) => l.txId === r.txId).action))];
  assert.strictEqual(actions.length, parts);
  assert.ok(actions.every((a, i) => new RegExp('\\(run ' + (i + 1) + ' of ' + parts + '\\)$').test(a)), actions.join(' | '));
  assert.strictEqual(new Set(results.map((r) => r.txId)).size, parts);
  assert.strictEqual(step(app, 'leavingSpares').rows.filter((r) => !r.problem).length, 0);
});

test('a single run is copied before and after, as a bulk action is, and the copies are named for the step', () => {
  const app = summer();
  const r = run(app, 'leavingSpares').value;
  assert.deepStrictEqual(plain(r.copies.map((c) => c.kind)), ['before', 'after']);
  assert.match(r.copies[0].name, /before Summer: Devices of the leaving classes become spares/);
});

// --- spare text ---------------------------------------------------------------------------------------------

test('the spare text is a District setting: default "Spare from Class of <class year>", blank means nothing, and a saved wording is used', () => {
  const app = summer();
  const f = app.call('districtState').value.fields.find((x) => x.key === 'spareText');
  assert.ok(f, 'a District field');
  assert.strictEqual(f.value, 'Spare from Class of <class year>');
  assert.ok(app.call('saveDistrict', { spareText: 'Returned, class of <class year>' }).value);
  const row = step(app, 'leavingSpares').rows.find((r) => !r.problem);
  assert.strictEqual(row.annotatedUser, 'Returned, class of ' + row.classYear);
  assert.ok(run(app, 'leavingSpares').value.ok);
  assert.strictEqual(live(app, row.serial).annotatedUser, 'Returned, class of ' + row.classYear);
});

test('a blank spare text writes no annotated user for the spares (blank is allowed and kept)', () => {
  const app = summer();
  assert.ok(app.call('saveDistrict', { spareText: '' }).value);
  assert.strictEqual(app.call('districtState').value.fields.find((x) => x.key === 'spareText').value, '');
  const row = step(app, 'leavingSpares').rows.find((r) => !r.problem);
  assert.strictEqual(row.annotatedUser, '');
  assert.ok(run(app, 'leavingSpares').value.ok);
  assert.strictEqual(live(app, row.serial).annotatedUser || '', '');
  assert.strictEqual(live(app, row.serial).annotatedLocation, row.school + ' (Spare)');
});

test('the spare text survives a resync and raises no Audit finding; assigning the spare again replaces it with the person (until reassigned)', () => {
  const app = summer();
  const row = step(app, 'leavingSpares').rows.find((r) => !r.problem && r.school === 'NHS');
  assert.ok(run(app, 'leavingSpares').value.ok);
  const text = live(app, row.serial).annotatedUser;
  assert.match(text, /^Spare from Class of \d{4}$/);
  // Write the record to Google Admin: the text stays (the record says spare, and the text is the spare text).
  app.call('resyncDevice', row.serial);
  assert.strictEqual(live(app, row.serial).annotatedUser, text);
  const a = app.call('auditList', '').value.findings.filter((f) => f.serial === row.serial && ['behind', 'outside', 'annotated'].includes(f.check));
  assert.deepStrictEqual(plain(a.map((f) => f.check)), [], 'no finding for the spare text');
  // Reassigned: the person's own text.
  const kid = freeStudent(app);
  assert.ok(app.call('assignDevice', row.serial, kid.email, { schoolMove: 'keep' }).value.ok); // T69: a student at another school asks first
  assert.match(live(app, row.serial).annotatedUser, new RegExp(kid.email.replace(/\./g, '\\.')));
  // And the spare text is gone when a spare is made by hand later: a plain unassign writes no class-year text.
  assert.ok(app.call('unassignDevice', row.serial).value.ok);
  assert.strictEqual(live(app, row.serial).annotatedUser || '', '');
});

// --- Advance grades -----------------------------------------------------------------------------------------

function readyToAdvance(app, year, n) {
  const list = devicesOfClass(app, year).filter((d) => d.school).slice(0, n || 12);
  list.forEach((d) => assert.ok(app.call('resyncDevice', d.serial).value.ok, d.serial)); // Google Admin holds what the record says, as the tool wrote it
  bumpGrade(app, year);
  return list;
}

test('Advance grades lists the devices whose annotated user and location differ from the record only in the grade, and Run rewrites just those two fields', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 12);
  const st = step(app, 'advanceGrades', 'NPS');
  assert.strictEqual(st.ok, false);
  assert.deepStrictEqual(plain(st.rows.map((r) => r.serial).sort()), list.map((d) => d.serial).sort());
  const row = st.rows[0];
  assert.match(row.from.annotatedUser, /\(\d+\)/);
  assert.notStrictEqual(row.from.annotatedUser, row.to.annotatedUser);
  assert.match(row.to.annotatedLocation, /^NPS \(\d+th\)$/);
  const before = JSON.stringify(app.rows('Devices'));
  const orgs = {}; list.forEach((d) => { orgs[d.serial] = live(app, d.serial).orgUnitPath; });
  const r = run(app, 'advanceGrades', { school: 'NPS' }).value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.done, 12);
  assert.strictEqual(JSON.stringify(app.rows('Devices')), before, 'the record does not change: the grade lives on the person');
  list.forEach((d) => {
    const g = live(app, d.serial), exp = st.rows.find((x) => x.serial === d.serial);
    assert.strictEqual(g.annotatedUser, exp.to.annotatedUser);
    assert.strictEqual(g.annotatedLocation, exp.to.annotatedLocation);
    assert.strictEqual(g.orgUnitPath, orgs[d.serial], 'the OU is not touched');
  });
  const log = app.rows('Log').filter((l) => l.txId === r.txId);
  assert.ok(log.every((l) => l.system === 'GAdmin' && ['annotatedUser', 'annotatedLocation'].includes(l.field)), 'only those two fields in the Log');
  assert.match(log[0].action, /Summer: Advance grades/);
  assert.strictEqual(step(app, 'advanceGrades', 'NPS').rows.length, 0);
  assert.strictEqual(app.call('summerStep', 'advanceGrades', 'done', 'NPS').value.ok, true);
});

test('Advance grades leaves out a device whose annotated text differs in more than the grade (a changed name, by hand), a student with no grade change, staff and spares', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 6);
  // One device carries a hand-typed text in Google Admin.
  const odd = list[0];
  const text = { annotatedUser: 'lent to a visitor (6)', annotatedLocation: 'Room 12 (6th)' };
  app.ctx.Services.gadmin().patchDevice(odd.serial, text);
  app.ctx.Store.read('GAdmin_Copy').filter((c) => c.serial === odd.serial).forEach((c) => app.ctx.Store.commit({ updates: [{ tab: 'GAdmin_Copy', row: c._row, record: Object.assign({}, c, text) }] }));
  const serials = step(app, 'advanceGrades', 'NPS').rows.map((r) => r.serial);
  assert.ok(!serials.includes(odd.serial));
  assert.strictEqual(serials.length, 5);
  // A class whose grade did not change is not listed even though its text may be old.
  assert.ok(!step(app, 'advanceGrades', 'NPS').rows.some((r) => r.classYear === 2033));
});

test('Advance grades never lists a device assigned to someone not in the user list, a deleted device, or a spare (rules 5, 7, 8)', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 6);
  app.ctx.Store.deleteWhere('People', (p) => p.email === list[0].person);
  assert.ok(app.call('deleteDevice', list[1].serial, 'other: test').value.ok);
  assert.ok(app.call('unassignDevice', list[2].serial).value.ok); // now a spare; the record wants no grade on it
  const serials = step(app, 'advanceGrades', 'NPS').rows.map((r) => r.serial);
  [0, 1, 2].forEach((i) => assert.ok(!serials.includes(list[i].serial), list[i].serial));
  assert.strictEqual(serials.length, 3);
});

test('Advance grades leaves devices of the leaving classes to the other step: a graduate\'s device is not advanced to a grade 13', () => {
  const app = summer();
  const grads = devicesOfClass(app, 2027, 'NHS').slice(0, 5);
  grads.forEach((d) => app.call('resyncDevice', d.serial));
  bumpGrade(app, 2027);
  const advance = step(app, 'advanceGrades', 'NPS').rows.map((r) => r.serial);
  grads.forEach((d) => assert.ok(!advance.includes(d.serial), d.serial));
  assert.ok(step(app, 'leavingSpares').rows.some((r) => r.serial === grads[0].serial));
});

test('Undo of Advance grades puts the old text back, but only where Google Admin still holds what the run wrote', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 6);
  const was = {}; list.forEach((d) => { const g = live(app, d.serial); was[d.serial] = [g.annotatedUser, g.annotatedLocation]; });
  const r = run(app, 'advanceGrades', { school: 'NPS' }).value;
  // Someone retypes one by hand after the run: Undo leaves it.
  app.ctx.Services.gadmin().patchDevice(list[0].serial, { annotatedLocation: 'typed by hand' });
  const pre = app.call('undoPreview', r.txId).value;
  assert.ok(pre.gadminOnly !== false);
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  list.slice(1).forEach((d) => assert.deepStrictEqual([live(app, d.serial).annotatedUser, live(app, d.serial).annotatedLocation], was[d.serial], d.serial));
  assert.strictEqual(live(app, list[0].serial).annotatedLocation, 'typed by hand');
  assert.strictEqual(live(app, list[0].serial).annotatedUser, was[list[0].serial][0]);
  // The Undo is a transaction of its own.
  assert.match(app.rows('Log').find((l) => l.txId === u.txId).action, /^Undo Summer: Advance grades/);
  // And the step has the devices again.
  assert.strictEqual(step(app, 'advanceGrades', 'NPS').rows.length, 6);
});

test('Advance grades with Google Admin writes off waits: the Log says waiting and the device is listed in Waiting (no write is made)', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 3);
  assert.ok(app.call('setGAdminWrites', false, 'testing').value);
  const calls = gadminCalls(app);
  const r = run(app, 'advanceGrades', { school: 'NPS' }).value;
  assert.ok(r.ok, r.message);
  assert.ok(!calls.includes('patchDevice'));
  assert.ok(app.rows('Log').filter((l) => l.txId === r.txId).every((l) => l.result === 'waiting'));
  assert.strictEqual(app.rows('Waiting').filter((w) => list.some((d) => d.serial === w.serial)).length, 3);
});

// --- Done, by hand, Skip ------------------------------------------------------------------------------------

test('each write step keeps Done (only when true now), by hand and Skip; Skip hides the Audit finding', () => {
  const app = summer();
  assert.strictEqual(app.call('summerStep', 'leavingSpares', 'done', 'NHS').value.ok, false);
  assert.ok(run(app, 'leavingSpares').value.ok);
  assert.strictEqual(app.call('summerStep', 'leavingSpares', 'done', 'NHS').value.ok, true, 'true now');
  assert.strictEqual(app.call('summerStep', 'leavingSpares', '', 'NHS').value.ok, true);
  assert.strictEqual(app.call('summerStep', 'advanceGrades', 'done', 'NPS').value.ok, true, 'nothing to advance: true now');
  assert.strictEqual(app.call('summerStep', 'leavingSpares', 'hand', 'NHS').value.ok, true);
  assert.strictEqual(step(app, 'leavingSpares').choice.state, 'hand');
  assert.strictEqual(app.call('summerStep', 'leavingSpares', 'skip', 'NHS').value.ok, true);
  assert.strictEqual(step(app, 'leavingSpares').choice.state, 'skip');
  assert.ok(!findings(app, 'summer').some((f) => f.id === 'summer:leavingSpares:NHS:2027-28'));
});

// --- Audit --------------------------------------------------------------------------------------------------

test('Audit: a whole class behind is one finding of the Advance grades step, not a "behind" finding per device; a single stray device keeps its own', () => {
  const app = summer();
  const list = readyToAdvance(app, 2034, 12);
  // Below the batch size (N = 40 by default) every device keeps its own finding and the step adds none.
  const own = findings(app, 'behind').filter((f) => list.some((d) => d.serial === f.serial));
  assert.strictEqual(own.length, 12);
  assert.ok(!findings(app, 'summer').some((f) => f.id === 'summer:advanceGrades:NPS:2027-28'));
  // N lowered to 10: the 12 collapse into the step's finding.
  app.call('saveAuditFlags', [{ id: 'batchSchool', n: 10 }]);
  assert.strictEqual(findings(app, 'behind').filter((f) => list.some((d) => d.serial === f.serial)).length, 0);
  const step3 = findings(app, 'summer').find((f) => f.id === 'summer:advanceGrades:NPS:2027-28');
  assert.ok(step3, 'the step is one finding');
  assert.match(step3.text, /step 3 of 6/);
  assert.match(step3.text, /12 devices/);
  // One stray device (a fresh one, whose class stays at 1) still gets its own finding.
  const app2 = summer();
  const one = readyToAdvance(app2, 2034, 1);
  assert.strictEqual(findings(app2, 'behind').filter((f) => f.serial === one[0].serial).length, 1);
});

test('Audit: assigned-to-a-deactivated-account findings of the leaving classes collapse into the step; one stray device keeps its own', () => {
  const app = summer();
  const n = setPeople(app, (p) => p.role === 'student' && classOf(app, p.email) === 2027, { suspended: 'yes' });
  const leaver0 = findings(app, 'leaver');
  assert.ok(leaver0.length >= 20, 'one per device by default: ' + leaver0.length);
  app.call('saveAuditFlags', [{ id: 'batchSchool', n: 10 }]);
  const stray = findings(app, 'leaver');
  const dev = (serial) => app.rows('Devices').find((d) => d.serial === serial);
  const classOfSerial = (serial) => classOf(app, dev(serial).person);
  // Each school's step is its own finding (rule 86): NHS holds the graduates' devices, so NHS's list collapses; the one graduate's
  // device at NES and the one at NPS are lists of one, which stay below N and keep their own findings.
  assert.ok(stray.every((f) => classOfSerial(f.serial) > 2027 || dev(f.serial).school !== 'NHS'), 'only a device outside the leaving classes, or at a school whose list is short, keeps its own finding');
  assert.ok(stray.length >= 1, 'the one suspended class-of-2031 student');
  const s = findings(app, 'summer').find((f) => f.id === 'summer:leavingSpares:NHS:2027-28');
  assert.ok(s && /step 4 of 6/.test(s.text), s && s.text);
  const nhs = leaver0.filter((f) => dev(f.serial).school === 'NHS').length;
  assert.match(s.text, new RegExp(String(nhs) + ' devices'), 'the step names how many devices: ' + s.text);
  assert.ok(nhs >= 20);
  void n;
});

// --- ADR-0005 rule 47 and the superseded hand-off -------------------------------------------------------------

test('the tool creates no OU and deactivates no account: a Run makes only device reads, patches and moves in Google Admin', () => {
  const app = summer();
  withSpareOu(app, 'NHS', '/NHS/Students/Spares');
  readyToAdvance(app, 2034, 4);
  const ous = JSON.stringify(app.ctx.Services.gadmin().listOrgUnits({ orgUnitPath: '/', type: 'all' }));
  const calls = gadminCalls(app);
  assert.ok(run(app, 'advanceGrades', { school: 'NPS' }).value.ok);
  assert.ok(run(app, 'leavingSpares').value.ok);
  assert.deepStrictEqual([...new Set(calls)].filter((c) => !['getDevice', 'patchDevice', 'moveDevices'].includes(c)), []);
  assert.strictEqual(JSON.stringify(app.ctx.Services.gadmin().listOrgUnits({ orgUnitPath: '/', type: 'all' })), ous);
  assert.ok(!calls.includes('deprovisionDevice'));
});

test('step 5 no longer hands the graduated class to Bulk actions: it points to the leaving-classes step, and once that has run no device is left assigned', () => {
  const app = summer();
  const grad = step(app, 'graduatedClass');
  assert.ok(grad.rows.length > 0);
  assert.ok(!grad.expects.some((l) => /Bulk actions/.test(l)), grad.expects.join(' | '));
  assert.ok(grad.expects.some((l) => /become spares/i.test(l)), grad.expects.join(' | '));
  run(app, 'leavingSpares');
  const after = step(app, 'graduatedClass');
  assert.strictEqual(after.rows.length, 0, 'every device of the class is a spare now');
});

test('the Run is an admin\'s: a technician is refused and nothing changes', () => {
  const app = runCopies(makeApp({ as: TECH }));
  at(app, SEPT);
  const before = JSON.stringify(app.rows('Devices'));
  const r = run(app, 'leavingSpares');
  assert.ok(r.error, 'refused');
  assert.strictEqual(JSON.stringify(app.rows('Devices')), before);
});
