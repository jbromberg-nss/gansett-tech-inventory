// ADR-0005 rule 73 (jbromberg, 2026-12-22): a student has left when their Google account is suspended. Only that: IIQ's status and a missing
// Google account do not count. Every place that decides a person has left (Audit's leaver finding, "no assigned device", "has not signed in",
// the summer steps, the Rollover lists) asks Core.hasLeft, and no finding says someone left for any other reason.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const find = (list, id) => list.findings.find((f) => f.id === id);

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(TECH);
  app.S = app.ctx.Store;
  app.audit = () => app.call('auditList', '').value;
  app.person = (e) => app.S.read('People').find((p) => p.email === e);
  app.set = (email, fields) => { const p = app.person(email); app.S.commit({ updates: [{ tab: 'People', row: p._row, record: Object.assign({}, p, fields) }] }); };
  return app;
}
const assignedStudent = (app) => {
  const d = app.rows('Devices').find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person && app.person(x.person) && app.person(x.person).role === 'student' && !app.person(x.person).suspended);
  return { d, email: d.person };
};

test('hasLeft: a suspended account, and nothing else', () => {
  const L = makeApp({ as: ADMIN }).ctx.Core.hasLeft;
  assert.strictEqual(L({ suspended: 'yes' }), true);
  assert.strictEqual(L({ suspended: true }), true);
  ['', 'no', undefined, false].forEach((v) => assert.strictEqual(L({ suspended: v, inIiq: 'no' }), false, String(v)));
  assert.strictEqual(L({ suspended: '', inIiq: '', orgUnit: '/NPS/Students/2026', lastLogin: '' }), false, 'not in IIQ, no OU, never signed in: still here');
  assert.strictEqual(L(null), false);
});

test('a suspended account is the leaver finding; a student missing from IIQ, or IIQ says inactive, or who never signs in, is not', () => {
  const app = fresh();
  const { d, email } = assignedStudent(app);
  app.set(email, { inIiq: '', lastLogin: '' });
  assert.ok(!find(app.audit(), 'leaver:' + d.serial), 'not in IIQ is not left');
  app.set(email, { suspended: 'yes' });
  const f = find(app.audit(), 'leaver:' + d.serial);
  assert.ok(f && f.level === 'fix', 'suspended is left');
  assert.deepStrictEqual(f.fixes.map((x) => x.fn), ['unassignDevice', 'deleteDevice']);
});

test('an address with no Google account is its own finding and never says the person left; a suspended one is not a "no account" finding', () => {
  const app = fresh();
  const { d, email } = assignedStudent(app);
  // the account is gone from the user list: the person moves to Former users
  const p = app.person(email);
  app.S.commit({ deletes: [{ tab: 'People', row: p._row }], appends: [{ tab: 'Former_People', record: { email, firstName: p.firstName, lastName: p.lastName, role: p.role, school: p.school, grade: p.grade, removed: '2026-12-01' } }] });
  const a = app.audit();
  const f = find(a, 'noAccount:' + d.serial);
  assert.ok(f, 'no Google account is its own finding');
  assert.ok(!find(a, 'leaver:' + d.serial), 'a missing account is not a leaver');
  assert.match(f.text, /no longer in the user list \(since 2026-12-01; the tool counts only a suspended account as having left\)/);
  assert.ok(!/\bhas left\b|who left\b/.test(f.text), 'it does not say they left: ' + f.text);
  assert.deepStrictEqual(f.fixes.map((x) => x.fn), ['unassignDevice', 'deleteDevice'], 'rule 59: collected, or not returned');
});

test('"has a device but has not signed in" does not call anyone a leaver, and stays quiet for a suspended account (the leaver finding owns that)', () => {
  const app = fresh();
  const { d, email } = assignedStudent(app);
  app.set(email, { lastLogin: '2026-09-01T10:00:00.000Z' });
  const f = find(app.audit(), 'lastLogin:' + email);
  assert.ok(f, 'not signed in for weeks, with a device');
  assert.ok(!/may have left/.test(f.text), f.text);
  assert.match(f.text, /Their account is not suspended, so the tool does not count them as having left/);
  app.set(email, { suspended: 'yes' });
  const a = app.audit();
  assert.ok(!find(a, 'lastLogin:' + email) && find(a, 'leaver:' + d.serial), 'suspended: the leaver finding, not this one');
});

test('"Student has no assigned device" is quiet for a suspended student and not for one whose IIQ record is gone', () => {
  const app = fresh();
  const { d, email } = assignedStudent(app);
  const dev = app.S.read('Devices').find((x) => x.serial === d.serial);
  app.S.commit({ updates: [{ tab: 'Devices', row: dev._row, record: Object.assign({}, dev, { person: '', role: 'spare' }) }] });
  const other = app.rows('Devices').find((x) => x.role === 'assigned' && x.person && x.person !== email && x.school === 'NPS');
  const rows = [];
  for (let i = 1; i <= 12; i++) {
    const date = new Date(app.ctx.now_().getTime() - i * 86400000).toISOString().slice(0, 10);
    rows.push({ tab: 'Usage', record: { key: other.serial + ' ' + date + ' ' + email, serial: other.serial, date, user: email, minutes: 90 } });
  }
  app.S.withLock(() => app.S.commit({ appends: rows }));
  const has = () => !!find(app.audit(), 'nodevice:' + email);
  assert.strictEqual(has(), true, 'signs in on borrowed devices and has none');
  app.set(email, { inIiq: '' });
  assert.strictEqual(has(), true, 'not in IIQ: still here');
  app.set(email, { suspended: 'yes' });
  assert.strictEqual(has(), false, 'suspended: has left');
});

test('no code decides "left" from IIQ or from a missing account: every test of a suspended account in the audit and summer code goes through Core.hasLeft', () => {
  const dir = path.join(__dirname, '..', 'apps-script');
  const decides = [];
  ['Audit.js', 'Rollover.js', 'SummerWrite.js'].forEach((f) => {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => {
      // the places that ask whether an account is suspended to decide a person has left; evidence text and the Assign question are named by what they say
      if (/\.suspended (===|!==) 'yes'/.test(line) && !/deactivated|account suspended|giveable|chip\.|rule 69/.test(line)) decides.push(f + ':' + (i + 1) + ' ' + line.trim().slice(0, 100));
    });
  });
  assert.deepStrictEqual(decides, [], 'ask Core.hasLeft instead:\n' + decides.join('\n'));
});
