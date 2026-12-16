// Management → Bulk actions (T29): preview, one transaction, one Undo.
'use strict';

const assert = require('assert');
const { makeApp } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';

function pick(app) {
  const devs = app.rows('Devices').filter((d) => d.school === 'NPS');
  return { assigned: devs.filter((d) => d.role === 'assigned' && d.person).slice(0, 3), spare: devs.find((d) => d.role === 'spare') };
}

test('unassign many: preview says what changes; the run is one transaction; one Undo restores all', () => {
  const app = makeApp({ as: ADMIN });
  const { assigned, spare } = pick(app);
  const text = 'Serial\n' + assigned.map((d) => d.serial.toLowerCase()).join(', ') + '\n' + spare.serial + '\nNOTASERIAL1\n' + assigned[0].serial;
  const p = app.call('previewBulk', 'unassign', '', text).value;
  assert.ok(p.ok, p.message);
  assert.deepStrictEqual([p.counts.change, p.counts.same, p.counts.problem], [3, 1, 1]);
  const r = app.call('runBulk', 'unassign', '', text).value;
  assert.ok(r.ok, r.message);
  const now = Object.fromEntries(app.rows('Devices').map((d) => [d.serial, d]));
  assigned.forEach((d) => { assert.strictEqual(now[d.serial].person, ''); assert.strictEqual(now[d.serial].role, 'spare'); });
  assert.strictEqual(new Set(app.rows('Log').filter((l) => l.txId === r.txId).map((l) => l.serial)).size, 3);
  assert.ok(app.call('undoTransaction', r.txId).value.ok);
  const back = Object.fromEntries(app.rows('Devices').map((d) => [d.serial, d]));
  assigned.forEach((d) => assert.strictEqual(back[d.serial].person, d.person));
});

test('role, school and room; numbers given out in order; delete needs a reason and archives', () => {
  const app = makeApp({ as: ADMIN });
  const spares = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'spare').slice(0, 2);
  const text = spares.map((d) => d.serial).join(' ');
  const p = app.call('previewBulk', 'role', 'library loaner', text).value;
  const nums = p.rows.map((r) => /number (L\d+)/.exec(r.text)[1]);
  assert.notStrictEqual(nums[0], nums[1]);
  assert.ok(app.call('runBulk', 'role', 'library loaner', text).value.ok);
  assert.ok(app.call('runBulk', 'room', '114', text).value.ok);
  assert.strictEqual(app.rows('Devices').find((d) => d.serial === spares[0].serial).room, '114');
  assert.match(app.call('previewBulk', 'school', 'Mars', text).error, /Pick a school/);
  assert.match(app.call('previewBulk', 'delete', '', text).error, /Say why/);
  const del = app.call('runBulk', 'delete', 'e-waste pickup', text).value;
  assert.ok(del.ok, del.message);
  assert.strictEqual(app.rows('Deleted_Devices').filter((a) => spares.some((s) => s.serial === a.serial)).length, 2);
  assert.match(app.rows('Deleted_Devices').find((a) => a.serial === spares[0].serial).reason, /^bulk: e-waste pickup$/);
});

test('a batch that looks like the year rollover gets a hint pointing at Rollover, and still runs', () => {
  const app = makeApp({ as: ADMIN });
  const people = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  const students = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned' && people[d.person] && people[d.person].role === 'student' && people[d.person].school === 'NPS');
  assert.ok(students.length >= 6, 'enough NPS students in the fixtures');
  const moved = students.slice(0, 6);
  moved.forEach((d) => {
    const p = app.ctx.Store.read('People').find((x) => x.email === d.person);
    app.ctx.Store.commit({ updates: [{ tab: 'People', row: p._row, record: Object.assign({}, p, { school: 'NHS' }) }] });
  });
  const text = moved.map((d) => d.serial).join(', ');
  const p = app.call('previewBulk', 'school', 'NHS', text).value;
  assert.ok(p.ok, p.message);
  assert.match(p.hint, /^6 of these 6 devices are ones Rollover would change/);
  assert.match(p.hint, /Management → Rollover/);
  assert.match(p.hint, /You can still run this/);
  // A hint only: the run goes ahead.
  assert.ok(app.call('runBulk', 'school', 'NHS', text).value.ok);
  // Room changes are never rollover-like; a short unrelated list gets no hint.
  assert.strictEqual(app.call('previewBulk', 'room', '114', text).value.hint, '');
  const few = students.slice(6, 8).map((d) => d.serial).join(', ');
  assert.strictEqual(app.call('previewBulk', 'unassign', '', few).value.hint, '');
  // Size alone: 50 devices unassigned at once looks like the summer run, whoever they are.
  const big = app.rows('Devices').filter((d) => d.person).slice(0, 60);
  if (big.length >= 50) assert.match(app.call('previewBulk', 'unassign', '', big.map((d) => d.serial).join(', ')).value.hint, /looks like the summer rollover/);
});

