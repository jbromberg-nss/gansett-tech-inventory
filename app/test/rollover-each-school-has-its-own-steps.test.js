// Each school has its own summer rollover (ADR-0005 rule 86): one set of six steps per school, with its own state, Skip and Done;
// the two steps that write run for the chosen school only, each run its own transaction with its own Undo; a graduate's device
// becomes a spare at the school it was at; the leaving-class rule is written on its step; the school calendar is step 0 for
// every school. In the F1 fixtures the class of 2027 graduated at NHS (and an out-of-district graduate's device has no school in
// the record), the class of 2040 starts kindergarten at NES, and the class of 2035 can move from NES to NPS.
'use strict';

const assert = require('assert');
const { drainQueue } = require('../local/queue');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));
const SEPT = '2027-09-02';
const JULY = '2027-07-15';

function summer(today) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.ctx.now_ = () => new Date((today || SEPT) + 'T12:00:00Z');
  return app;
}
const state = (app, school) => app.call('summerState', school).value;
const step = (st, id) => st.steps.find((s) => s.id === id);
const choose = (app, id, choice, school) => app.call('summerStep', id, choice, school);
const run = (app, id, school, opts) => app.call('runSummerWrite', id, Object.assign({ school }, opts || {}));
const devices = (app) => { const m = {}; app.rows('Devices').forEach((d) => { m[d.serial] = d; }); return m; };
const classOf = (app, email) => app.ctx.Core.classYearFromEmail(email);
const setPeople = (app, pick, change) => {
  const S = app.ctx.Store;
  const rows = S.read('People').filter(pick);
  S.commit({ updates: rows.map((p) => ({ tab: 'People', row: p._row, record: Object.assign({}, p, typeof change === 'function' ? change(p) : change) })) });
  return rows.length;
};

test('the page asks for one school at a time: a button per school with its open steps, the first school when none is named, an error for one that holds no classes', () => {
  const app = summer();
  const first = state(app);
  assert.strictEqual(first.school, 'NES', 'the first school');
  assert.deepStrictEqual(plain(first.schools.map((s) => s.code)), ['NES', 'NPS', 'NHS', 'OOD'], 'the schools that hold classes, and OOD: it holds none, but a graduate\'s device sits there (review 4)');
  assert.ok(first.schools.every((s) => s.name && Number.isInteger(s.open)));
  assert.deepStrictEqual(plain(first.schools.map((s) => [s.code, s.open])), [['NES', 0], ['NPS', 0], ['NHS', 3], ['OOD', 1]], 'open = not true now and not skipped, per school');
  assert.deepStrictEqual(plain(state(app, 'NHS').steps.map((s) => s.id)), ['incoming', 'movedUp', 'advanceGrades', 'leavingSpares', 'graduatedClass', 'graduatedAccounts']);
  assert.strictEqual(state(app, 'nhs').school, 'NHS', 'a code in any case');
  assert.deepStrictEqual(plain(state(app, 'OOD').steps.map((s) => s.id)), ['advanceGrades', 'leavingSpares'], 'a school with no classes has the two steps that write');
  assert.match(app.call('summerState', 'CO').error, /^That is not a school with classes\. Pick one of NES, NPS, NHS/);
  assert.match(app.call('summerState', 'XYZ').error, /not a school with classes/);
  // Every school's `open` is that school's own count.
  const nhs = state(app, 'NHS');
  assert.strictEqual(nhs.open, nhs.schools.find((s) => s.code === 'NHS').open);
});

