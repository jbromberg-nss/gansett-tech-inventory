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
