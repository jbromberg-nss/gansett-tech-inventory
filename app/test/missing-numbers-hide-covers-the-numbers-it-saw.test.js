// Decision D14: a Hide on "Missing numbers" keeps hiding the numbers it saw, and a number that goes missing later shows the finding again.
'use strict';

const assert = require('assert');
const { makeApp, runCopies } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const ID = 'missingNumbers:NES:library-loaner';
const find = (a, id) => a.findings.find((f) => f.id === id);

test('a hidden Missing numbers finding stays hidden for the numbers it saw and comes back when another number goes missing', () => {
  const app = runCopies(makeApp({ as: ADMIN }).schools());
  const list = app.call('schoolsState').value.schools;
  const nes = list.find((s) => s.code === 'NES');
  nes.ranges = Object.assign({}, nes.ranges, { 'library loaner': { from: 1, to: 6 } });
  assert.ok(!app.call('saveSchools', list).error);
  ['L1', 'L2', 'L4'].forEach((n, i) => assert.ok(app.call('addDevice', { serial: 'FXHD000' + i, school: 'NES', role: 'library loaner', number: n, model: 'Chromebook 3110' }).value.ok));
  const f = find(app.call('auditList', '').value, ID);
  assert.match(f.text, /^Missing numbers: L3, L5, L6\./);
  assert.ok(app.call('hideFinding', ID, 'the shelf is being rebuilt', 0).value.ok);
  assert.ok(find(app.call('auditList', '').value, ID).hidden, 'hidden');
  // L2 leaves: L2 is now missing as well, a number the hide never saw.
  assert.ok(app.call('deleteDevice', 'FXHD0001', 'other: test', {}).value.ok);
  const again = find(app.call('auditList', '').value, ID);
  assert.match(again.text, /^Missing numbers: L2, L3, L5, L6\./);
  assert.strictEqual(again.hidden, null, 'a number it did not see shows the finding again');
});
