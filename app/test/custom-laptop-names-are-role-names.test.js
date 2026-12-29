// ADR-0005 rule 75 (jbromberg, 2026-12-22): a custom laptop name such as NPS7420-SubLnr3 (school, model, a role and a number) is a role name,
// not a surname. The laptop-name check does not call it a mismatch; the PDQ-not-in-the-record Add offers the role and the number it carries.
// The surname check still matches on any part of three or more letters of a hyphenated or cut-short name.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const find = (list, id) => list.findings.find((f) => f.id === id);

function audited() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(TECH);
  return app;
}
function pdqRow(app, serial, hostname) {
  app.ctx.Store.commit({ appends: [{ tab: 'PDQ_Copy', record: { serial, hostname, model: 'Latitude 7420', lastUser: '', lastSeen: '2026-12-08T10:00:00Z', mac: '', copied: 'x' } }] });
}

test('roleName reads the role and number a custom name carries; a surname is not a role name', () => {
  const R = makeApp({ as: ADMIN }).ctx.Audit.roleName;
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.deepStrictEqual(plain(R('NPS7420-SubLnr3')), { role: 'sub loaner', number: '3' });
  assert.deepStrictEqual(plain(R('NPS7420-SUBLNR12')), { role: 'sub loaner', number: '12' });
  assert.deepStrictEqual(plain(R('NHS7420-Sub-Lnr-2')), { role: 'sub loaner', number: '2' });
  assert.deepStrictEqual(plain(R('NES7440-LibLnr07')), { role: 'library loaner', number: '7' });
  assert.deepStrictEqual(plain(R('NPS7440-RepairLoaner4')), { role: 'repair loaner', number: '4' });
  assert.deepStrictEqual(plain(R('NPS7440-Lab9')), { role: 'lab station', number: '9' });
  assert.deepStrictEqual(plain(R('NPS7440-StfLnr1')), { role: 'staff loaner', number: '1' });
  assert.deepStrictEqual(plain(R('NPS7440-SPARE1')), { role: 'spare', number: '1' });
  assert.deepStrictEqual(plain(R('NPS7420-SubLnr')), { role: 'sub loaner', number: '' });
  ['NPS14-ADAMI', 'NHS7440-GLAMBIA', 'CO-COLLINS3440', 'NPS7420-Substrata3', 'DESKTOP-FX4K2LM', 'NPS7420', '', undefined].forEach((h) => assert.strictEqual(R(h), null, String(h)));
});

test('the surname check does not read a role name: no mismatch, and the surname matching is unchanged for real names', () => {
  const A = makeApp({ as: ADMIN }).ctx.Audit;
  assert.strictEqual(A.nameMatches('NPS7420-SubLnr3', 'Adami'), null, 'nothing to compare');
  assert.strictEqual(A.nameMatches('NPS7420-SubLnr3', 'Sublette'), null, 'not even for a surname that starts the same');
  assert.strictEqual(A.nameMatches('NPS14-STALLARD', 'Adami'), false);
  assert.strictEqual(A.nameMatches('NHS7440-XMARCOS', 'Marcos Padros'), true, 'any part of 3+ letters of a two-word surname');
  assert.strictEqual(A.nameMatches('NES7440-WHEATLE', 'Wheatley'), true, 'cut short');
  assert.strictEqual(A.nameMatches('NHS7440-GLAMBIA', 'Lambiase'), true, 'first initial in front');
  assert.strictEqual(A.nameMatches('NPS7440-SMITHJO', 'Smith-Jones'), true, 'hyphenated');
});

test('an assigned laptop named NPS7420-SubLnr3 is not "Laptop name names someone else"; a real mismatch still is', () => {
  const app = audited();
  const pdq = app.ctx.Store.read('PDQ_Copy');
  const row = pdq.find((r) => /^NPS14-ADAMI$/.test(r.hostname));
  assert.ok(row, 'fixture laptop assigned to Adami');
  const set = (h) => app.ctx.Store.commit({ updates: [{ tab: 'PDQ_Copy', row: row._row, record: Object.assign({}, row, { hostname: h }) }] });
  set('NPS7420-SubLnr3');
  assert.ok(!find(app.call('auditList', '').value, 'pdqName:' + row.serial), 'a role name is not a mismatch');
  set('NPS14-STALLARD');
  assert.ok(find(app.call('auditList', '').value, 'pdqName:' + row.serial), 'a surname that is not the assignee\u2019s still is');
});

test('PDQ-not-in-record: the Add for NPS7420-SubLnr3 is offered as a sub loaner; a numbered role carries its number; the finding says what the name says', () => {
  const app = audited();
  pdqRow(app, '5CDRN0001', 'NPS7420-SubLnr3');
  pdqRow(app, '5CDRN0002', 'NPS7440-LibLnr58');
  pdqRow(app, '5CDRN0003', 'NPS7440-NEWSURNAME');
  const a = app.call('auditList', '').value;
  const sub = find(a, 'pdqMissing:5CDRN0001');
  assert.strictEqual(sub.school, 'NPS');
  assert.match(sub.text, /Its name says sub loaner 3 \(a sub loaner holds no number in the record, so the 3 goes in the device’s Name\)\.$/);
  const add = sub.fixes[sub.fixes.length - 1];
  assert.deepStrictEqual([add.fn, add.ask, add.role, add.number], ['addDevice', 'fill', 'sub loaner', undefined]);
  assert.ok(!sub.fixes.some((f) => /Add and assign/.test(f.label)), 'a role name is nobody\u2019s surname, so no Add and assign');
  assert.strictEqual(add.args[0].name, '3', 'the number a sub loaner holds no place for goes in its Name (D15)');
  const lib = find(a, 'pdqMissing:5CDRN0002').fixes.slice(-1)[0];
  assert.deepStrictEqual([lib.role, lib.number], ['library loaner', '58']);
  assert.match(find(a, 'pdqMissing:5CDRN0002').text, /Its name says library loaner 58\.$/);
  const plain = find(a, 'pdqMissing:5CDRN0003').fixes.slice(-1)[0];
  assert.strictEqual(plain.role, undefined, 'a name with no role says nothing');
  assert.ok(!('number' in plain) || plain.number === undefined);
  // the Add the page then sends works: the role, and the number where the role holds one
  const r = app.call('addDevice', Object.assign({}, lib.args[0], { role: lib.role, number: lib.number, room: '' }), {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const d = app.rows('Devices').find((x) => x.serial === '5CDRN0002');
  assert.deepStrictEqual([d.role, d.number, d.school], ['library loaner', 'L58', 'NPS']);
  const s = app.call('addDevice', Object.assign({}, add.args[0], { role: add.role }), {}).value;
  assert.strictEqual(s.ok, true, JSON.stringify(s));
  assert.strictEqual(app.rows('Devices').find((x) => x.serial === '5CDRN0001').role, 'sub loaner');
  assert.strictEqual(app.rows('Devices').find((x) => x.serial === '5CDRN0001').name, '3');
});

test('a spare, loaner or lab station named as a role is not "named for a staff member"', () => {
  const app = audited();
  const pdq = app.ctx.Store.read('PDQ_Copy');
  const sp = pdq.find((r) => r.hostname === 'NPS7440-SPARE1');
  assert.ok(sp);
  assert.ok(!app.call('auditList', '').value.findings.some((f) => f.check === 'pdqName' && f.serial === sp.serial));
});
