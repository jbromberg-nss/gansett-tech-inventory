// T69 (ADR-0005 rules 61, 62, 3 and 5-9 and 17): any technician can refresh the user list (a read-only copy of
// Google Admin and IIQ into People, nothing else); Add shows what Google Admin already holds for the serial
// (annotated user, Asset ID, OU) with a pre-filled choice, and writes nothing until the technician confirms.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';
const KID = 'mchilton33@nssk12.org';

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.audit = () => app.call('auditList', '').value;
  return app;
}
const find = (list, id) => list.findings.find((f) => f.id === id);
const plain = (x) => JSON.parse(JSON.stringify(x));
// What Google Admin holds on FXJ4NP1 (in Google Admin, not in the record).
function google(app, fields) { app.g.patchDevice('FXJ4NP1', Object.assign({ annotatedUser: '', annotatedAssetId: '', annotatedLocation: '' }, fields)); }

// --- Refresh the user list --------------------------------------------------------------------

test('a technician (not an admin) can start the people copy; the copy is the only thing that runs', () => {
  const app = fresh();
  const before = { devices: app.rows('Devices').length, log: app.rows('Log').length };
  const r = app.call('refreshUsers').value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.running, true);
  assert.deepStrictEqual(plain(app.ctx.Jobs.running().map((j) => j.name)), ['copy-people'], 'only the people copy');
  assert.strictEqual(app.rows('Devices').length, before.devices);
  assert.strictEqual(app.rows('Log').length, before.log, 'a refresh is not a transaction');
});

test('a refresh brings in a new student (rule 3: only a copy writes People); a second click while it runs just says so', () => {
  const app = fresh();
  const st = app.ctx.fakeData_();
  st.put('iiqUsers', 'newkid40@nssk12.org', { UserId: 'u-new', IsDeleted: false, IsActive: true, FirstName: 'New', LastName: 'Kid', Email: 'newkid40@nssk12.org',
    SchoolIdNumber: '999999', Grade: 'K', LocationName: 'Narragansett Elementary School', RoleName: 'Student' });
  st.put('gadminUsers', 'newkid40@nssk12.org', { kind: 'admin#directory#user', id: '999000111', primaryEmail: 'newkid40@nssk12.org', name: { givenName: 'New', familyName: 'Kid', fullName: 'New Kid' },
    isAdmin: false, suspended: false, archived: false, orgUnitPath: '/NES/Students/2040', externalIds: [{ value: '999999', type: 'organization' }] });
  assert.ok(!app.rows('People').some((p) => p.email === 'newkid40@nssk12.org'));
  assert.strictEqual(app.call('refreshUsers').value.ok, true);
  const again = app.call('refreshUsers').value;
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.running, true);
  assert.match(again.message, /already/i);
  runCopies(app, []); // let the job finish
  assert.ok(app.rows('People').some((p) => p.email === 'newkid40@nssk12.org'), 'the new student is in People after the copy');
  const s = app.call('usersStatus').value;
  assert.strictEqual(s.running, false);
  assert.ok(s.lastGood);
});

test('runCopy (any copy, from Management) stays admin-only', () => {
  const app = fresh();
  assert.match(app.call('runCopy', 'people').error || '', /Only admins/);
});

test('refreshUsers and usersStatus are refused to anyone who is not a technician', () => {
  const app = makeApp({ as: 'chorner@nssk12.org' });
  assert.match(app.call('refreshUsers').error || '', /Not signed in as a tech/);
  assert.match(app.call('usersStatus').error || '', /Not signed in as a tech/);
});

// --- What Google Admin already holds -----------------------------------------------------------

test('googleHolds on a serial Google does not know says so', () => {
  const app = fresh();
  const h = plain(app.call('googleHolds', 'NOSUCH123').value);
  assert.strictEqual(h.found, false);
});