test('each school sees its own steps: the incoming class at the school it starts at, a class moving up at both schools, graduates at their school', () => {
  const app = summer();
  const n = setPeople(app, (p) => p.role === 'student' && p.orgUnit === '/NES/Students/2035', { school: 'NPS' });
  assert.ok(n >= 10);
  const nes = state(app, 'NES'), nps = state(app, 'NPS'), nhs = state(app, 'NHS');
  // 1: only the school the class of 2040 starts at has an OU to make; the others say so.
  assert.match(step(nes, 'incoming').expects[0], /class of 2040 .*\/NES\/Students\/2040/);
  assert.deepStrictEqual([step(nps, 'incoming').ok, step(nps, 'incoming').rows.length], [true, 0]);
  assert.match(step(nps, 'incoming').expects[0], /^No class starts kindergarten at NPS this year \(the class of 2040 starts at NES\)/);
  // 2: the class of 2035 left NES and joined NPS: a step of both, and of no other school.
  assert.deepStrictEqual([step(nes, 'movedUp').ok, step(nps, 'movedUp').ok, step(nhs, 'movedUp').ok], [false, false, true]);
  assert.deepStrictEqual(plain(step(nes, 'movedUp').rows.map((r) => r.classYear)), [2035]);
  assert.deepStrictEqual(plain(step(nps, 'movedUp').rows.map((r) => r.classYear)), [2035]);
  assert.deepStrictEqual(plain(step(nhs, 'movedUp').rows), []);
  // 5 and 6: the class of 2027's OU, devices and accounts are at NHS; NES and NPS have nothing to clear.
  assert.deepStrictEqual(plain(step(nhs, 'graduatedClass').ous.map((o) => o.path)), ['/NHS/Students/2027']);
  assert.deepStrictEqual(plain(step(nes, 'graduatedClass').ous), []);
  assert.deepStrictEqual([step(nes, 'graduatedClass').ok, step(nps, 'graduatedClass').ok], [true, true]);
  assert.ok(step(nhs, 'graduatedClass').rows.length >= 30);
  assert.ok(step(nhs, 'graduatedAccounts').rows.length >= 30 && step(nhs, 'graduatedAccounts').rows.every((r) => r.school === 'NHS'));
  assert.deepStrictEqual([step(nes, 'graduatedAccounts').ok, step(nps, 'graduatedAccounts').ok], [true, true]);
  // The rows of the schools, summed, are the district's rows that have a school; the ones with none are named apart.
  ['graduatedClass', 'leavingSpares'].forEach((id) => {
    const all = new Set();
    [nes, nps, nhs].forEach((st) => step(st, id).rows.forEach((r) => all.add(r.serial)));
    const district = app.ctx.Rollover.checks(app.ctx.Rollover.data_(2028, app.rows('OU_Copy').map((r) => r.path), app.rows('People'), app.rows('Devices'), app.rows('GAdmin_Copy'), [], '2027-09-02', app.rows('Former_People'), ''))
      .find((s) => s.id === id).rows;
    assert.strictEqual(all.size, district.filter((r) => ['NES', 'NPS', 'NHS'].includes(r.school)).length, id);
    const ood = new Set(step(state(app, 'OOD'), 'leavingSpares').rows.map((r) => r.serial));
    assert.strictEqual(all.size + district.filter((r) => r.school === 'OOD' && ood.has(r.serial)).length + nhs.noSchool.length, district.length, id + ': none is lost (the out-of-district device is in OOD\'s own leaving step)');
  });
});

test('the leaving-class rule is written on step 4 at every school, even when its list is empty', () => {
  const app = summer();
  ['NES', 'NPS', 'NHS'].forEach((code) => {
    const s = step(state(app, code), 'leavingSpares');
    assert.match(s.rule, /half or more of a class year’s devices sit at a different school than its students’ OU says/, code);
    assert.strictEqual(s.rule, app.ctx.Rollover.LEAVING_RULE);
    assert.ok(!s.expects.some((e) => /half or more/.test(e)), 'the rule is its own line, not part of what the Audit quotes');
  });
  assert.ok(!step(state(app), 'advanceGrades').rule, 'only the step that applies it');
  // Empty list (July: nothing has changed): the rule is still there.
  const bare = summer(JULY);
  setPeople(bare, () => true, {});
  assert.match(step(state(bare, 'NPS'), 'leavingSpares').rule, /half or more/);
});

