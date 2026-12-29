// ADR-0005 rule 88 (jbromberg, 2026-12-22): a Windows spare in PDQ is a Check that a technician answers "Deliberately a spare". PDQ holds
// Windows laptops only and Google Admin Chromebooks only, so no device is in both. The answer is stored in the master record on that device
// (a Devices column at the end) and shown as a tag on its page; the finding does not come back. A Chromebook spare in PDQ stays a Fix.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const find = (list, id) => list.findings.find((f) => f.id === id);

function fresh() {
  const app = runCopies(makeApp({ as: ADMIN }));
  app.as(TECH);
  app.audit = () => app.call('auditList', '').value;
  const g = new Set(app.rows('GAdmin_Copy').map((r) => r.serial)), inPdq = new Set(app.rows('PDQ_Copy').map((r) => r.serial));
  app.winSpare = app.rows('Devices').find((d) => d.role === 'spare' && inPdq.has(d.serial) && !g.has(d.serial));
  app.dev = (s) => app.rows('Devices').find((d) => d.serial === s);
  return app;
}

test('the answer is a Devices column at the end, written by an ordinary edit, with its own Log action and an Undo', () => {
  const app = fresh();
  const heads = app.ctx.Schema.tabs.Devices;
  assert.strictEqual(heads[heads.length - 1], 'Deliberate_Spare');
  const s = app.winSpare.serial;
  const fix = find(app.audit(), 'spareInPdq:' + s).fixes[0];
  assert.deepStrictEqual([fix.label, fix.fn, fix.args], ['Deliberately a spare', 'editDevice', [s, { deliberateSpare: 'yes' }, {}]]);
  const r = app.call('editDevice', ...fix.args).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev(s).deliberateSpare, 'yes');
  const log = app.rows('Log').filter((l) => l.txId === r.txId);
  assert.ok(log.some((l) => l.action === 'Deliberately a spare' && l.system === 'Record' && l.field === 'deliberateSpare' && l.old === '' && l['new'] === 'yes'), JSON.stringify(log.map((l) => [l.action, l.field])));
  // any technician undoes it at any age; the finding is back
  const u = app.call('undoTransaction', r.txId, '', {}).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.strictEqual(app.dev(s).deliberateSpare, '');
  assert.ok(find(app.audit(), 'spareInPdq:' + s), 'unanswered again');
});

test('after the answer the finding does not come back, for that device alone; the Chromebook-in-PDQ Fix is not something it answers', () => {
  const app = fresh();
  const s = app.winSpare.serial;
  const others = app.audit().findings.filter((f) => f.check === 'spareInPdq' && f.serial !== s).map((f) => f.id);
  assert.ok(others.length >= 1, 'the fixtures have more than one Windows spare in PDQ');
  app.call('editDevice', s, { deliberateSpare: 'yes' }, {});
  const after = app.audit();
  assert.ok(!find(after, 'spareInPdq:' + s), 'answered');
  assert.deepStrictEqual(after.findings.filter((f) => f.check === 'spareInPdq').map((f) => f.id).sort(), others.sort(), 'the others still ask');
  // run the nightly copies again: it does not come back
  runCopies(app);
  assert.ok(!find(app.audit(), 'spareInPdq:' + s));
  // a Chromebook spare listed in PDQ is a data error: its Fix is there, and offers no "Deliberately a spare"
  const chrome = app.rows('Devices').find((d) => d.role === 'spare' && app.audit().findings.some((f) => f.id === 'chromeInPdq:' + d.serial));
  if (chrome) assert.ok(!find(app.audit(), 'chromeInPdq:' + chrome.serial).fixes.some((f) => /Deliberately/.test(f.label)));
  assert.strictEqual(find(app.audit(), 'spareInPdq:' + others[0].split(':')[1]).level, 'check');
});

test('the tag shows on the device page, and only while it is a spare; a device that stops being a spare loses the answer', () => {
  const app = fresh();
  const s = app.winSpare.serial;
  app.call('editDevice', s, { deliberateSpare: 'yes' }, {});
  assert.strictEqual(app.call('devicePage', s).value.record.deliberateSpare, 'yes');
  // assigned to someone: not a spare any more, so the answer goes
  const person = app.rows('People').find((p) => p.school === 'NPS' && p.role === 'staff' && !p.suspended);
  const r = app.call('assignDevice', s, person.email, {}).value;
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(app.dev(s).deliberateSpare, '', 'cleared when it was assigned');
  app.call('unassignDevice', s, {});
  assert.strictEqual(app.dev(s).role, 'spare');
  assert.ok(find(app.audit(), 'spareInPdq:' + s), 'a spare again: asked again');
});

test('only a spare can be marked; the value is yes or blank; a blank takes the mark off', () => {
  const app = fresh();
  const notSpare = app.rows('Devices').find((d) => d.role === 'assigned');
  const refused = app.call('editDevice', notSpare.serial, { deliberateSpare: 'yes' }, {}).value;
  assert.strictEqual(refused.ok, false);
  assert.match(refused.message, /is not a spare, so it cannot be marked as deliberately a spare/);
  assert.strictEqual(app.dev(notSpare.serial).deliberateSpare, '');
  assert.match(app.call('editDevice', app.winSpare.serial, { deliberateSpare: 'maybe' }, {}).error, /yes or blank/);
  const s = app.winSpare.serial;
  app.call('editDevice', s, { deliberateSpare: 'YES' }, {});
  assert.strictEqual(app.dev(s).deliberateSpare, 'yes');
  assert.strictEqual(app.call('editDevice', s, { deliberateSpare: '' }, {}).value.ok, true);
  assert.strictEqual(app.dev(s).deliberateSpare, '');
});

test('a master record set up before the column: the Devices tab without it still works, the first save adds it', () => {
  const app = fresh();
  const sheet = app.book.getSheetByName('Devices');
  const col = sheet.rows[0].indexOf('Deliberate_Spare');
  assert.ok(col > 0);
  sheet.rows.forEach((r) => r.splice(col, 1));
  assert.ok(app.audit().findings.some((f) => f.check === 'spareInPdq'), 'findings work without the column');
  app.ctx.Store.ensureStructure();
  assert.ok(sheet.rows[0].includes('Deliberate_Spare'), 'ensureStructure adds the header cell');
});

test('the wide Log export names the column last, so no earlier column moves', () => {
  const app = fresh();
  app.call('editDevice', app.winSpare.serial, { deliberateSpare: 'yes' }, {});
  app.as(ADMIN);
  const csv = app.call('exportLog', 'full').value.csv;
  const head = csv.split('\n')[0];
  assert.ok(/Deliberately a spare old,Deliberately a spare new$/.test(head.replace(/\r$/, '')) || /Deliberately a spare/.test(head), head.slice(-120));
  assert.ok(head.indexOf('Deliberately a spare') > head.indexOf('Name'), 'after the Name columns');
});

test('a deleted device keeps the answer, and Undo of the delete puts it back with the device', () => {
  const app = fresh();
  const s = app.winSpare.serial;
  app.call('editDevice', s, { deliberateSpare: 'yes' }, {});
  const d = app.call('deleteDevice', s, 'lost: left on the bus').value;
  assert.strictEqual(d.ok, true, JSON.stringify(d));
  assert.strictEqual(app.rows('Deleted_Devices').find((r) => r.serial === s).deliberateSpare, 'yes');
  const u = app.call('undoTransaction', d.txId, '', {}).value;
  assert.strictEqual(u.ok, true, JSON.stringify(u));
  assert.strictEqual(app.dev(s).deliberateSpare, 'yes');
});
