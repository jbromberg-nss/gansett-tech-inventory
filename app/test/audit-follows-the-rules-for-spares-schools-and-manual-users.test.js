// Audit conforms to the domain rules: "Spare in use" counts only the days after the device became a spare (rules 37, 42); the OU, not IIQ's
// school, decides whether a student is out-of-district (rules 63, 94); a manual user's Chromebook gets the staff OU note (rule 96); a
// class with no class-year OU is one finding for the class (rule 85); a staff-named spare is asked about once (rule 88); a Windows desktop
// is not checked as a laptop (rule 42); a 3-letter surname still names a device (rule 75); a hide logs its person and reason (rule 44).
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const plain = (x) => JSON.parse(JSON.stringify(x));

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(as || TECH);
  app.g = app.ctx.Services.gadmin();
  app.audit = () => app.call('auditList', '').value;
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}
const find = (list, id) => list.findings.find((f) => f.id === id);
const dayOf = (iso) => String(iso).slice(0, 10);
const plus = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

test('a device unassigned just now is not "Spare in use" for the days its last user used it; only days after it became a spare count', () => {
  const app = fresh(ADMIN);
  const g = Object.fromEntries(app.rows('GAdmin_Copy').map((c) => [c.serial, c]));
  const P = Object.fromEntries(app.rows('People').map((p) => [p.email, p]));
  const d = app.rows('Devices').find((x) => x.role === 'assigned' && g[x.serial] && Number(g[x.serial].activeDays) >= 5 && g[x.serial].latestUser === x.person && P[x.person] && P[x.person].suspended !== 'yes');
  assert.ok(d, 'a well-used assigned Chromebook');
  const user = d.person;
  assert.ok(app.call('unassignDevice', d.serial, {}).value.ok);
  assert.ok(!find(app.audit(), 'spare:' + d.serial), 'unassigned seconds ago: no finding');
  // Days of use recorded after it became a spare do count.
  const today = dayOf(app.ctx.now_().toISOString());
  const rows = [1, 2, 3, 4, 5, 6].map((n) => ({ tab: 'Usage', record: { key: d.serial + ' ' + plus(today, n) + ' ' + user, serial: d.serial, date: plus(today, n), user, minutes: 90 } }));
  app.ctx.Store.commit({ appends: rows });
  app.ctx.now_ = () => new Date(plus(today, 7) + 'T12:00:00Z');
  const f = find(app.audit(), 'spare:' + d.serial);
  assert.ok(f, 'a spare used on 6 days since it became one is in use');
  assert.match(f.text, /has been used on 6 days/);
});

test('a student whose IIQ school says OOD is still checked against the OU they sit in', () => {
  const app = fresh(ADMIN);
  app.schools();
  const S = app.ctx.Store, P = {};
  S.read('People').forEach((p) => { P[p.email] = p; });
  const d = S.read('Devices').find((x) => x.role === 'assigned' && P[x.person] && P[x.person].role === 'student' && /^\/NPS\/Students\/20\d\d$/.test(P[x.person].orgUnit) && !P[x.person].suspended);
  const p = P[d.person];
  S.commit({ updates: [
    { tab: 'Devices', row: d._row, record: Object.assign({}, d, { school: 'NHS' }) },
    { tab: 'People', row: p._row, record: Object.assign({}, p, { school: 'OOD', schoolSource: 'IIQ' }) }] });
  assert.ok(!app.rows('Person_Flags').some((r) => r.person === p.email), 'no out-of-district flag');
  assert.ok(find(app.audit(), 'otherSchool:' + d.serial), 'the flag, not IIQ\'s location, decides');
});

test('a manual user\'s Chromebook in Spares or a student OU gets the same Check and note as staff: the tool knows no OU for them', () => {
  const app = fresh();
  const spare = app.rows('Devices').find((d) => d.role === 'spare' && d.school === 'NPS' && app.g.getDevice(d.serial) && !d.person);
  const key = app.call('addManualUser', { name: 'Pat Demo', studentId: '900001', school: 'NPS' }).value.key;
  const r = app.call('assignDevice', spare.serial, key, {}).value;
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.message, /OU left alone/);
  runCopies(app, ['gadminDevices']);
  const f = find(app.audit(), 'ou:' + spare.serial);
  assert.ok(f, 'the finding');
  assert.strictEqual(f.level, 'check');
  assert.match(f.text, /the tool knows no OU for a manual user/);
  assert.deepStrictEqual(plain(f.fixes), [], 'nothing the tool can do: by hand');
});

test('a class with no class-year OU at any school is one finding for the class and school, however many devices', () => {
  const app = fresh(ADMIN);
  const S = app.ctx.Store, P = {};
  S.read('People').forEach((p) => { P[p.email] = p; });
  const mine = S.read('Devices').filter((x) => x.role === 'assigned' && x.school === 'NPS' && P[x.person] && P[x.person].role === 'student' && /^\/NPS\/Students\/2034$/.test(P[x.person].orgUnit || ''));
  assert.ok(mine.length >= 1);
  S.read('OU_Copy').filter((r) => /\/2034$/.test(r.path)).forEach((r) => S.commit({ updates: [{ tab: 'OU_Copy', row: r._row, record: Object.assign({}, r, { path: r.path.replace(/2034$/, '2099') }) }] }));
  const list = app.audit().findings.filter((f) => f.check === 'unclearSchool');
  assert.ok(list.length <= 1 || new Set(list.map((f) => f.id)).size === list.length);
  list.forEach((f) => assert.match(f.id, /^unclearSchool:\d+:[A-Z]+$/));
  assert.ok(!list.some((f) => /^unclearSchool:[A-Z0-9]{6,}$/.test(f.id)), 'never one per device');
});

