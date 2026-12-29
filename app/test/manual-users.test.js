// T85, ADR-0005 rule 96: a person added by hand because they have no district email (an out-of-district student given a district
// Chromebook, say). Key `manual-0001`, a "manual" chip, Google Admin text "Name (manual)" with no email; never matched to Google
// Admin or IIQ, never moved to Former people by the nightly copy, never counted as left; only an admin removes one.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh(as) {
  const app = makeApp({ as: as || TECH });
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.spare = (n) => app.rows('Devices').filter((d) => d.role === 'spare' && d.school === 'NPS' && app.g.getDevice(d.serial))[n || 0];
  return app;
}
const add = (app, f) => app.call('addManualUser', Object.assign({ name: 'Pat Demo', studentId: '900001', school: 'NPS', note: 'placed by the state' }, f || {}));

test('a technician adds a person by hand: key manual-0001, kind manual, no email, one Log entry', () => {
  const app = fresh();
  const r = add(app).value;
  assert.deepStrictEqual(plain([r.ok, r.key, r.person.manual, r.person.name, r.person.role, r.person.school, r.person.secondId]), [true, 'manual-0001', true, 'Pat Demo', 'student', 'NPS', '900001']);
  const row = app.rows('People').find((p) => p.email === 'manual-0001');
  assert.deepStrictEqual(plain([row.firstName, row.lastName, row.kind, row.role, row.secondId, row.school, row.schoolSource, row.note, row.grade, row.suspended]),
    ['Pat', 'Demo', 'manual', 'student', '900001', 'NPS', 'manual', 'placed by the state', '', '']);
  assert.strictEqual(add(app, { name: 'Sam Second', studentId: '', role: 'staff', school: 'NES' }).value.key, 'manual-0002');
  assert.deepStrictEqual(plain(app.rows('Log').filter((l) => l.txId === r.txId).map((l) => [l.action, l.person, l.field, l['new'], l.tech])), [['Add manual user', 'manual-0001', 'manual user', 'added (student, NPS)', TECH]]);
  // it is in the person list the pages read, with the manual mark
  const list = app.call('searchList', 'NPS').value;
  assert.deepStrictEqual(plain(list.people.find((p) => p.email === 'manual-0001')), { email: 'manual-0001', name: 'Pat Demo', role: 'student', grade: '', school: 'NPS', secondId: '900001', suspended: false, transition: false, manual: true });
});

test('what a manual user needs is checked: a name, a school, a number that is not taken, a note of up to 200 characters', () => {
  const app = fresh();
  assert.match(add(app, { name: ' ' }).error, /name/);
  assert.match(add(app, { school: 'XXX' }).error, /school/);
  assert.match(add(app, { role: 'robot' }).error, /student or staff/);
  assert.match(add(app, { studentId: 'a b' }).error, /student number/);
  assert.match(add(app, { note: 'x'.repeat(201) }).error, /200/);
  const taken = app.rows('People').find((p) => p.role === 'student' && p.secondId).secondId;
  assert.match(add(app, { studentId: taken }).error, /already in the user list/);
  assert.ok(add(app, { studentId: '' }).value.ok, 'the number is optional');
  assert.strictEqual(app.rows('People').filter((p) => p.kind === 'manual').length, 1, 'nothing was added by a refusal');
  assert.match(app.as('chorner@nssk12.org').call('addManualUser', { name: 'Not A Tech', school: 'NPS' }).error, /Not signed in as a tech/);
});