test('Done, by hand and Skip are kept per school: a choice at NHS is not a choice at NES; the tab has a School column; one Log line says which school', () => {
  const app = summer();
  assert.strictEqual(app.ctx.Schema.tabs.Summer_Steps.slice(-1)[0], 'School');
  assert.ok(choose(app, 'graduatedClass', 'skip', 'NHS').value.ok);
  assert.ok(choose(app, 'graduatedClass', 'hand', 'NES').value.ok);
  assert.deepStrictEqual(plain(app.rows('Summer_Steps').map((r) => [r.schoolYear, r.step, r.school, r.state])), [['2027-28', 'graduatedClass', 'NHS', 'skip'], ['2027-28', 'graduatedClass', 'NES', 'hand']]);
  assert.strictEqual(step(state(app, 'NHS'), 'graduatedClass').choice.state, 'skip');
  assert.strictEqual(step(state(app, 'NES'), 'graduatedClass').choice.state, 'hand');
  assert.strictEqual(step(state(app, 'NPS'), 'graduatedClass').choice, null);
  const log = app.rows('Log').filter((l) => l.action === 'Summer checklist');
  assert.deepStrictEqual(plain(log.map((l) => l['new'])), ['Graduated class is cleared (2027-28, NHS): Skip this year', 'Graduated class is cleared (2027-28, NES): I’ll handle this by hand']);
  assert.match(choose(app, 'graduatedClass', 'done', 'NHS').value.message, /^Not done yet at NHS: /);
  // Clearing one school's choice leaves the others' alone.
  assert.ok(choose(app, 'graduatedClass', '', 'NHS').value.ok);
  assert.deepStrictEqual(plain(app.rows('Summer_Steps').map((r) => [r.step, r.school, r.state])), [['graduatedClass', 'NES', 'hand']]);
  // Without a school the six steps refuse; the message names the schools.
  assert.match(choose(app, 'graduatedClass', 'skip').error, /Pick the school this is for \(NES, NPS, NHS\)/);
  assert.match(choose(app, 'graduatedClass', 'skip', 'CO').error, /not a school with classes/);
  assert.strictEqual(app.rows('Summer_Steps').length, 1);
});

test('Done is confirmed against the school: true at one school, not yet at another', () => {
  const app = summer();
  // Step 1 is true at every school (the OU for the class of 2040 exists, and the others have none to make): Done sticks at both.
  assert.ok(choose(app, 'incoming', 'done', 'NES').value.ok);
  assert.ok(choose(app, 'incoming', 'done', 'NPS').value.ok);
  // Step 5 is not true at NHS (the class of 2027 graduated there) but is at NES: Done is refused at one and sticks at the other.
  const a = choose(app, 'graduatedClass', 'done', 'NHS').value, b = choose(app, 'graduatedClass', 'done', 'NES').value;
  assert.deepStrictEqual([a.ok, b.ok], [false, true]);
  assert.match(a.message, /Not done yet at NHS: .*\/NHS\/Students\/2027/);
  assert.match(b.message, /^Confirmed: .* is true now at NES\.$/);
  assert.strictEqual(a.state.school, 'NHS');
  assert.strictEqual(b.state.school, 'NES');
  assert.deepStrictEqual(plain(app.rows('Summer_Steps').map((r) => [r.step, r.school, r.state])), [['incoming', 'NES', 'done'], ['incoming', 'NPS', 'done'], ['graduatedClass', 'NES', 'done']]);
});

test('step 0, the school calendar, belongs to no school: the same at every school, one choice, any technician may make it', () => {
  const app = summer();
  const a = state(app, 'NES').calendar, b = state(app, 'NHS').calendar;
  assert.deepStrictEqual(plain(a), plain(b));
  assert.strictEqual(a.id, 'calendar');
  assert.ok(app.call('calendarStep', 'skip').value, 'a technician or an admin');
  assert.strictEqual(app.rows('Summer_Steps').length, 1);
  assert.strictEqual(app.rows('Summer_Steps')[0].school, '', 'no school');
  assert.strictEqual(state(app, 'NPS').calendar.choice.state, 'skip');
  assert.strictEqual(state(app, 'NHS').calendar.choice.state, 'skip');
  assert.ok(state(app, 'NHS').steps.every((s) => s.id !== 'calendar'));
  // An admin may choose it from the wizard too; the school there is ignored.
  assert.ok(choose(app, 'calendar', '', 'NHS').value.ok);
  assert.strictEqual(app.rows('Summer_Steps').length, 0);
  assert.strictEqual(app.as(TECH).call('calendarStep', 'skip').value.state.step.choice.tech, TECH);
});