test('technicians may not run bulk actions; a run of over 300 serials is refused (the preview takes any size, T44)', () => {
  const app = makeApp({ as: 'astella@nssk12.org' });
  assert.match(app.call('previewBulk', 'unassign', '', 'FXVM0SD').error, /Only admins/);
  app.as(ADMIN);
  const many = Array.from({ length: 301 }, (_, i) => 'ZZ' + String(i).padStart(4, '0')).join(' ');
  assert.match(app.call('runBulk', 'unassign', '', many).value.message, /At most 300/);
  assert.strictEqual(app.call('previewBulk', 'unassign', '', many).value.counts.problem, 301, 'preview takes any size');
});

test('bulk: write the record to Google Admin (T29 bulk annotate): preview per device, at most 100, no record change', () => {
  const app = require('../local/app').runCopies(makeApp({ as: ADMIN }));
  const nes = app.rows('Devices').filter((d) => d.school === 'NES' && d.role === 'assigned').slice(0, 5).map((d) => d.serial);
  const text = nes.concat(['NOPE1234']).join('\n');
  const p = app.call('previewBulk', 'gadmin', '', text).value;
  assert.ok(p.ok, JSON.stringify(p));
  assert.strictEqual(p.rows.find((r) => r.serial === 'NOPE1234').status, 'problem');
  assert.ok(p.counts.change >= 1, JSON.stringify(p.rows));
  assert.match(p.rows.find((r) => r.status === 'change').text, /^Write (annotated user|location|Asset ID|OU)/);
  const before = JSON.stringify(app.rows('Devices'));
  const r = app.call('runBulk', 'gadmin', '', text).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(JSON.stringify(app.rows('Devices')), before, 'the record does not change');
  const again = app.call('previewBulk', 'gadmin', '', text).value;
  assert.strictEqual(again.counts.change, 0, JSON.stringify(again.rows));
  assert.match(app.call('runBulk', 'gadmin', '', text).value.message, /Nothing to write/);
  const many = new Array(101).fill(0).map((x, i) => 'SER' + (1000 + i)).join(' ');
  assert.match(app.call('runBulk', 'gadmin', '', many).value.message, /At most 100 devices a run for Google Admin writes/);
});

// ---- T44: the selection step ------------------------------------------------

const GRADE_KEYS = ['K'].concat(Array.from({ length: 12 }, (_, i) => String(i + 1)), ['T']).map((g) => 'grade:' + g);

function studentTag(app, email) {
  // Independent of Core: what the People tab says about this student.
  const p = app.rows('People').find((x) => x.email === email);
  if (!p || p.role !== 'student') return null;
  if (p.transition === 'yes') return 'T';
  const g = String(p.grade).toUpperCase();
  return g === '0' ? 'K' : /^(K|[1-9]|1[0-2])$/.test(g) ? g : '';
}

test('selection buttons: each grade K to 12 and Transition, each school, each role within its own school, with counts', () => {
  const app = makeApp({ as: ADMIN });
  const g = app.call('selectionGroups').value;
  const devs = app.rows('Devices');
  assert.deepStrictEqual(g.grades.map((x) => x.key), GRADE_KEYS);
  assert.strictEqual(g.grades[GRADE_KEYS.length - 1].label, 'Transition');
  g.grades.forEach((x) => {
    const want = devs.filter((d) => d.role === 'assigned' && studentTag(app, d.person) === x.key.slice(6)).length;
    assert.strictEqual(x.count, want, x.key);
  });
  assert.ok(g.grades.find((x) => x.key === 'grade:T').count > 0, 'the fixtures have Transition Academy students');
  const bySchool = {};
  devs.filter((d) => d.school).forEach((d) => { bySchool[d.school] = (bySchool[d.school] || 0) + 1; });
  assert.deepStrictEqual(g.schools.map((x) => [x.key, x.count]).sort(), Object.keys(bySchool).map((s) => ['school:' + s, bySchool[s]]).sort());
  const byRole = {};
  devs.filter((d) => d.school).forEach((d) => { const k = d.school + '|' + d.role; byRole[k] = (byRole[k] || 0) + 1; });
  assert.deepStrictEqual(g.roles.map((x) => [x.key, x.school, x.role, x.count]).sort(),
    Object.keys(byRole).map((k) => { const [s, r] = k.split('|'); return ['role:' + s + ':' + r, s, r, byRole[k]]; }).sort());
  assert.ok(!g.roles.some((x) => x.count === 0), 'no button for a role a school has no devices in');
  const noGrade = devs.filter((d) => d.role === 'assigned' && studentTag(app, d.person) === '').length;
  assert.strictEqual(g.ungraded, noGrade);
});