test('a manual user survives the nightly People copy: not moved to Former people, not marked as left, the row untouched', () => {
  const app = runCopies(fresh(ADMIN));
  add(app);
  app.call('setFlag', 'manual-0001', 'OOD', 'n');
  const before = plain(app.rows('People').find((p) => p.email === 'manual-0001'));
  const formerBefore = app.rows('Former_People').length;
  // a normal night, then a night in which Google Admin lists nobody the tool does not already have
  runCopies(app, ['people']);
  assert.deepStrictEqual(plain(app.rows('People').find((p) => p.email === 'manual-0001')), before);
  assert.strictEqual(app.rows('Former_People').length, formerBefore);
  // a believable read that no longer lists a few people moves them, and still not the manual user
  const g = app.ctx.Services.gadmin(), real = g.listUsers;
  const hide = new Set(app.rows('People').filter((p) => p.role === 'student' && p.kind !== 'manual').slice(0, 3).map((p) => p.email));
  g.listUsers = function (o) { const r = real.call(g, o); r.users = r.users.filter((u) => !hide.has(String(u.primaryEmail).toLowerCase())); return r; };
  try { runCopies(app, ['people']); } finally { g.listUsers = real; }
  assert.strictEqual(app.rows('Former_People').length, formerBefore + 3, 'the three left, as before');
  assert.ok(!app.rows('Former_People').some((f) => f.email === 'manual-0001'));
  assert.deepStrictEqual(plain(app.rows('People').find((p) => p.email === 'manual-0001')), before);
  assert.ok(app.rows('Person_Flags').some((f) => f.person === 'manual-0001'), 'the flag stays too');
});

test('rule 73: a manual user never counts as having left, even with the flags a left person carries', () => {
  const app = fresh();
  const C = app.ctx.Core;
  assert.strictEqual(C.hasLeft({ email: 'manual-0001', kind: 'manual', suspended: 'yes', role: 'student', school: 'NPS' }), false);
  assert.strictEqual(C.hasLeft({ email: 'manual-0007', suspended: 'yes', role: 'student', school: 'NPS' }), false, 'the key alone is enough');
  assert.strictEqual(C.hasLeft({ email: 'x@nssk12.org', suspended: 'yes', role: 'student', school: 'NPS' }), true, 'an ordinary suspended student has');
  assert.ok(C.isManual({ manual: true }) && C.isManual({ kind: 'manual' }) && C.isManualKey('manual-12345') && !C.isManualKey('manual-1') && !C.isManualKey('a@b.org'));
  assert.strictEqual(C.manualKey(7), 'manual-0007');
});

test('Google Admin text for a manual user: the name and the word manual, no email; the OU is left alone', () => {
  const app = fresh();
  add(app);
  const spare = app.spare();
  const ouBefore = app.g.getDevice(spare.serial).orgUnitPath;
  const r = app.call('assignDevice', spare.serial, 'manual-0001', {}).value;
  assert.strictEqual(r.ok, true);
  assert.strictEqual(app.dev(spare.serial).person, 'manual-0001');
  const g = app.g.getDevice(spare.serial);
  assert.strictEqual(g.annotatedUser, 'Pat Demo (manual)');
  assert.ok(!/@/.test(g.annotatedUser) && !/manual-0001/.test(g.annotatedUser));
  assert.strictEqual(g.annotatedLocation, 'NPS (manual)');
  assert.strictEqual(g.orgUnitPath, ouBefore, 'no OU is chosen from a class year');
  assert.ok(app.rows('Log').filter((l) => l.txId === r.txId).every((l) => l.system !== 'GAdmin' || l.field !== 'orgUnitPath'));
  assert.ok(app.rows('Log').filter((l) => l.txId === r.txId).some((l) => l.field === 'person' && l['new'] === 'manual-0001'));
  assert.strictEqual(app.ctx.Core.annotatedUser({ email: 'manual-0001', firstName: 'Pat', lastName: 'Demo', role: 'student', kind: 'manual' }, 80), 'Pat Demo (manual)');
  // a long name is cut so the word still fits
  const cut = app.ctx.Core.annotatedUser({ email: 'manual-0002', firstName: 'N'.repeat(100), lastName: 'L', role: 'student', kind: 'manual' }, 40);
  assert.ok(cut.length <= 40 && /\(manual\)$/.test(cut), cut);
});