test('an older Summer_Steps tab with no School column still reads, and the first write widens it', () => {
  const app = summer();
  const sh = app.gas.book.getSheetByName('Summer_Steps');
  const n = app.ctx.Schema.tabs.Summer_Steps.length - 1;
  sh.rows = sh.rows.map((r) => r.slice(0, n));
  sh.maxCols = n;
  assert.deepStrictEqual(plain(app.rows('Summer_Steps')), []);
  assert.ok(choose(app, 'graduatedClass', 'hand', 'NHS').value.ok);
  assert.strictEqual(sh.rows[0].join('|'), app.ctx.Schema.tabs.Summer_Steps.join('|'), 'the header is whole again');
  assert.strictEqual(app.rows('Summer_Steps')[0].school, 'NHS');
});

test('Audit: each school\'s open step is its own finding, and Skip at one school hides only that school\'s', () => {
  const app = summer();
  const list = () => app.call('auditList', '').value.findings.filter((f) => f.check === 'summer');
  const ids = () => list().map((f) => f.id).sort();
  assert.deepStrictEqual(ids(), ['summer:graduatedAccounts:NHS:2027-28', 'summer:graduatedClass:NHS:2027-28']);
  assert.deepStrictEqual(plain(list().map((f) => [f.id, f.school]).sort()), plain(ids().map((i) => [i, i.split(':')[2]])));
  // Skipping a step at a school that has nothing open changes nothing; at NHS it hides only that step.
  assert.ok(choose(app, 'graduatedClass', 'skip', 'NES').value.ok);
  assert.deepStrictEqual(ids(), ['summer:graduatedAccounts:NHS:2027-28', 'summer:graduatedClass:NHS:2027-28']);
  assert.ok(choose(app, 'graduatedAccounts', 'skip', 'NHS').value.ok);
  assert.deepStrictEqual(ids(), ['summer:graduatedClass:NHS:2027-28']);
  assert.match(list()[0].text, /^Summer checklist for NHS, step 5 of 6/);
  // A move that makes NPS open (the class of 2035 joins it) is NPS's finding too, not only NES's.
  setPeople(app, (p) => p.role === 'student' && p.orgUnit === '/NES/Students/2035', { school: 'NPS' });
  assert.deepStrictEqual(ids(), ['summer:graduatedClass:NHS:2027-28', 'summer:movedUp:NES:2027-28', 'summer:movedUp:NPS:2027-28']);
});

// A graduate's device that sits at NES in the record (their OU says NHS), so NES has a device of its own to hand back.
function oneGraduateAtNes(app) {
  const who = app.rows('People').find((p) => p.role === 'student' && classOf(app, p.email) === 2027 && p.school === 'NHS' && app.rows('Devices').some((d) => d.person === p.email && d.school === 'NHS'));
  const mine = app.ctx.Store.read('Devices').find((d) => d.person === who.email);
  app.ctx.Store.commit({ updates: [{ tab: 'Devices', row: mine._row, record: Object.assign({}, mine, { school: 'NES' }) }] });
  return mine.serial;
}

test('Run changes the chosen school only: NHS\'s graduates become NHS spares, and the graduate\'s device at NES waits for NES\'s own run', () => {
  const app = summer();
  const atNes = oneGraduateAtNes(app);
  const was = devices(app);
  const nhs = step(state(app, 'NHS'), 'leavingSpares').rows;
  const nes = step(state(app, 'NES'), 'leavingSpares').rows;
  assert.ok(nhs.length >= 30 && !nhs.some((r) => r.serial === atNes));
  assert.deepStrictEqual(plain(nes.map((r) => [r.serial, r.school])), [[atNes, 'NES']]);
  const r = run(app, 'leavingSpares', 'NHS').value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.done, nhs.length);
  const after = devices(app);
  nhs.forEach((row) => assert.deepStrictEqual([after[row.serial].role, after[row.serial].school, after[row.serial].person], ['spare', was[row.serial].school, ''], row.serial));
  assert.deepStrictEqual([after[atNes].role, after[atNes].person], ['assigned', was[atNes].person], 'NES\'s device is untouched by the NHS run');
  assert.strictEqual(step(state(app, 'NHS'), 'leavingSpares').rows.length, 0);
  assert.strictEqual(step(state(app, 'NES'), 'leavingSpares').rows.length, 1, 'still listed at NES');
  // NES's own run: its graduate's device becomes a spare at NES, the school it was at.
  const r2 = run(app, 'leavingSpares', 'NES').value;
  assert.ok(r2.ok, r2.message);
  const d = devices(app)[atNes];
  assert.deepStrictEqual([d.role, d.school, d.person], ['spare', 'NES', '']);
  assert.strictEqual(app.ctx.Services.gadmin().getDevice(atNes).annotatedUser, 'Spare from Class of 2027');
});

