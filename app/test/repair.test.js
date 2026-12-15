// Repairs (T35): send for repair with an optional repair loaner, back from
// repair, undo, the overdue Audit check, and the GAdmin notes history line.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';

function setup() {
  const app = runCopies(makeApp({ as: 'sdomenicali@nssk12.org' }));
  app.as(TECH);
  const devs = app.rows('Devices');
  const d = devs.find((x) => x.school === 'NPS' && x.role === 'assigned' && x.person);
  const loaner = devs.find((x) => x.school === 'NPS' && x.role === 'repair loaner');
  return { app, d, loaner };
}

test('send for repair: the device stays assigned; a free loaner is lent; back clears both', () => {
  const { app, d, loaner } = setup();
  assert.ok(loaner, 'the fixtures have an NPS repair loaner');
  const r = app.call('sendForRepair', d.serial, { problem: 'Screen cracked', ticket: '12345', due: '2026-12-20', loaner: loaner.serial });
  assert.ok(r.value && r.value.ok, JSON.stringify(r));
  const after = () => Object.fromEntries(app.rows('Devices').map((x) => [x.serial, x]));
  let a = after();
  assert.strictEqual(a[d.serial].person, d.person);
  assert.strictEqual(a[d.serial].repair, 'due 2026-12-20; ticket 12345; loaner ' + loaner.serial + '; problem: Screen cracked');
  assert.strictEqual(a[loaner.serial].lent, 'to ' + d.person + '; for ' + d.serial + '; due 2026-12-20');
  assert.strictEqual(a[loaner.serial].role, 'repair loaner');
  const g = app.call('devicePage', d.serial).value;
  assert.ok(JSON.stringify(g).includes('Sent for repair'), 'GAdmin notes history line');
  assert.match(app.call('sendForRepair', loaner.serial, { problem: 'x' }).value.message, /repair loaner that is out/);
  const b = app.call('backFromRepair', d.serial);
  assert.ok(b.value.ok, JSON.stringify(b));
  a = after();
  assert.strictEqual(a[d.serial].repair, '');
  assert.strictEqual(a[loaner.serial].lent, '');
});

test('a loaner must be a free repair loaner at the same school; a problem is required', () => {
  const { app, d } = setup();
  const other = app.rows('Devices').find((x) => x.school !== 'NPS' && x.role === 'repair loaner') || app.rows('Devices').find((x) => x.role === 'spare');
  assert.match(app.call('sendForRepair', d.serial, { problem: 'x', loaner: other.serial }).value.message, /not a free repair loaner at NPS/);
  assert.match(app.call('sendForRepair', d.serial, { problem: '  ' }).error, /Say what is wrong/);
});

test('undo of a send puts both devices back; overdue repairs show in Audit with Back from repair', () => {
  const { app, d, loaner } = setup();
  const r = app.call('sendForRepair', d.serial, { problem: 'Hinge', due: '2026-11-01', loaner: loaner.serial }).value;
  const a = app.call('auditList', 'NPS').value;
  const f = a.findings.find((x) => x.id === 'overdue:' + d.serial);
  assert.ok(f, 'overdue finding');
  assert.match(f.text, /was due back from repair on 2026-11-01/);
  assert.strictEqual(f.fixes[0].fn, 'backFromRepair');
  const u = app.call('undoTransaction', r.txId).value;
  assert.ok(u.ok, JSON.stringify(u));
  const now = Object.fromEntries(app.rows('Devices').map((x) => [x.serial, x]));
  assert.strictEqual(now[d.serial].repair, '');
  assert.strictEqual(now[loaner.serial].lent, '');
});

test('an AI-safe Log export carries no email from a Lent value', () => {
  const { app, d, loaner } = setup();
  app.call('sendForRepair', d.serial, { problem: 'Keyboard', loaner: loaner.serial });
  app.as('sdomenicali@nssk12.org');
  const res = app.call('exportLog', 'ai');
  assert.ok(res.value, res.error);
  const out = JSON.stringify(res.value);
  assert.ok(out.includes('Lent') || out.includes('lent'), 'the Lent change is in the file');
  assert.ok(!out.includes(d.person), 'no email');
});

test('not fixable: the device is deleted (broken) and the loaner becomes the user\'s; one Undo reverses both', () => {
  const { app, d, loaner } = setup();
  app.call('sendForRepair', d.serial, { problem: 'Board dead', loaner: loaner.serial });
  const r = app.call('notFixable', d.serial).value;
  assert.ok(r.ok, r.message);
  const now = Object.fromEntries(app.rows('Devices').map((x) => [x.serial, x]));
  assert.ok(!now[d.serial], 'deleted');
  assert.match(app.rows('Deleted_Devices').find((a) => a.serial === d.serial).reason, /^broken: not fixable \(Board dead\)$/);
  assert.deepStrictEqual([now[loaner.serial].person, now[loaner.serial].role, now[loaner.serial].lent], [d.person, 'assigned', '']);
  assert.ok(app.call('undoTransaction', r.txId).value.ok);
  const back = Object.fromEntries(app.rows('Devices').map((x) => [x.serial, x]));
  assert.ok(back[d.serial] && back[d.serial].repair, 'back, still in repair');
  assert.strictEqual(back[loaner.serial].role, 'repair loaner');
});

test('Seen on the shelf (T12 verify): one Log entry per known device, nothing changes, undo has nothing to do', () => {
  const { makeApp } = require('../local/app');
  const app = makeApp({ as: 'astella@nssk12.org' });
  const before = JSON.stringify(app.rows('Devices'));
  const r = app.call('markSeen', ['fxcbups', 'FXAXKG5', 'NOSUCH1', 'FXCBUPS'], 'NPS library cart').value;
  assert.strictEqual(r.marked, 2);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r.unknown)), ['NOSUCH1']);
  const log = app.rows('Log').filter((l) => l.txId === r.txId);
  assert.strictEqual(log.length, 2);
  assert.ok(log.every((l) => l.system === 'Seen' && /^\d{4}-\d\d-\d\d; NPS library cart$/.test(l.new)));
  assert.strictEqual(JSON.stringify(app.rows('Devices')), before);
  assert.strictEqual(app.call('undoTransaction', r.txId).value.ok, false);
  assert.strictEqual(app.call('markSeen', ['NOSUCH1']).value.ok, false);
});