test('a manual user is never matched to Google or IIQ: no Google lookup, no card, no merge by number', () => {
  const app = runCopies(fresh(ADMIN));
  const g = app.ctx.Services.gadmin();
  // a Google student with the same student number as a later manual user cannot be taken for them: add refuses, and the copy keeps its own row
  add(app, { studentId: '' });
  let asked = [];
  const real = g.getUser;
  g.getUser = function (k) { asked.push(k); return real.call(g, k); };
  try {
    const page = app.call('personPage', 'manual-0001').value;
    assert.strictEqual(page.google, null);
    assert.strictEqual(page.manual, true);
    assert.deepStrictEqual(asked, [], 'Google Admin was not asked about a key that is not an email');
    assert.strictEqual(page.person.orgUnit, '');
  } finally { g.getUser = real; }
  const row = plain(app.rows('People').find((p) => p.email === 'manual-0001'));
  runCopies(app, ['people']);
  assert.deepStrictEqual(plain(app.rows('People').find((p) => p.email === 'manual-0001')), row, 'the copy did not fill in OU, last sign-in, IIQ link or grade');
  assert.ok(row.inIiq !== 'yes' && !row.orgUnit && !row.lastLogin && !row.refreshed);
  // the roster import, which compares the file with Google's user list, does not list them as missing from the file
  const csv = 'Student Number,Last Name,First Name,Grade,School\n' + app.rows('People').filter((p) => p.role === 'student' && p.kind !== 'manual' && p.school === 'NPS').slice(0, 2).map((p) => [p.secondId, p.lastName, p.firstName, p.grade, 'NPS'].join(',')).join('\n') + '\n';
  const plan = app.call('importFileText', csv, 'roster');
  assert.ok(!JSON.stringify(plan).includes('manual-0001'), 'a roster file neither matches nor misses a manual user');
});

test('assign, swap and the exports work with the key: a manual user and a Google user trade devices', () => {
  const app = fresh(ADMIN);
  add(app);
  const a = app.spare(0), kid = app.rows('People').find((p) => p.role === 'student' && p.school === 'NPS' && p.kind !== 'manual' && app.rows('Devices').filter((d) => d.person === p.email).length === 1);
  const theirs = app.rows('Devices').find((d) => d.person === kid.email);
  app.call('assignDevice', a.serial, 'manual-0001', {});
  const s = app.call('swapDevices', a.serial, theirs.serial).value;
  assert.strictEqual(s.ok, true, JSON.stringify(s).slice(0, 300));
  assert.deepStrictEqual(plain([app.dev(a.serial).person, app.dev(theirs.serial).person]), [kid.email, 'manual-0001']);
  assert.strictEqual(app.g.getDevice(theirs.serial).annotatedUser, 'Pat Demo (manual)');
  // the device page and the person page name them with the word manual
  const page = app.call('devicePage', theirs.serial).value;
  assert.strictEqual(page.names['manual-0001'], 'Pat Demo (manual)');
  const person = app.call('personPage', 'manual-0001').value;
  assert.deepStrictEqual(plain(person.devices.map((d) => d.serial)), [theirs.serial]);
  // full export names the key; the AI-safe export hashes it and holds no plaintext name, number or key
  const full = app.call('exportTable', 'Devices', 'full').value.csv;
  assert.ok(full.indexOf('manual-0001') >= 0);
  const ai = app.call('exportTable', 'Devices', 'ai').value.csv;
  assert.ok(ai.indexOf('manual-0001') < 0 && ai.indexOf('Pat Demo') < 0 && ai.indexOf('900001') < 0);
  const people = app.call('exportTable', 'People', 'ai').value.csv;
  assert.ok(people.indexOf('manual-0001') < 0 && people.indexOf('Pat') < 0 && people.indexOf('900001') < 0, 'the People export hashes them too');
  const log = app.call('exportLog', 'ai', 'download').value.csv;
  assert.ok(log.indexOf('manual-0001') < 0 && log.indexOf('Pat Demo') < 0 && log.indexOf('900001') < 0);
});