test('each school\'s run is its own transaction with its own Undo, and the Log names the school', () => {
  const app = summer();
  const atNes = oneGraduateAtNes(app);
  const a = run(app, 'leavingSpares', 'NHS').value, b = run(app, 'leavingSpares', 'NES').value;
  assert.ok(a.txId && b.txId && a.txId !== b.txId, 'two runs, two transactions');
  const actions = plain([...new Set(app.rows('Log').filter((l) => /^Summer: /.test(l.action)).map((l) => l.action))]);
  assert.ok(actions.includes('Summer: Devices of the leaving classes become spares, NHS'), actions.join(' | '));
  assert.ok(actions.includes('Summer: Devices of the leaving classes become spares, NES'), actions.join(' | '));
  const nhsSerial = app.rows('Log').find((l) => l.txId === a.txId && l.system === 'Record' && l.field === 'person').serial;
  assert.strictEqual(app.rows('Log').find((l) => l.txId === b.txId && l.system === 'Record' && l.field === 'person').serial, atNes);
  drainQueue(app); // a run of more than 25 devices leaves its Google Admin writes to the Waiting queue's job; Undo waits for them (T75)
  // Undo the NHS run: NHS's devices go back to their students, NES's stays a spare.
  const u = app.call('undoTransaction', a.txId).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(devices(app)[nhsSerial].role, 'assigned');
  assert.strictEqual(devices(app)[atNes].role, 'spare');
  // The list at NHS is back; the one at NES is not.
  assert.ok(step(state(app, 'NHS'), 'leavingSpares').rows.length >= 30);
  assert.strictEqual(step(state(app, 'NES'), 'leavingSpares').rows.length, 0);
});

test('Advance grades runs for the chosen school only: NPS\'s class is written, NES\'s is not', () => {
  const app = summer();
  const by = {}; app.rows('People').forEach((p) => { by[p.email] = p; });
  const ofClass = (year, school) => app.rows('Devices').filter((d) => d.role === 'assigned' && d.school === school && by[d.person] && by[d.person].role === 'student' && classOf(app, d.person) === year).slice(0, 5);
  const nps = ofClass(2034, 'NPS'), nes = ofClass(2036, 'NES');
  assert.ok(nps.length === 5 && nes.length === 5);
  nps.concat(nes).forEach((d) => assert.ok(app.call('resyncDevice', d.serial).value.ok, d.serial));
  setPeople(app, (p) => p.role === 'student' && [2034, 2036].includes(classOf(app, p.email)), (p) => ({ grade: String(Number(p.grade) + 1) }));
  assert.deepStrictEqual(plain(step(state(app, 'NPS'), 'advanceGrades').rows.map((r) => r.serial).sort()), nps.map((d) => d.serial).sort());
  assert.deepStrictEqual(plain(step(state(app, 'NES'), 'advanceGrades').rows.map((r) => r.serial).sort()), nes.map((d) => d.serial).sort());
  assert.strictEqual(step(state(app, 'NHS'), 'advanceGrades').ok, true);
  const before = nes.map((d) => app.ctx.Services.gadmin().getDevice(d.serial).annotatedLocation);
  const r = run(app, 'advanceGrades', 'NPS').value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.done, 5);
  assert.deepStrictEqual(plain(nes.map((d) => app.ctx.Services.gadmin().getDevice(d.serial).annotatedLocation)), before, 'NES waits for its own run');
  assert.strictEqual(step(state(app, 'NPS'), 'advanceGrades').ok, true);
  assert.strictEqual(step(state(app, 'NES'), 'advanceGrades').ok, false);
  assert.ok(app.rows('Log').some((l) => l.action === 'Summer: Advance grades, NPS'));
  // Its Undo is for that run: the NPS text goes back, nothing at NES moves.
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(step(state(app, 'NPS'), 'advanceGrades').ok, false, 'the old grade is back, so the step lists them again');
});