test('googleHolds shows the annotated user, Asset ID, location and OU, and suggests the person Google names', () => {
  const app = fresh();
  google(app, { annotatedUser: KID, annotatedAssetId: 'Z9', annotatedLocation: 'NPS (6)' });
  const h = plain(app.call('googleHolds', 'FXJ4NP1').value);
  assert.strictEqual(h.found, true);
  assert.strictEqual(h.user, KID);
  assert.strictEqual(h.userName, 'Max Chilton');
  assert.strictEqual(h.assetId, 'Z9');
  assert.strictEqual(h.location, 'NPS (6)');
  assert.match(h.orgUnit, /^\/NPS\//);
  assert.strictEqual(h.school, 'NPS');
  assert.deepStrictEqual(h.suggest, { kind: 'assigned', person: KID });
});

test('googleHolds suggests a numbered role from the Asset ID when Google names nobody, a spare otherwise', () => {
  const app = fresh();
  google(app, { annotatedAssetId: 'S31' });
  assert.deepStrictEqual(plain(app.call('googleHolds', 'FXJ4NP1').value.suggest), { kind: 'numbered', role: 'lab station', number: 'S31' });
  google(app, { annotatedAssetId: 'Z9' });
  assert.deepStrictEqual(plain(app.call('googleHolds', 'FXJ4NP1').value.suggest), { kind: 'spare' });
  google(app, {});
  assert.deepStrictEqual(plain(app.call('googleHolds', 'FXJ4NP1').value.suggest), { kind: 'spare' });
});

test('googleHolds does not suggest a suspended account, a technician, or a number another device already holds', () => {
  const app = fresh();
  google(app, { annotatedUser: 'efittipaldi31@nssk12.org' }); // suspended
  assert.strictEqual(app.call('googleHolds', 'FXJ4NP1').value.suggest.kind, 'spare');
  google(app, { annotatedUser: TECH });
  assert.strictEqual(app.call('googleHolds', 'FXJ4NP1').value.suggest.kind, 'spare');
  const held = app.rows('Devices').find((d) => d.school === 'NPS' && d.role === 'lab station' && d.number);
  google(app, { annotatedAssetId: held.number });
  const h = plain(app.call('googleHolds', 'FXJ4NP1').value);
  assert.strictEqual(h.suggest.kind, 'spare');
  assert.match(h.note, new RegExp(held.number + ' is held by ' + held.serial));
});

test('looking at what Google holds writes nothing: no Log row, no record, Google Admin unchanged', () => {
  const app = fresh();
  google(app, { annotatedUser: KID, annotatedAssetId: 'Z9' });
  const logN = app.rows('Log').length, devN = app.rows('Devices').length;
  const live = JSON.stringify(app.g.getDevice('FXJ4NP1'));
  app.call('googleHolds', 'FXJ4NP1');
  assert.strictEqual(app.rows('Log').length, logN);
  assert.strictEqual(app.rows('Devices').length, devN);
  assert.strictEqual(JSON.stringify(app.g.getDevice('FXJ4NP1')), live);
});

test('the "missing" finding asks the page to show what Google holds before it adds; the fix itself still adds a spare', () => {
  const app = fresh();
  const f = find(app.audit(), 'missing:FXJ4NP1');
  const x = f.fixes[0];
  assert.strictEqual(x.ask, 'google');
  assert.strictEqual(x.fn, 'addDevice');
  assert.deepStrictEqual([x.args[0].serial, x.args[0].school, x.args[0].role], ['FXJ4NP1', 'NPS', 'spare']);
});

test('confirming the suggested assignee adds the device already theirs and keeps Google\'s user (not blanked); Spare blanks it', () => {
  const app = fresh();
  google(app, { annotatedUser: KID, annotatedAssetId: 'Z9' });
  const r = app.call('addDevice', { serial: 'FXJ4NP1', school: 'NPS', model: 'Chromebook', role: 'assigned', person: KID }).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev('FXJ4NP1').person, KID);
  assert.match(app.g.getDevice('FXJ4NP1').annotatedUser, /Chilton/);
  assert.match(app.g.getDevice('FXJ4NP1').notes, /Added and assigned to Max Chilton/);
  const app2 = fresh();
  google(app2, { annotatedUser: KID, annotatedAssetId: 'Z9' });
  assert.strictEqual(app2.call('addDevice', { serial: 'FXJ4NP1', school: 'NPS', role: 'spare', model: 'Chromebook' }).value.ok, true);
  assert.ok(!app2.g.getDevice('FXJ4NP1').annotatedUser, 'the spare choice blanks the user');
  assert.ok(!app2.g.getDevice('FXJ4NP1').annotatedAssetId);
});
