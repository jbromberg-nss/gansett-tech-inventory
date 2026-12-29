// Undo of an Add (and of a Devices import row, which is an Add) takes the device out of the master record only
// (ADR-0005 rule 17: Undo reverses a transaction). The Add never enrolled the Chromebook, so its Undo never
// deprovisions, blanks or moves it in Google Admin. The device is not "deleted" either (no Deleted devices row, no
// deprovision, no retry finding): Audit then lists it as "In GAdmin, not in the record", which is true.
// Also: a deprovisioned Chromebook that comes back by Undelete or by Undo of a delete must be re-enrolled, not re-enabled.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const TECH = 'astella@nssk12.org';
const ADMIN = 'sdomenicali@nssk12.org';
const WHEN = '2026-12-09T15:00:00.000Z';

function fresh(as) {
  const app = runCopies(makeApp({ as: ADMIN }), ['gadminDevices']);
  let clock = Date.parse(WHEN);
  app.ctx.now_ = () => new Date(clock);
  app.tick = (ms) => { clock += ms || 60000; };
  app.as(as || TECH);
  app.g = app.ctx.Services.gadmin();
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  app.gone = (s) => app.rows('Deleted_Devices').find((d) => d.serial === s);
  return app;
}
// Chromebooks Google Admin holds (ACTIVE) that the record does not know yet, in serial order. The fixtures hold one; more
// are made by copying it under another serial, then the nightly copy reads them.
function unknownToRecord(app, n) {
  const fake = app.ctx.fakeData_(), seed = fake.get('gadminDevices', 'FXJ4NP1');
  for (let i = 2; i <= n; i++) {
    const serial = 'FXRVW' + i + 'UNDO';
    if (!fake.get('gadminDevices', serial)) fake.put('gadminDevices', serial, Object.assign({}, seed, { serialNumber: serial, deviceId: 'rvw-undo-' + i }));
  }
  const was = app.gas.state.active;
  runCopies(app.as(ADMIN), ['gadminDevices']);
  app.as(was);
  const have = new Set(app.rows('Devices').map((d) => d.serial).concat(app.rows('Deleted_Devices').map((d) => d.serial)));
  const out = app.rows('GAdmin_Copy').filter((c) => !have.has(c.serial) && c.status === 'ACTIVE');
  assert.ok(out.length >= n, 'the fixtures hold ' + n + ' Chromebooks Google Admin has and the record has not');
  return out.slice(0, n);
}
// Every Google Admin call made while fn runs.
function calls(app, fn) {
  const g = app.g, seen = [], orig = {};
  ['getDevice', 'patchDevice', 'moveDevices', 'deprovisionDevice'].forEach((m) => {
    orig[m] = g[m];
    g[m] = function () { seen.push(m + ' ' + (Array.isArray(arguments[0]) ? arguments[0].join() : arguments[0])); return orig[m].apply(g, arguments); };
  });
  try { fn(); } finally { Object.keys(orig).forEach((m) => { g[m] = orig[m]; }); }
  return seen;
}
const snap = (g, serial) => { const d = g.getDevice(serial); return JSON.stringify([d.status, d.orgUnitPath, d.annotatedUser, d.annotatedLocation, d.annotatedAssetId, d.notes]); };

test('Undo of an Add leaves the Chromebook in Google Admin exactly as it is: no deprovision, no blank, no move', () => {
  const app = fresh();
  const c = unknownToRecord(app, 1)[0];
  const add = app.call('addDevice', { serial: c.serial, school: 'NPS', role: 'spare', model: 'Chromebook' }).value;
  assert.ok(add.ok, add.message);
  app.tick();
  const was = snap(app.g, c.serial);
  assert.strictEqual(app.g.getDevice(c.serial).status, 'ACTIVE');
  let u;
  const made = calls(app, () => { u = app.call('undoTransaction', add.txId).value; });
  assert.ok(u.ok, u.message);
  assert.deepStrictEqual(made, [], 'the Undo makes no Google Admin call at all: ' + made.join(' | '));
  assert.strictEqual(snap(app.g, c.serial), was, 'status, OU, annotated fields and notes are as the Add left them');
  assert.strictEqual(app.g.getDevice(c.serial).status, 'ACTIVE');
  assert.match(u.message, new RegExp('Google Admin was not touched: ' + c.serial + ' keeps whatever it holds'), u.message);
  assert.match(u.message, /not in the record/, 'and says what Audit will list');
});

test('the device leaves the master record but does not land in Deleted devices; the Log says it was removed, not deleted', () => {
  const app = fresh();
  const c = unknownToRecord(app, 1)[0];
  const add = app.call('addDevice', { serial: c.serial, school: 'NPS', role: 'spare', model: 'Chromebook' }).value;
  app.tick();
  const u = app.call('undoTransaction', add.txId).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(app.dev(c.serial), undefined, 'out of inventory');
  assert.strictEqual(app.gone(c.serial), undefined, 'it was never deleted: no Deleted devices row');
  const rows = app.rows('Log').filter((l) => l.txId === u.txId);
  const inv = rows.find((l) => l.field === 'inventory');
  assert.deepStrictEqual([inv.old, inv.system], ['in', 'Record']);
  assert.match(inv['new'], /^removed: undo of an add/);
  assert.ok(!/^deleted/.test(inv['new']));
  assert.deepStrictEqual(rows.filter((l) => l.system !== 'Record'), [], 'no Google Admin row in the Undo\'s own transaction');
  assert.match(rows[0].action, /^Undo /);
});