test('a group adds its devices: a grade only devices assigned to students in that grade; a school and a role within it by place', () => {
  const app = makeApp({ as: ADMIN });
  const devs = app.rows('Devices');
  const sel = (key) => app.call('selectionDevices', key).value.serials.slice().sort();
  const grade8 = devs.filter((d) => d.role === 'assigned' && studentTag(app, d.person) === '8').map((d) => d.serial).sort();
  assert.ok(grade8.length > 10);
  assert.deepStrictEqual(sel('grade:8'), grade8);
  const trans = devs.filter((d) => d.role === 'assigned' && studentTag(app, d.person) === 'T').map((d) => d.serial).sort();
  assert.deepStrictEqual(sel('grade:T'), trans);
  assert.ok(!sel('grade:12').some((s) => trans.includes(s)), 'a Transition student is not in grade 12');
  assert.deepStrictEqual(sel('school:NHS'), devs.filter((d) => d.school === 'NHS').map((d) => d.serial).sort());
  const spares = devs.filter((d) => d.school === 'NPS' && d.role === 'spare').map((d) => d.serial).sort();
  assert.ok(spares.length > 0);
  assert.deepStrictEqual(sel('role:NPS:spare'), spares);
  assert.ok(!sel('grade:8').some((s) => spares.includes(s)), 'a grade never pulls in spares');
  const staffDevs = devs.filter((d) => d.role === 'assigned' && app.rows('People').some((p) => p.email === d.person && p.role === 'staff')).map((d) => d.serial);
  assert.ok(staffDevs.length > 0 && !GRADE_KEYS.some((k) => sel(k).some((s) => staffDevs.includes(s))), 'a grade never pulls in staff devices');
  assert.match(app.call('selectionDevices', 'grade:99').error, /Unknown group/);
  assert.match(app.call('selectionDevices', 'role:NPS:toaster').error, /Unknown group/);
});

test('only admins build a selection', () => {
  const tech = makeApp({ as: 'astella@nssk12.org' });
  assert.match(tech.call('selectionGroups').error, /Only admins/);
  assert.match(tech.call('selectionDevices', 'grade:8').error, /Only admins/);
});

test('preview covers a selection of any size and says how many go in a run; one run still takes at most 300', () => {
  const app = makeApp({ as: ADMIN });
  const nps = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned').map((d) => d.serial);
  assert.ok(nps.length > 300, 'the fixtures have more than one run of NPS devices');
  const text = nps.join('\n');
  const p = app.call('previewBulk', 'room', '201', text).value;
  assert.ok(p.ok, p.message);
  assert.strictEqual(p.perRun, 300);
  assert.strictEqual(p.counts.change, nps.length);
  assert.strictEqual(app.call('previewBulk', 'gadmin', '', nps.slice(0, 150).join('\n')).value.perRun, 100, 'Google Admin writes go 100 a run');
  const r = app.call('runBulk', 'room', '201', text).value;
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /At most 300/);
  assert.strictEqual(app.rows('Devices').filter((d) => d.room === '201').length, 0, 'nothing was written');
});

test('a selection run in parts: each part is its own transaction named "run n of m", with its own Undo', () => {
  const app = makeApp({ as: ADMIN });
  const nps = app.rows('Devices').filter((d) => d.school === 'NPS' && d.role === 'assigned').map((d) => d.serial);
  const r1 = app.call('runBulk', 'room', '201', nps.slice(0, 300).join('\n'), { part: 1, of: 2 }).value;
  const r2 = app.call('runBulk', 'room', '201', nps.slice(300).join('\n'), { part: 2, of: 2 }).value;
  assert.ok(r1.ok && r2.ok, r1.message || r2.message);
  assert.notStrictEqual(r1.txId, r2.txId);
  const act = (tx) => [...new Set(app.rows('Log').filter((l) => l.txId === tx).map((l) => l.action))];
  assert.deepStrictEqual(act(r1.txId), ['Bulk: Change room to 201 (run 1 of 2)']);
  assert.deepStrictEqual(act(r2.txId), ['Bulk: Change room to 201 (run 2 of 2)']);
  assert.strictEqual(app.rows('Devices').filter((d) => d.room === '201').length, nps.length);
  assert.ok(app.call('undoTransaction', r2.txId).value.ok);
  assert.strictEqual(app.rows('Devices').filter((d) => d.room === '201').length, 300, 'only the second part went back');
});