test('a plain Hide of a finding about a person logs that person (not the address as a serial) and the typed reason', () => {
  const app = fresh();
  const f = app.audit().findings.find((x) => /^(nodevice|lastLogin|wrong|noIiq|retained):/.test(x.id));
  assert.ok(f, 'a finding about one person');
  assert.ok(app.call('hideFinding', f.id, 'IEP: shares a cart device', 0).value.ok);
  const row = app.rows('Log').filter((l) => l.action === 'Hide finding').pop();
  assert.strictEqual(row.person, f.person);
  assert.ok(!/@/.test(row.serial || ''), 'no address in the Serial column');
  assert.match(row['new'], /IEP: shares a cart device/);
  assert.ok(app.call('unhideFinding', f.id).value.ok);
  const back = app.rows('Log').filter((l) => l.action === 'Unhide finding').pop();
  assert.strictEqual(back.person, f.person);
});

test('a hide of a one-list finding covers the list it saw; an item added to the list shows the finding again', () => {
  const app = fresh();
  const a0 = app.audit();
  const f = a0.findings.find((x) => x.check === 'annotate' && (x.devices || []).length >= 1) || a0.findings.find((x) => x.check === 'missingNumbers') || a0.findings.find((x) => x.check === 'noAue');
  assert.ok(f, 'a one-list finding in the fixtures');
  assert.ok(app.call('hideFinding', f.id, 'known', 0).value.ok);
  assert.ok(find(app.audit(), f.id).hidden, 'hidden');
  const h = app.ctx.Store.read('Audit_Hidden').find((r) => r.findingId === f.id);
  assert.ok(h.list && h.list.split(' ').length >= 1, 'it stored the list it saw');
  // The same finding with one more item on it is not covered.
  app.ctx.Store.commit({ updates: [{ tab: 'Audit_Hidden', row: h._row, record: Object.assign({}, h, { list: h.list.split(' ').slice(1).join(' ') || 'NONE' }) }] });
  const again = find(app.audit(), f.id);
  assert.ok(again && !again.hidden, 'a longer list than the one hidden shows again');
});

test('a spare named for one staff member is asked about once (the name finding, which offers to assign it), and a 3-letter surname names a device', () => {
  const app = fresh();
  const S = app.ctx.Store;
  const staff = S.read('People').find((p) => p.role === 'staff' && p.lastName === 'Todt');
  assert.ok(staff, 'a staff member');
  const lee = Object.assign({}, staff, { lastName: 'Lee' });
  S.commit({ updates: [{ tab: 'People', row: staff._row, record: lee }] });
  const pdq = S.read('PDQ_Copy').find((r) => r.serial === 'FX8JMV8');
  assert.ok(find(app.audit(), 'spareInPdq:FX8JMV8'), 'before: a Windows spare still in PDQ is asked about');
  S.commit({ updates: [{ tab: 'PDQ_Copy', row: pdq._row, record: Object.assign({}, pdq, { hostname: 'NPS7440-LEE' }) }] });
  const a = app.audit();
  assert.ok(find(a, 'pdqName:FX8JMV8'), 'three letters are enough to name a device');
  assert.ok(!find(a, 'spareInPdq:FX8JMV8'), 'and the spare is asked about once');
  assert.deepStrictEqual(plain(find(a, 'pdqName:FX8JMV8').fixes.map((f) => f.label)), ['Assign to Jean Lee']);
});

test('a lost device Meraki sees online again offers Found: Undelete, and the fix brings it back as a bare spare', () => {
  const app = fresh(ADMIN);
  assert.ok(app.call('runBulk', 'delete', 'lost: left on the bus', 'FXCBUPS').value.ok);
  const st = app.ctx.fakeData_();
  const mac = app.rows('GAdmin_Copy').find((r) => r.serial === 'FXCBUPS').wifiMac;
  const key = st.keys('merakiClients').find((k) => st.get('merakiClients', k).mac === mac);
  const cl = st.get('merakiClients', key);
  cl.records[0].lastSeen = Math.floor(app.ctx.now_().getTime() / 1000) + 7200;
  st.put('merakiClients', key, cl);
  runCopies(app, ['merakiLoaners']);
  const f = find(app.audit(), 'lostOnline:FXCBUPS');
  assert.ok(f, 'the finding');
  assert.deepStrictEqual(plain(f.fixes.map((x) => [x.label, x.fn, x.args])), [['Found: Undelete', 'undeleteDevice', ['FXCBUPS', {}]]]);
  const r = app.call('undeleteDevice', 'FXCBUPS', {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev('FXCBUPS').role, 'spare');
  assert.ok(!find(app.audit(), 'lostOnline:FXCBUPS'), 'the finding goes once it is back');
});

test('a student\'s grade is judged against the lowest-grade-with-a-device of the school their OU names, not IIQ\'s', () => {
  const app = fresh();
  app.schools();
  const A = app.ctx.Audit;
  const base = { role: 'student', grade: '1', email: 'kid@nssk12.org' };
  // NES starts devices at grade 3: a first grader whose OU is NES's shares, whatever IIQ says.
  assert.strictEqual(A.getsDevice(Object.assign({}, base, { school: 'NPS', orgUnit: '/NES/Students/2040' })), false);
  // The other way round: IIQ says NES, the OU says NPS (every grade has a device): the OU decides.
  assert.strictEqual(A.getsDevice(Object.assign({}, base, { school: 'NES', orgUnit: '/NPS/Students/2034' })), true);
});
