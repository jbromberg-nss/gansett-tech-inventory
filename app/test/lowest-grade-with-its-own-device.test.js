// ADR-0005 rule 74 (jbromberg, 2026-12-22): every grade gets a device except the grades below a school's "lowest grade with its own
// device" (NES: 3; blank means every grade). The setting is on Management → Schools, one per school, in a Schools column at the end of
// the tab, and "Student has no assigned device" waits for it.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.people = () => app.rows('People');
  app.findings = () => app.call('auditList', '').value.findings.filter((f) => f.check === 'nodevice');
  return app;
}
// a student signs in on many days on someone else's device: the evidence "Student has no assigned device" waits for
function signIns(app, email, days) {
  const S = app.ctx.Store;
  const dev = app.rows('Devices').find((d) => d.person && d.person !== email && d.role === 'assigned');
  const rows = [];
  for (let i = 1; i <= days; i++) {
    const date = new Date(app.ctx.now_().getTime() - i * 86400000).toISOString().slice(0, 10);
    rows.push({ tab: 'Usage', record: { key: dev.serial + ' ' + date + ' ' + email, serial: dev.serial, date, user: email, minutes: 90 } });
  }
  S.withLock(() => S.commit({ appends: rows }));
}
// one student with no device in each of grades K, 2, 3 at NES (the fixtures hold K to 4; grades 3 and 4 have devices, so take one away)
function nesStudent(app, grade) {
  const p = app.people().find((x) => x.school === 'NES' && x.role === 'student' && String(x.grade) === String(grade));
  const d = app.ctx.Store.read('Devices').find((x) => x.person === p.email);
  if (d) app.ctx.Store.commit({ updates: [{ tab: 'Devices', row: d._row, record: Object.assign({}, d, { person: '', role: 'spare' }) }] });
  return p;
}

test('the sample NES starts at grade 3 and every other school blank; the Schools tab has its own column, last', () => {
  const app = makeApp({ as: ADMIN });
  const by = Object.fromEntries(app.call('schoolsState').value.schools.map((s) => [s.code, s.lowestDeviceGrade]));
  assert.deepStrictEqual(by, { NES: '3', NPS: '', NHS: '', CO: '', OOD: '' });
  const heads = app.ctx.Schema.tabs.Schools;
  assert.strictEqual(heads[heads.length - 1], 'Lowest_Device_Grade', 'a new column goes at the end');
});

test('a student below the school\'s lowest grade is not a "no assigned device" finding, however often they sign in; a student at it is', () => {
  const app = fresh();
  const kinder = nesStudent(app, 'K'), second = nesStudent(app, '2'), third = nesStudent(app, '3');
  [kinder, second, third].forEach((p) => signIns(app, p.email, 12));
  const ids = app.findings().map((f) => f.person);
  assert.ok(!ids.includes(kinder.email), 'kindergarten shares');
  assert.ok(!ids.includes(second.email), 'grade 2 shares');
  assert.ok(ids.includes(third.email), 'grade 3 has its own device, so a missing one is a finding');
});

test('the setting is per school: blank at NES means every grade has one; a higher number leaves more grades out; NPS is not touched', () => {
  const app = fresh();
  const kinder = nesStudent(app, 'K'), third = nesStudent(app, '3');
  [kinder, third].forEach((p) => signIns(app, p.email, 12));
  const set = (code, v) => {
    const list = app.call('schoolsState').value.schools;
    list.find((s) => s.code === code).lowestDeviceGrade = v;
    const r = app.call('saveSchools', list);
    assert.ok(!r.error, r.error);
  };
  set('NES', '');
  let who = app.findings().map((f) => f.person);
  assert.ok(who.includes(kinder.email) && who.includes(third.email), 'blank: every grade');
  set('NES', '4');
  who = app.findings().map((f) => f.person);
  assert.ok(!who.includes(kinder.email) && !who.includes(third.email), 'from grade 4: kindergarten and grade 3 share');
  const nps = app.people().find((p) => p.school === 'NPS' && p.role === 'student' && !app.rows('Devices').some((d) => d.person === p.email));
  if (nps) { signIns(app, nps.email, 12); assert.ok(app.findings().some((f) => f.person === nps.email), 'another school has its own setting'); }
});