test('only an admin removes a manual user, and not while they hold a device; the name stays in history and the key is not reused', () => {
  const app = fresh();
  add(app);
  app.call('setFlag', 'manual-0001', 'OOD', 'n');
  const spare = app.spare();
  app.call('assignDevice', spare.serial, 'manual-0001', {});
  assert.match(app.call('removeManualUser', 'manual-0001').error, /Only admins/);
  app.as(ADMIN);
  assert.match(app.call('removeManualUser', 'manual-0001').error, /still holds a device/);
  assert.ok(app.rows('People').some((p) => p.email === 'manual-0001'));
  assert.match(app.call('removeManualUser', 'aalbon34@nssk12.org').error, /Only a person added by hand/, 'an ordinary user is never removed here');
  app.call('unassignDevice', spare.serial, {});
  const r = app.call('removeManualUser', 'manual-0001').value;
  assert.strictEqual(r.ok, true);
  assert.ok(!app.rows('People').some((p) => p.email === 'manual-0001'));
  assert.deepStrictEqual(plain(app.rows('Former_People').filter((f) => f.email === 'manual-0001').map((f) => [f.firstName, f.lastName, f.role, f.school])), [['Pat', 'Demo', 'student', 'NPS']]);
  assert.deepStrictEqual(app.rows('Person_Flags').filter((f) => f.person === 'manual-0001'), []);
  assert.deepStrictEqual(plain(app.rows('Log').filter((l) => l.txId === r.txId).map((l) => [l.action, l.field, l.old, l['new']])), [['Remove manual user', 'flag', 'OOD', ''], ['Remove manual user', 'manual user', 'added', 'removed']]);
  // history still reads the name, and the next one gets a new key
  const former = app.ctx.Views.formerRows().find((f) => f.email === 'manual-0001');
  assert.strictEqual(app.ctx.Views.plainName(former), 'Pat Demo');
  assert.ok(app.ctx.Views.known().some((k) => k.value === 'Pat Demo'), 'AI-safe files still scrub the name');
  assert.strictEqual(add(app, { name: 'Next One', studentId: '900002' }).value.key, 'manual-0002');
});

test('adding or removing a person by hand has no Undo: the Log offers none, a preview says why, an undo is refused', () => {
  const app = fresh(ADMIN);
  const a = add(app).value;
  const pre = app.call('undoPreview', a.txId).value;
  assert.match(pre.blocked, /no Undo/);
  assert.deepStrictEqual(plain(pre.devices), []);
  const u = app.call('undoTransaction', a.txId, '').value;
  assert.strictEqual(u.ok, false);
  assert.match(u.message, /no Undo/);
  assert.ok(app.rows('People').some((p) => p.email === 'manual-0001'), 'nothing was undone');
  const rm = app.call('removeManualUser', 'manual-0001').value;
  assert.strictEqual(app.call('undoTransaction', rm.txId, '').value.ok, false);
});

test('Audit: a manual user raises no finding of their own, a device they hold is judged by the record, and a finding can be hidden for the key', () => {
  const app = runCopies(fresh(ADMIN));
  add(app);
  const base = app.call('auditList', '').value;
  const spare = app.spare();
  app.call('assignDevice', spare.serial, 'manual-0001', {});
  runCopies(app, ['gadminDevices']);
  const a = app.call('auditList', '').value;
  const mine = a.findings.filter((f) => f.person === 'manual-0001' || (f.devices || []).concat(f.serial || []).indexOf(spare.serial) >= 0 || f.id.endsWith(':' + spare.serial));
  const bad = mine.filter((f) => /^(ou|leaver|annotated|person|nodevice|retained|noIiq|iiqGaps|lastLogin|pdqName|otherSchool|dontFit|spare)$/.test(f.check) && f.level === 'fix');
  assert.deepStrictEqual(plain(bad.map((f) => f.id)), [], 'a manual user holding a device is not "wrong OU", "left" or "annotated user differs"');
  assert.ok(a.findings.every((f) => !/manual-0001/.test(f.text)), 'no finding quotes the key as if it were an email');
  assert.ok(base.findings.length <= a.findings.length + 5);
  // hide-for-person takes a key as well as an email
  const r = app.call('hideForPerson', 'lastLogin', 'manual-0001', 'by hand', 0);
  assert.strictEqual(r.value.ok, true, JSON.stringify(r));
  assert.ok(app.rows('Audit_Hidden').some((h) => h.findingId === 'person:lastLogin:manual-0001'));
  assert.match(app.call('hideForPerson', 'lastLogin', 'manual 0001', '', 0).error, /not about one person/);
});

test('a manual user is in the person list the pickers read, and the District digit count ignores their hand-typed number', () => {
  const app = fresh(ADMIN);
  add(app);
  assert.ok(app.call('searchList', 'NPS').value.people.some((p) => p.email === 'manual-0001'));
  // the District's ID-length count (Management → District) is about district numbers: a hand-typed one does not skew it
  const st = app.call('previewDistrict', { studentDigits: '7' }).value;
  assert.strictEqual(st.before.student.wrong, 0);
});