test('a run needs a school, one that holds classes; the quiet window still holds every school back', () => {
  const app = summer();
  assert.match(app.call('runSummerWrite', 'leavingSpares', {}).error, /Pick the school this is for \(NES, NPS, NHS\)/);
  assert.match(app.call('runSummerWrite', 'leavingSpares').error, /Pick the school this is for/);
  assert.match(run(app, 'leavingSpares', 'CO').error, /^That is not a school with classes/);
  assert.match(run(app, 'graduatedClass', 'NHS').error, /not a step the tool runs/);
  const before = JSON.stringify(app.rows('Devices'));
  const july = summer(JULY);
  assert.match(run(july, 'leavingSpares', 'NHS').error, /quiet window/i);
  assert.strictEqual(JSON.stringify(app.rows('Devices')), before);
});

test('a device whose school holds no classes (OOD) is in that school\'s own leaving step: never listed at another school, left alone by their runs, run by its own', () => {
  const app = summer();
  assert.deepStrictEqual(plain(state(app, 'NES').noSchool), [], 'it has a school, so it is not named apart (review 4)');
  const ood = step(state(app, 'OOD'), 'leavingSpares');
  assert.strictEqual(ood.rows.length, 1, 'the F1 out-of-district graduate\'s device sits at OOD');
  const x = ood.rows[0].serial;
  ['NES', 'NPS', 'NHS'].forEach((code) => assert.ok(!step(state(app, code), 'leavingSpares').rows.some((r) => r.serial === x), code));
  const r = run(app, 'leavingSpares', 'NHS').value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(devices(app)[x].role, 'assigned', 'NHS\'s run left it alone');
  const o = run(app, 'leavingSpares', 'OOD').value;
  assert.ok(o.ok, o.message);
  assert.strictEqual(devices(app)[x].role, 'spare', 'OOD\'s own run made it a spare');
});

// The save never leaves a device without a school (rule 6), so this row is one someone blanked in the Sheet by hand. The rollover still
// protects against it: it is named apart, never listed or run, until Fill in gives it a school.
test('a device someone blanked the school of by hand belongs to no school\'s rollover: named apart as having no school, never listed or run, and it joins its school once filled in', () => {
  const app = summer();
  const victim = step(state(app, 'NHS'), 'leavingSpares').rows[0].serial;
  const had = devices(app)[victim].school;
  app.byHand('Devices', victim, { school: '' });
  const none = state(app, 'NES').noSchool.filter((x) => x.serial === victim);
  assert.deepStrictEqual(plain(none), [{ serial: victim, name: none[0].name, classYear: 2027, step: 'leavingSpares', school: '', why: 'no school in the record, so no school’s rollover lists it' }]);
  assert.deepStrictEqual(plain(state(app, 'NHS').noSchool), plain(state(app, 'NPS').noSchool), 'the same list on every school\'s page');
  ['NES', 'NPS', 'NHS'].forEach((code) => assert.ok(!step(state(app, code), 'leavingSpares').rows.some((r) => r.serial === victim), code));
  const r = run(app, 'leavingSpares', 'NHS').value;
  assert.ok(r.ok, r.message);
  assert.strictEqual(devices(app)[victim].role, 'assigned', 'left alone: a spare belongs to a school');
  assert.strictEqual(devices(app)[victim].school, '', 'and its school was not guessed');
  const fill = app.call('fillDevice', victim, { school: had }, {}).value;
  assert.ok(fill.ok, JSON.stringify(fill));
  assert.ok(!state(app, 'NHS').noSchool.some((x) => x.serial === victim));
  assert.ok(step(state(app, 'NHS'), 'leavingSpares').rows.some((x) => x.serial === victim), 'it is that school\'s device again');
});

test('only admins read the wizard, choose a step or run a school; a technician is refused each', () => {
  const app = summer();
  app.as(TECH);
  assert.match(app.call('summerState', 'NHS').error, /Only admins/);
  assert.match(choose(app, 'incoming', 'done', 'NHS').error, /Only admins/);
  assert.match(run(app, 'leavingSpares', 'NHS').error, /Only admins/);
});