test('Management → Schools: the setting is read from its own column by header name, saved as a Log line, and nonsense is refused naming the box', () => {
  const app = makeApp({ as: ADMIN });
  const list = app.call('schoolsState').value.schools;
  const nes = list.find((s) => s.code === 'NES');
  nes.lowestDeviceGrade = '2';
  const p = app.call('previewSchools', list).value;
  assert.deepStrictEqual(p.changes.map((c) => [c.label, c.old, c['new']]), [['NES lowest grade with its own device', '3', '2']]);
  assert.ok(app.call('saveSchools', list).value);
  assert.strictEqual(app.ctx.Schools.get().list.find((s) => s.code === 'NES').lowestDeviceGrade, '2');
  const head = app.book.tab('Schools')[0], row = app.book.tab('Schools')[1];
  assert.strictEqual(String(row[head.indexOf('Lowest_Device_Grade')]), '2');
  assert.ok(app.rows('Log').some((l) => l.system === 'Setting' && /NES lowest grade with its own device: 3/.test(l.old) && /NES lowest grade with its own device: 2/.test(l['new'])));
  ['13', 'three', '-1', '2.5'].forEach((bad) => {
    nes.lowestDeviceGrade = bad;
    assert.match(app.call('saveSchools', list).error, /NES lowest grade with its own device: type a grade from 1 to 12/, bad);
  });
  ['K', 'k', '0', ' '].forEach((same) => { nes.lowestDeviceGrade = same; assert.ok(app.call('previewSchools', list).value, same); assert.strictEqual(app.ctx.Core.parseDeviceGrade(same), ''); });
  assert.match(app.as(TECH).call('saveSchools', list).error, /admin/i);
});

test('a master record set up before the column: the Schools tab without it reads as every grade, the page says the column is missing, and the first save adds it', () => {
  const app = makeApp({ as: ADMIN });
  app.call('saveSchools', app.call('schoolsState').value.schools); // fills the tab
  const sheet = app.book.getSheetByName('Schools');
  const col = sheet.rows[0].indexOf('Lowest_Device_Grade');
  assert.ok(col > 0);
  sheet.rows.forEach((r) => r.splice(col, 1)); // as a copy set up before the column held it
  app.ctx.Schools.forget();
  app.ctx.Schools.begin();
  const st = app.call('schoolsState').value;
  assert.strictEqual(st.schools.find((s) => s.code === 'NES').lowestDeviceGrade, '', 'no column: every grade');
  assert.ok(st.problems.some((p) => /no Lowest_Device_Grade column \(read as blank\)/.test(p)), st.problems.join(' | '));
  assert.ok(app.ctx.Audit.getsDevice({ school: 'NES', grade: 'K' }));
  const list = st.schools;
  list.find((s) => s.code === 'NES').lowestDeviceGrade = '3';
  assert.ok(app.call('saveSchools', list).value);
  assert.ok(sheet.rows[0].includes('Lowest_Device_Grade'), 'the save added the column');
  assert.strictEqual(app.ctx.Schools.get().list.find((s) => s.code === 'NES').lowestDeviceGrade, '3');
});

test('getsDevice: K counts as 0; a grade nobody recorded counts as having a device; an unknown school or a school with no setting counts every grade', () => {
  const app = makeApp({ as: ADMIN });
  const A = app.ctx.Audit;
  assert.strictEqual(A.getsDevice({ school: 'NES', grade: 'K' }), false);
  assert.strictEqual(A.getsDevice({ school: 'NES', grade: '2' }), false);
  assert.strictEqual(A.getsDevice({ school: 'NES', grade: '3' }), true);
  assert.strictEqual(A.getsDevice({ school: 'NES', grade: '' }), true);
  assert.strictEqual(A.getsDevice({ school: 'NPS', grade: '6' }), true);
  assert.strictEqual(A.getsDevice({ school: 'NPS', grade: 'K' }), true);
  assert.strictEqual(A.getsDevice({ school: 'OOD', grade: '6' }), true);
  assert.strictEqual(A.getsDevice({ school: 'ZZZ', grade: '1' }), true);
});
