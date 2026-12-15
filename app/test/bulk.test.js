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
  assert.strictEqual(app.rows('Archive').filter((a) => spares.some((s) => s.serial === a.serial)).length, 2);
  assert.match(app.rows('Archive').find((a) => a.serial === spares[0].serial).reason, /^bulk: e-waste pickup$/);
});

test('technicians may not run bulk actions; over 300 serials is refused', () => {
  const app = makeApp({ as: 'astella@nssk12.org' });
  assert.match(app.call('previewBulk', 'unassign', '', 'FXVM0SD').error, /Only admins/);
  app.as(ADMIN);
  const many = Array.from({ length: 301 }, (_, i) => 'ZZ' + String(i).padStart(4, '0')).join(' ');
  assert.match(app.call('previewBulk', 'unassign', '', many).value.message, /At most 300/);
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
  assert.match(app.call('previewBulk', 'gadmin', '', many).value.message, /At most 100 devices a run for Google Admin writes/);
});
