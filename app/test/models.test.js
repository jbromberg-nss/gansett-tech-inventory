// Management → Models (T09 rounds 19 and 24, T14): each model's auto update
// end, from Google Admin or typed once; Audit flags a ChromeOS model with none.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const FLEX = 'Latitude 3410';

function app() { return runCopies(makeApp({ as: ADMIN })); }
const find = (list, id) => list.findings.find((f) => f.id === id);

test('the list: Google Admin dates for Chromebooks, Missing for a Flex model, Not ChromeOS for Windows', () => {
  const a = app();
  const list = a.call('modelList').value;
  const by = (m) => list.find((x) => x.model === m);
  assert.strictEqual(by(FLEX).kind, 'ChromeOS');
  assert.strictEqual(by(FLEX).source, 'Missing');
  assert.strictEqual(by(FLEX).devices, 24);
  const cb = by('Dell Chromebook 3120');
  assert.match(cb.aue, /^\d{4}-\d\d-\d\d$/);
  assert.match(cb.source, /^Google Admin/);
  const win = list.find((x) => x.kind === 'Windows');
  assert.ok(win, 'a Windows model from PDQ');
  assert.strictEqual(win.source, 'Not ChromeOS: no auto update date');
});

test('Audit: the Flex model has no date; typing a month closes it and is logged; a past month feeds "past auto update"', () => {
  const a = app();
  let audit = a.call('auditList', '').value;
  const f = find(audit, 'noAue:' + FLEX);
  assert.ok(f, 'noAue finding');
  assert.strictEqual(f.devices.length, 24);
  assert.strictEqual(f.fixes[0].fn, 'saveModels');
  assert.strictEqual(f.fixes[0].ask, 'month');

  a.as(TECH);
  assert.match(a.call('saveModels', { [FLEX]: '2028-12' }, {}).error, /Only admins/);
  a.as(ADMIN);
  assert.match(a.call('saveModels', { [FLEX]: '2028-13' }, {}).error, /a month like 2028-12/);
  assert.match(a.call('saveModels', { 'No Such Model': '2028-12' }, {}).error, /not in the record/);
  const win = a.call('modelList').value.find((x) => x.kind === 'Windows').model;
  assert.match(a.call('saveModels', { [win]: '2028-12' }, {}).error, /not ChromeOS/);

  const r = a.call('saveModels', { [FLEX]: '2028-12' }, {}).value;
  assert.ok(r.ok, r.message);
  const m = r.models.find((x) => x.model === FLEX);
  assert.deepStrictEqual([m.aue, m.month, m.source], ['2028-12-31', '2028-12', 'Typed in']);
  const log = a.rows('Log').filter((l) => l.field === 'auto update end');
  assert.strictEqual(log.length, 1);
  assert.strictEqual(log[0].system, 'Setting');
  assert.strictEqual(log[0]['new'], FLEX + ': 2028-12');
  assert.strictEqual(a.call('saveModels', { [FLEX]: '2028-12' }, {}).value.message, 'Nothing changed.');
  audit = a.call('auditList', '').value;
  assert.ok(!find(audit, 'noAue:' + FLEX), 'closed');

  const pastBefore = (find(audit, 'aue:all') || { devices: [] }).devices.length;
  a.call('saveModels', { [FLEX]: '2025-12' }, {});
  const pastAfter = find(a.call('auditList', '').value, 'aue:all').devices.length;
  assert.strictEqual(pastAfter - pastBefore, 24, 'the Flex devices are past their typed date');
});

test('Exports: the Models table, full or AI-safe', () => {
  const a = app();
  const f = a.call('exportTable', 'Models', 'ai').value;
  assert.match(f.filename, /^gansett-models-ai-safe-/);
  assert.match(f.csv, /^Model,Devices,Kind,Auto_Update_End,Source/);
  assert.ok(f.csv.includes(FLEX + ',24,ChromeOS,,Missing'));
});