test('the preview says the device leaves the record only and what Google Admin keeps', () => {
  const app = fresh();
  const c = unknownToRecord(app, 1)[0];
  const add = app.call('addDevice', { serial: c.serial, school: 'NPS', role: 'spare', model: 'Chromebook' }).value;
  app.tick();
  const pre = app.call('undoPreview', add.txId).value;
  assert.strictEqual(pre.devices[0].inventory, 'remove', 'its own word: the Add is taken out of the record, which is not a delete');
  assert.strictEqual(pre.writesOn, true);
  assert.deepStrictEqual(pre.devices[0].back, []);
});

test('after the Undo, the next Audit says what is true: in Google Admin, not in the record (and no deleted-but-active finding)', () => {
  const app = fresh();
  const c = unknownToRecord(app, 1)[0];
  const add = app.call('addDevice', { serial: c.serial, school: 'NPS', role: 'spare', model: 'Chromebook' }).value;
  app.tick();
  assert.ok(app.call('undoTransaction', add.txId).value.ok);
  const list = app.call('auditList', '').value;
  const mine = list.findings.filter((f) => f.serial === c.serial);
  assert.ok(mine.some((f) => f.check === 'missing'), 'In GAdmin, not in the record: ' + mine.map((f) => f.check).join());
  assert.ok(!mine.some((f) => f.check === 'deletedActive'), 'it is not a deleted device that failed to deprovision');
});

test('the same serial can be added again after the Undo (it is in neither Devices nor Deleted devices)', () => {
  const app = fresh();
  const c = unknownToRecord(app, 1)[0];
  const add = app.call('addDevice', { serial: c.serial, school: 'NPS', role: 'spare', model: 'Chromebook' }).value;
  app.tick();
  assert.ok(app.call('undoTransaction', add.txId).value.ok);
  app.tick();
  const again = app.call('addDevice', { serial: c.serial, school: 'NHS', role: 'spare', model: 'Chromebook' }).value;
  assert.ok(again.ok, again.message);
  assert.strictEqual(app.dev(c.serial).school, 'NHS');
  assert.strictEqual(app.g.getDevice(c.serial).status, 'ACTIVE');
});

test('Undo of an Add of a device Google Admin does not hold removes it from the record, with nothing to say about Google Admin', () => {
  const app = fresh();
  const add = app.call('addDevice', { serial: 'RVWUNDO01', school: 'NPS', role: 'spare', model: 'OptiPlex 7090' }).value;
  assert.ok(add.ok, add.message);
  app.tick();
  const u = app.call('undoTransaction', add.txId).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(app.dev('RVWUNDO01'), undefined);
  assert.strictEqual(app.gone('RVWUNDO01'), undefined);
});

test('Undo of a Devices import takes every row out of the record and deprovisions none of the Chromebooks Google Admin holds', () => {
  const app = fresh(ADMIN);
  const [a, b] = unknownToRecord(app, 2);
  const csv = ['Serial,School,Role', a.serial + ',NPS,spare', b.serial + ',NHS,spare', 'RVWIMP0001,NPS,spare'].join('\n');
  const pre = app.call('previewImport', csv, 'devices', {}).value;
  assert.ok(pre.rows.length === 3, JSON.stringify(pre.rows.map((r) => [r.status, r.asks])));
  const r = app.call('runImport', csv, 'devices', {}).value;
  assert.ok(r.ok, r.message);
  assert.ok(app.dev(a.serial) && app.dev(b.serial) && app.dev('RVWIMP0001'));
  app.tick();
  const was = [snap(app.g, a.serial), snap(app.g, b.serial)];
  let u;
  const made = calls(app, () => { u = app.call('undoTransaction', r.txId).value; });
  assert.ok(u.ok, u.message);
  assert.deepStrictEqual(made, [], made.join(' | '));
  assert.deepStrictEqual([snap(app.g, a.serial), snap(app.g, b.serial)], was);
  [a.serial, b.serial, 'RVWIMP0001'].forEach((s) => { assert.strictEqual(app.dev(s), undefined, s); assert.strictEqual(app.gone(s), undefined, s); });
  assert.match(u.message, /the 3 devices keep whatever they hold/, u.message);
});

test('Undo of one device of an import, by its own Undo button, leaves the others in the record', () => {
  const app = fresh(ADMIN);
  const [a, b] = unknownToRecord(app, 2);
  const csv = ['Serial,School,Role', a.serial + ',NPS,spare', b.serial + ',NPS,spare'].join('\n');
  const r = app.call('runImport', csv, 'devices', {}).value;
  assert.ok(r.ok, r.message);
  app.tick();
  const u = app.call('undoTransaction', r.txId, a.serial).value;
  assert.ok(u.ok, u.message);
  assert.strictEqual(app.dev(a.serial), undefined);
  assert.ok(app.dev(b.serial), 'the other row stays');
  assert.strictEqual(app.g.getDevice(a.serial).status, 'ACTIVE');
});

// --- the wording of a restore --------------------------------------------------------------

test('a restored Chromebook that Google Admin shows deprovisioned says to re-enroll it, not re-enable it (the tool can do neither)', () => {
  const app = fresh();
  const d = app.rows('Devices').find((x) => x.role === 'spare' && x.school === 'NPS' && app.g.getDevice(x.serial));
  const del = app.call('deleteDevice', d.serial, 'other: test').value;
  assert.ok(del.ok, del.message);
  assert.strictEqual(app.g.getDevice(d.serial).status, 'DEPROVISIONED');
  app.tick();
  const un = app.call('undeleteDevice', d.serial).value;
  assert.ok(un.ok, un.message);
  assert.match(un.message, /re-enroll it in Google Admin by hand \(the tool cannot\)/, un.message);
  assert.ok(!/re-enable/.test(un.message), un.message);
});
